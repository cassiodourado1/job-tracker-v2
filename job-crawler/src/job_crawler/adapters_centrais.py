"""Fontes centrais brasileiras (19/12/2026): listagens publicas que
concentram vagas de muitas empresas, fora dos ATS ja cobertos.

- APinfo (apinfo.com/apinfo/inc/list4.cfm): 861 vagas TI exibidas,
  8/pagina, ordenadas da mais recente; data no anuncio (dd/mm/aa).
  Paginacao so via POST do formulario (token pkey + cookies da sessao),
  por isso PoliteClient.post_form. Teto de 20 paginas (160 vagas,
  ~2-3 dias de anuncios) por rodada; coleta parcial declarada.
- GeekHunter (geekhunter.com/pt/vagas): 488 vagas exibidas, 25/pagina,
  recentes primeiro, mas a cauda tem vaga de 21-22 meses. O card expoe
  "Publicada ha X" (relativo): published_at e essa idade subtraida do
  instante da coleta (aproximacao da propria fonte, nao data exata).
  Teto de 4 paginas (100 vagas, ~2 semanas).
- GitHub comunidades (frontendbr/vagas, backend-br/vagas): API publica
  de issues, so abertas, PR ignorado; labels de nivel/regime/contrato
  e created_at nativo. Volume baixo (dezenas abertas por repo).
- ProgramaThor (programathor.com.br/jobs-city/remoto): listagem remota
  simples; cards "VAGA EXTERNA" (internacional, redireciona p/ fora)
  sao filtrados. Sem data na listagem: published_at fica None.

Educado: PoliteClient (robots, delay, para 403/429/captcha). Sem bypass.
Data de publicacao so da fonte; dedupe por id em cada coleta.

Paginacao progressiva (19/12/2026): cada rodada le a pagina 1 (vagas
novas) e continua da posicao salva (pagina_cursor da fonte), dentro de
um orcamento de paginas. So uma rodada que comeca no inicio e chega ao
fim confiavel (marcador explicito da fonte ou API de ultima pagina) e
completa; rodada parcial nao fecha vaga por ausencia. Pagina sem cards,
404 e HTML quebrado nao contam como fim: no maximo reiniciam o cursor.
Memoria: no maximo orcamento x tamanho de pagina por rodada.
"""
from __future__ import annotations

import html as _html
import json
import re
import unicodedata
from datetime import datetime, timedelta, timezone
from urllib.parse import urljoin, urlparse

from .http_client import FalhaTemporaria, PoliteClient
from .models import JobRecord, ResultadoColeta

_RE_TAGS = re.compile(r"<[^>]+>")
_RE_ESPACOS = re.compile(r"\s+")


def _texto(valor) -> str | None:
    if not valor:
        return None
    limpo = _RE_ESPACOS.sub(
        " ", _html.unescape(_RE_TAGS.sub(" ", str(valor)))).strip()
    return limpo or None


def _linhas(html_interno: str) -> list[str]:
    texto = re.sub(r"</[^>]+>", "\n", html_interno)
    texto = _html.unescape(_RE_TAGS.sub(" ", texto))
    return [p for p in (_RE_ESPACOS.sub(" ", linha).strip()
                        for linha in texto.splitlines()) if p]


def _host(board_url: str, permitidos: tuple[str, ...], nome: str) -> None:
    host = urlparse(board_url).hostname or ""
    if host not in permitidos and not any(
            host.endswith("." + p) for p in permitidos):
        raise ValueError(f"board {nome} nao reconhecido: {board_url}")


def _get(client: PoliteClient, url: str) -> str | None:
    status, _final, texto = client.get(url)
    if status == 404:
        return None
    if status != 200:
        raise RuntimeError(f"HTTP {status} em {url}")
    return texto


def _parcial(vagas: list[JobRecord], motivo: str,
             proxima: int | None = None) -> ResultadoColeta:
    return ResultadoColeta(vagas, completa=False, motivo=motivo,
                           proxima_pagina=proxima)


def _rodada(inicio: int, orcamento: int) -> list[int]:
    """Paginas desta rodada: a 1 (novidades) e depois a posicao salva.
    inicio <= 2 significa varredura do comeco (cursor 2)."""
    cursor = inicio if inicio > 2 else 2
    return [1] + list(range(cursor, cursor + max(orcamento - 1, 0)))


def _acumular(vagas: list[JobRecord], vistos: set[str],
              lote: list[JobRecord]) -> None:
    for vaga in lote:
        if vaga.identity_key not in vistos:
            vistos.add(vaga.identity_key)
            vagas.append(vaga)


# ------------------------------------------------------------------ APinfo
MAX_PAGINAS_APINFO = 20       # 20x8=160 vagas recentes por rodada
_RE_BLOCO_APINFO = re.compile(r'<div class="box-vagas', re.I)
_RE_INFO_APINFO = re.compile(
    r'class="info-data">\s*(.+?)\s*-\s*(\d{2})/(\d{2})/(\d{2})\s*<',
    re.I | re.S)
_RE_CARGO_APINFO = re.compile(
    r'class="cargo[^"]*">(.*?)</div>', re.I | re.S)
_RE_EMPRESA_APINFO = re.compile(
    r"Empresa\s*\.+:\s*</strong>\s*([^<]+)", re.I)
_RE_CODIGO_APINFO = re.compile(r"codvaga=(\d+)")
_RE_FORM_APINFO = re.compile(
    r'<form[^>]*method="POST"[^>]*action="list4\.cfm"[^>]*>(.*?)</form>',
    re.I | re.S)
_RE_CAMPO = re.compile(r'name="(\w+)"\s+value="([^"]*)"')
_RE_TOTAL_APINFO = re.compile(r"P.gina\s+(\d+)\s+de\s+(\d+)", re.I)


def parse_apinfo(html: str, empresa: str = "APinfo") -> list[JobRecord]:
    """Blocos box-vagas: local+data, cargo, descricao, empresa e codigo.
    URL oficial sem o token pkey (sessao): enviecv.cfm?codvaga={codigo}."""
    vagas: list[JobRecord] = []
    vistos: set[str] = set()
    for bloco in _RE_BLOCO_APINFO.split(html)[1:]:
        cod = _RE_CODIGO_APINFO.search(bloco)
        cargo = _RE_CARGO_APINFO.search(bloco)
        if not cod or not cargo or cod.group(1) in vistos:
            continue
        # Titulo vem letra a letra entre spans highlight: tirar as tags
        # sem inserir espaco, senao "D e s e n v..." vira o titulo.
        titulo = _RE_ESPACOS.sub(
            " ", _html.unescape(_RE_TAGS.sub("", cargo.group(1)))).strip()
        if not titulo:
            continue
        vistos.add(cod.group(1))
        info = _RE_INFO_APINFO.search(bloco)
        local = publicada = None
        if info:
            local = _texto(info.group(1))
            try:
                publicada = datetime(2000 + int(info.group(4)),
                                     int(info.group(3)),
                                     int(info.group(2)),
                                     tzinfo=timezone.utc)
            except ValueError:
                publicada = None
        emp = _RE_EMPRESA_APINFO.search(bloco)
        descricao = _texto(bloco[cargo.end():])
        if descricao:
            descricao = re.split(r"Empresa\s*\.+:", descricao)[0].strip()
        vagas.append(JobRecord(
            source="crawler:apinfo",
            company=_texto(emp.group(1)) if emp else empresa,
            title=titulo,
            url=("https://www.apinfo.com/apinfo/inc/"
                 f"enviecv.cfm?codvaga={cod.group(1)}"),
            external_id=cod.group(1),
            description=descricao or None,
            location=local,
            work_model=("remoto" if local and "home office" in local.lower()
                        else None),
            published_at=publicada,
        ))
    return vagas


def form_paginacao_apinfo(html: str) -> dict | None:
    """Campos hidden do form de paginacao (pkey/tcv/...), sem o pag."""
    form = _RE_FORM_APINFO.search(html)
    if not form:
        return None
    campos = dict(_RE_CAMPO.findall(form.group(1)))
    return campos or None


def total_paginas_apinfo(html: str) -> int | None:
    m = _RE_TOTAL_APINFO.search(html)
    return int(m.group(2)) if m else None


_MARCAS_COTA_APINFO = ("limite de consultas", "restringindo o acesso")


def _sem_acento(texto: str) -> str:
    decomposto = unicodedata.normalize("NFKD", texto)
    return "".join(c for c in decomposto if not unicodedata.combining(c)
                   ).lower()


def aviso_cota_apinfo(texto: str) -> bool:
    """Aviso de limite de consultas da fonte, servido com HTTP 200.

    So vale para pagina SEM card: vaga real com a mesma frase no texto nao
    dispara. Acentos e caixa nao importam.
    """
    if _RE_BLOCO_APINFO.search(texto):
        return False
    normal = _sem_acento(texto)
    return any(marca in normal for marca in _MARCAS_COTA_APINFO)


def coletar_apinfo(client, board_url: str, empresa: str = "APinfo",
                   pagina_inicial: int = 2,
                   orcamento: int = MAX_PAGINAS_APINFO) -> ResultadoColeta:
    """Pagina 1 por GET (sessao/pkey novos) + paginas seguintes por POST
    do formulario. Fim confiavel: total de paginas lido e alcancado."""
    _host(board_url, ("apinfo.com",), "APinfo")
    texto = _get(client, board_url)
    if texto is None:
        return _parcial([], "coleta parcial APinfo: pagina 1 ausente "
                        "(404 inesperado); nada fecha")
    if aviso_cota_apinfo(texto):
        # Restricao temporaria da fonte: suspende e reagenda pela politica.
        # Nada e gravado nem fechado; o cursor fica como estava.
        raise FalhaTemporaria("APinfo: aviso de limite de consultas (HTTP "
                              "200 sem vagas)", "cota_temporaria")
    vagas: list[JobRecord] = []
    vistos: set[str] = set()
    _acumular(vagas, vistos, parse_apinfo(texto, empresa))
    total = total_paginas_apinfo(texto)
    if total is not None and total <= 1:
        return ResultadoColeta(vagas, completa=True, proxima_pagina=2)
    campos = form_paginacao_apinfo(texto)
    if not campos:
        return _parcial(vagas, "coleta parcial APinfo: formulario de "
                        "paginacao nao encontrado na pagina 1; "
                        "fechamento por ausencia suspenso")
    paginas = _rodada(pagina_inicial, orcamento)[1:]
    proxima = paginas[0] if paginas else max(pagina_inicial, 2)
    for pagina in paginas:
        if total is not None and pagina > total:
            return ResultadoColeta(vagas, completa=pagina_inicial <= 2,
                                   proxima_pagina=2)
        status, _final, texto_pag = client.post_form(
            board_url, {**campos, "pag": str(pagina)})
        if status != 200:
            raise RuntimeError(f"HTTP {status} em {board_url} (pag {pagina})")
        lote = parse_apinfo(texto_pag, empresa)
        if not lote and aviso_cota_apinfo(texto_pag):
            # Vagas ja lidas valem; a pagina interrompida fica como cursor
            # para retomar. Adiamento e aplicado pelo cli, na mesma transacao.
            return ResultadoColeta(
                vagas, completa=False, proxima_pagina=pagina,
                motivo=(f"coleta parcial APinfo: aviso de limite de consultas "
                        f"na pagina {pagina}; vagas lidas preservadas"),
                adiamento="cota_temporaria")
        if not lote:
            # Pagina sem cards antes do fim conhecido: HTML quebrado ou
            # sessao expirada, nao fim. Tenta esta pagina de novo.
            return _parcial(vagas, f"coleta parcial APinfo: pagina {pagina} "
                            "sem cards; nova tentativa nela", proxima=pagina)
        _acumular(vagas, vistos, lote)
        proxima = pagina + 1
        if total is not None and pagina >= total:
            return ResultadoColeta(vagas, completa=pagina_inicial <= 2,
                                   proxima_pagina=2)
    return _parcial(
        vagas, f"coleta parcial APinfo: rodada de {orcamento} paginas "
        f"({len(vagas)} vagas); proxima rodada da pagina {proxima} de "
        f"{total or '?'}; fechamento por ausencia suspenso", proxima=proxima)


# -------------------------------------------------------------- GeekHunter
MAX_PAGINAS_GEEKHUNTER = 4    # 4x25=100 vagas (~2 semanas)
TAMANHO_PAGINA_GEEKHUNTER = 25
_RE_CARD_GEEK = re.compile(r'<li id="job-')
_RE_LINK_GEEK = re.compile(
    r'href="(https://www\.geekhunter\.com/pt/([^"/]+)/jobs/([^"/]+))"')
_RE_IDADE_GEEK = re.compile(
    r"(?:Publicada|Atualizada) h[aá]\s+(\d+)\s+"
    r"(minuto|hora|dia|semana|m[eê]s|ano)s?", re.I)
# So "Publicada" e data de publicacao; "Atualizada" muda a cada edicao
# da vaga e nao pode virar published_at.
_RE_PUBLICADA_SO_GEEK = re.compile(r"Publicada h[aá]\s+\d+\s+", re.I)
_RE_TITULO_GEEK = re.compile(r"<h3[^>]*>\s*<a[^>]*>(.*?)</a>", re.I | re.S)
_NIVEIS_GEEK = {"júnior", "junior", "pleno", "sênior", "senior",
                "assistente", "especialista", "estagiário", "trainee"}
_REGIMES_GEEK = {"remoto": "remoto", "híbrido": "hibrido",
                 "hibrido": "hibrido", "presencial": "presencial"}


def _idade_geekhunter(texto: str, agora: datetime) -> datetime | None:
    """Data aproximada: instante da coleta menos a idade relativa, cortada
    para o dia (UTC). Sem corte, a data andaria a cada rodada com as horas.
    Atualizada ou texto ausente: None (desconhecida, nunca inventada)."""
    if not _RE_PUBLICADA_SO_GEEK.search(texto or ""):
        return None
    m = _RE_IDADE_GEEK.search(texto)
    if not m:
        return None
    n, unidade = int(m.group(1)), m.group(2).lower()
    delta = {"minuto": timedelta(minutes=n), "hora": timedelta(hours=n),
             "dia": timedelta(days=n), "semana": timedelta(weeks=n),
             "mês": timedelta(days=30 * n), "mes": timedelta(days=30 * n),
             "ano": timedelta(days=365 * n)}[unidade]
    return (agora - delta).replace(hour=0, minute=0, second=0,
                                   microsecond=0)


def parse_geekhunter(html: str, empresa: str = "GeekHunter",
                     agora: datetime | None = None) -> list[JobRecord]:
    """Cards li#job-{slug}: publicada ha X, titulo, nivel, regime, local,
    descricao e requisitos. Empresa so aparece como slug na URL
    (confidential = sigilosa); o slug e o que a fonte expoe."""
    agora = agora or datetime.now(timezone.utc)
    vagas: list[JobRecord] = []
    vistos: set[str] = set()
    for card in _RE_CARD_GEEK.split(html)[1:]:
        link = _RE_LINK_GEEK.search(card)
        if not link or link.group(3) in vistos:
            continue
        titulo_m = _RE_TITULO_GEEK.search(card)
        titulo = _texto(titulo_m.group(1)) if titulo_m else None
        if not titulo:
            continue
        vistos.add(link.group(3))
        sem_svg = re.sub(r"<svg.*?</svg>", " ", card, flags=re.I | re.S)
        # linhas[0] mistura o resto do atributo id com a 1a idade
        # ("Publicada/Atualizada ha X"); titulo e idade se repetem.
        linhas = _linhas(sem_svg)
        idade = next((l for l in linhas if _RE_IDADE_GEEK.search(l)), "")
        resto = [l for l in linhas[1:]
                 if l != titulo and not _RE_IDADE_GEEK.search(l)]
        nivel = regime = local = None
        descricao = None
        if resto and resto[0].lower() in _NIVEIS_GEEK:
            nivel, resto = resto[0], resto[1:]
        if resto and resto[0].lower() in _REGIMES_GEEK:
            regime, resto = _REGIMES_GEEK[resto[0].lower()], resto[1:]
        if resto and resto[0] != "Tarefas e Responsabilidades":
            local, resto = resto[0], resto[1:]
        if "Tarefas e Responsabilidades" in resto:
            i = resto.index("Tarefas e Responsabilidades")
            descricao = " ".join(resto[i + 1:]) or None
        slug_empresa = link.group(2)
        vagas.append(JobRecord(
            source="crawler:geekhunter",
            company=("Confidencial" if slug_empresa == "confidential"
                     else slug_empresa),
            title=titulo,
            url=link.group(1),
            external_id=link.group(3),
            description=descricao,
            location=local,
            work_model=regime,
            seniority=nivel,
            published_at=_idade_geekhunter(idade, agora),
        ))
    return vagas


def coletar_geekhunter(client, board_url: str, empresa: str = "GeekHunter",
                       pagina_inicial: int = 2,
                       orcamento: int = MAX_PAGINAS_GEEKHUNTER) -> ResultadoColeta:
    """Sem marcador de fim confiavel no HTML: nunca completa. Sem teto
    total: o limite e so o orcamento da rodada, e o cursor segue adiante.
    Pagina vazia, 404 ou repetida da anterior reinicia o cursor (parcial);
    nada fecha por isso. Vagas antigas ficam pela janela de last_seen_at."""
    _host(board_url, ("geekhunter.com",), "GeekHunter")
    base = board_url.split("?")[0].rstrip("/")
    vagas: list[JobRecord] = []
    vistos: set[str] = set()
    pagina = 1
    for pagina in _rodada(pagina_inicial, orcamento):
        url = base if pagina == 1 else f"{base}?page={pagina}"
        texto = _get(client, url)
        if texto is None or not _RE_CARD_GEEK.search(texto):
            return _parcial(vagas, f"coleta parcial GeekHunter: pagina "
                            f"{pagina} vazia ou 404; nao e fim, recomeca "
                            "do inicio", proxima=2)
        lote = parse_geekhunter(texto, empresa)
        # IDs do lote contra TODOS os ja vistos na rodada (nao so a pagina
        # vizinha). Lote vazio ou sem nenhum ID novo = pagina repetida.
        if not lote or all(v.identity_key in vistos for v in lote):
            return _parcial(vagas, f"coleta parcial GeekHunter: pagina "
                            f"{pagina} sem vaga nova; nao e fim, recomeca "
                            "do inicio", proxima=2)
        _acumular(vagas, vistos, lote)
    return _parcial(vagas, "coleta parcial GeekHunter: rodada sem marcador "
                    "de fim; fechamento por ausencia suspenso",
                    proxima=pagina + 1)


MAX_PAGINAS_GITHUB = 2        # 2x100 issues abertas por repo
_NIVEIS_GITHUB = {"júnior", "junior", "pleno", "sênior", "senior",
                  "especialista", "estagiário", "estagiario"}
_CONTRATOS_GITHUB = {"clt": "CLT", "pj": "PJ"}
_REGIMES_GITHUB = {"remoto": "remoto", "híbrido": "hibrido",
                   "hibrido": "hibrido", "presencial": "presencial"}


# Issues fixas de regras das comunidades: nao sao vagas. Filtro estreito,
# so por titulo/label conhecidos (validado: backend-br 35 -> 33 e
# frontendbr 11 -> 10 no Muse, 19/12/2026). Vaga real nunca cai aqui.
_RE_REGRAS_GITHUB = re.compile(
    r"^\[(EN-US|PT-BR)\]\s*-\s*(Rules|Regras)\b"
    r"|^ATEN[ÇC]AO:\s*Leia nossas regras", re.I)
_LABELS_AVISO_GITHUB = {"\u26a0\ufe0f avisos"}
VELRINO = "velrino/jobs"


def parse_github_vagas(payload: list, empresa: str,
                       repo: str) -> list[JobRecord]:
    """Issues abertas de frontendbr/vagas e backend-br/vagas. PR fora;
    labels viram nivel/regime/contrato; empresa sai do sufixo
    "na {empresa}" do titulo quando presente."""
    vagas: list[JobRecord] = []
    vistos: set[str] = set()
    for issue in payload or []:
        if not isinstance(issue, dict) or "pull_request" in issue:
            continue
        if issue.get("state") not in (None, "open"):
            continue
        numero, titulo = issue.get("number"), issue.get("title")
        url = issue.get("html_url")
        if numero is None or not titulo or not url:
            continue
        if _RE_REGRAS_GITHUB.search(titulo) or any(
                str(l.get("name", "")).lower() in _LABELS_AVISO_GITHUB
                for l in issue.get("labels") or [] if isinstance(l, dict)):
            continue
        ident = f"{repo}#{numero}"
        if ident in vistos:
            continue
        vistos.add(ident)
        labels = [str(l.get("name", "")) for l in issue.get("labels") or []
                  if isinstance(l, dict)]
        nivel = next((l for l in labels if l.lower() in _NIVEIS_GITHUB),
                     None)
        contrato = next((_CONTRATOS_GITHUB[l.lower()] for l in labels
                         if l.lower() in _CONTRATOS_GITHUB), None)
        regime = next((_REGIMES_GITHUB[l.lower()] for l in labels
                       if l.lower() in _REGIMES_GITHUB), None)
        local = None
        companhia = empresa
        prefixo = re.match(r"\[([^\]]+)\]\s*(.*)", titulo)
        if prefixo and repo == VELRINO:
            # "[Empresa] Cargo: Brazil / Remote" (travessao na fonte): o prefixo e a empresa.
            # Sem travessao nao ha regiao explicita: local fica vazio.
            # Regiao so o que a fonte escreveu (internacional preservada).
            companhia = prefixo.group(1).strip()
            resto = prefixo.group(2).strip()
            cargo, _, onde = resto.partition(" \u2014 ")
            titulo = cargo.strip() or titulo
            local = onde.strip() or None
            if local and "remote" in local.lower():
                regime = regime or "remoto"
        else:
            if prefixo:
                # frontendbr/backend-br: "[Remoto] Cargo na Empresa"
                resto = prefixo.group(2).strip()
                local = prefixo.group(1).strip()
                titulo = resto or titulo
            sufixo = re.search(r"\s+na\s+([^|]+?)\s*$", titulo)
            if sufixo:
                companhia = sufixo.group(1).strip()
        publicada = None
        if issue.get("created_at"):
            try:
                publicada = datetime.fromisoformat(
                    str(issue["created_at"]).replace("Z", "+00:00"))
            except ValueError:
                publicada = None
        vagas.append(JobRecord(
            source="crawler:github-vagas",
            company=companhia,
            title=titulo,
            url=url,
            external_id=ident,
            description=(issue.get("body") or None),
            location=local,
            work_model=regime,
            contract_type=contrato,
            seniority=nivel,
            published_at=publicada,
        ))
    return vagas


def coletar_github_vagas(client, board_url: str,
                         empresa: str = "GitHub Vagas",
                         pagina_inicial: int = 2,
                         orcamento: int = MAX_PAGINAS_GITHUB) -> ResultadoColeta:
    """API de issues (JSON): pagina com menos de 100 itens e o fim
    confiavel. 404 do repo nao e fim: rodada parcial sem vagas."""
    _host(board_url, ("github.com",), "GitHub Vagas")
    partes = [p for p in urlparse(board_url).path.split("/") if p]
    if len(partes) != 2:
        raise ValueError(f"repo GitHub nao reconhecido: {board_url}")
    repo = f"{partes[0]}/{partes[1]}"
    vagas: list[JobRecord] = []
    vistos: set[str] = set()
    proxima = 2
    for pagina in _rodada(pagina_inicial, orcamento):
        url = (f"https://api.github.com/repos/{repo}/issues"
               f"?state=open&per_page=100&page={pagina}")
        texto = _get(client, url)
        if texto is None:
            return _parcial(vagas, f"coleta parcial GitHub {repo}: 404 "
                            "inesperado; nada fecha",
                            proxima=pagina if pagina > 1 else None)
        payload = json.loads(texto)
        if not isinstance(payload, list):
            raise RuntimeError(f"resposta inesperada da API GitHub {repo}")
        _acumular(vagas, vistos, parse_github_vagas(payload, empresa, repo))
        if len(payload) < 100:
            return ResultadoColeta(vagas, completa=pagina_inicial <= 2,
                                   proxima_pagina=2)
        proxima = pagina + 1
    return _parcial(
        vagas, f"coleta parcial GitHub {repo}: rodada de {orcamento} "
        f"paginas ({len(vagas)} vagas); proxima rodada da pagina {proxima}; "
        "fechamento por ausencia suspenso", proxima=proxima)


# ------------------------------------------------------------ ProgramaThor
MAX_PAGINAS_PROGRAMATHOR = 5
_RE_CARD_THOR = re.compile(
    r'<a href="/jobs/(\d+)-([^"]+)">(.*?)</a>', re.I | re.S)
_RE_TITULO_THOR = re.compile(r"<h3[^>]*>(.*?)</h3>", re.I | re.S)
_RE_ICONES_THOR = re.compile(
    r"cell-list-content-icon'>(.*?)</div>", re.I | re.S)
_RE_SPAN = re.compile(r"<span>(.*?)</span>", re.I | re.S)
_RE_TAG_THOR = re.compile(r"tag-list background-gray'>([^<]+)</span>")
_NIVEIS_THOR = {"júnior", "pleno", "sênior", "especialista", "estágio"}
_CONTRATOS_THOR = {"clt": "CLT", "pj": "PJ", "estágio": "Estágio"}


def parse_programathor(html: str,
                       empresa: str = "ProgramaThor") -> list[JobRecord]:
    """Cards /jobs/{id}-{slug}; "VAGA EXTERNA" (internacional) fora.
    Sem data na listagem: published_at None, nunca inventado."""
    vagas: list[JobRecord] = []
    vistos: set[str] = set()
    for ident, slug, interno in _RE_CARD_THOR.findall(html):
        if ident in vistos or "VAGA EXTERNA" in interno:
            continue
        titulo_m = _RE_TITULO_THOR.search(interno)
        if not titulo_m:
            continue
        titulo = _texto(titulo_m.group(1))
        if not titulo:
            continue
        vistos.add(ident)
        icones = []
        bloco_icones = _RE_ICONES_THOR.search(interno)
        if bloco_icones:
            icones = [t for t in (_texto(s) for s in
                                  _RE_SPAN.findall(bloco_icones.group(1)))
                      if t]
        companhia = icones[0] if icones else empresa
        local = icones[1] if len(icones) > 1 else None
        nivel = next((i for i in icones if i.lower() in _NIVEIS_THOR),
                     None)
        contrato = next((_CONTRATOS_THOR[i.lower()] for i in icones
                         if i.lower() in _CONTRATOS_THOR), None)
        tags = [t.strip() for t in _RE_TAG_THOR.findall(interno)]
        vagas.append(JobRecord(
            source="crawler:programathor",
            company=companhia,
            title=titulo,
            url=f"https://programathor.com.br/jobs/{ident}-{slug}",
            external_id=ident,
            description=", ".join(tags) or None,
            location=local,
            work_model=("remoto" if local and "remoto" in local.lower()
                        else None),
            contract_type=contrato,
            seniority=nivel,
        ))
    return vagas


def coletar_programathor(client, board_url: str,
                         empresa: str = "ProgramaThor",
                         pagina_inicial: int = 2,
                         orcamento: int = MAX_PAGINAS_PROGRAMATHOR) -> ResultadoColeta:
    """Pagina sem cards ou 404 nao e fim: rodada parcial e cursor volta ao
    inicio. Fim confiavel = cards presentes e sem link da proxima pagina."""
    _host(board_url, ("programathor.com.br",), "ProgramaThor")
    base = board_url.split("?")[0].rstrip("/")
    vagas: list[JobRecord] = []
    vistos: set[str] = set()
    for pagina in _rodada(pagina_inicial, orcamento):
        url = base if pagina == 1 else f"{base}?page={pagina}"
        texto = _get(client, url)
        if texto is None or not _RE_CARD_THOR.search(texto):
            return _parcial(vagas, f"coleta parcial ProgramaThor: pagina "
                            f"{pagina} sem cards ou 404; nao e fim",
                            proxima=2)
        _acumular(vagas, vistos, parse_programathor(texto, empresa))
        if f"page={pagina + 1}" not in texto:
            return ResultadoColeta(vagas, completa=pagina_inicial <= 2,
                                   proxima_pagina=2)
    return _parcial(
        vagas, f"coleta parcial ProgramaThor: rodada de {orcamento} "
        "paginas com proxima pagina presente; fechamento por ausencia "
        "suspenso", proxima=pagina + 1)


ADAPTADORES_CENTRAIS = {
    "apinfo": coletar_apinfo,
    "geekhunter": coletar_geekhunter,
    "github-vagas": coletar_github_vagas,
    "programathor": coletar_programathor,
}
