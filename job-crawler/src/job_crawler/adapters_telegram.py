"""Fontes Telegram (22/12/2026): canais publicos brasileiros de vagas
lidos pela previa publica t.me/s/<handle>, sem login e sem conta.

Piloto isolado de 22/12/2026 testou 18 canais com previa legivel
sem login. A primeira versao levava so os dois de maior densidade
(javascriptbrvagas, phpbrasilvagas); por decisao do Cassio no mesmo
dia, a fonte soma todos os canais publicos brasileiros de vagas com
previa legivel que o filtro forte segura: meuhomevagas, empregostec,
vagasbrti, vagaumdev, valoreivagas, cafeinavagas e empregobahia.
Fora, documentado: wpbrasil (noticia/evento WordPress, falso positivo
"vagas para o WordCamp"), canalbrasilcode entra na expansao de 23 (vagas encaminhadas com sinal de vaga; curso cai no filtro) e
grupoclubedevagas (spam adulto ativo em 22/12/2026); grupo sem previa
publica fica fora: nada de join, conta dedicada ou bypass.

Educado: PoliteClient (UA identificado, robots, delay, para em
403/429/captcha; 429 reagenda respeitando Retry-After pela politica
da fonte). Uma requisicao por canal por ciclo de 6h, paginando
?before=<id> apenas ate cobrir a janela de 10 dias, com teto de
paginas. Data de publicacao e o datetime da mensagem no HTML da
previa; sem datetime, published_at fica None (nunca recente, nunca
inferido de first/last seen).

Canal e fluxo, nao listagem: mensagem sair da janela da previa nao
prova encerramento, entao a coleta e sempre parcial declarada e o
fechamento por ausencia fica suspenso para estas fontes.

Filtro grosso pre-staging (o filtro fino/score continua no tracker):
portugues, stack acompanhada, sinal de vaga (cargo/contratacao, nao
noticia nem conteudo), sem junior/estagio como nivel unico, sem
ingles avancado/fluente obrigatorio, sem curso/spam. Modalidade
(regra do Cassio, 22/12/2026): vaga remota de qualquer lugar do
Brasil passa, sem limitar a Bahia; presencial explicito so Bahia;
hibrido explicito so Bahia ou polo tech de Santa Catarina.
Modalidade nao declarada passa: quem decide e o tracker, nao o
crawler. E esse filtro que protege dos canais gerais. Dedupe dentro da
coleta por id da mensagem e por empresa+titulo+link normalizado (o
mesmo anuncio republicado no canal entra uma vez); dedupe contra
historico e outras fontes e do tracker/staging, como nas demais
fontes. Canal-digest (@vagas_php, aprovado 22/12/2026 junto com
@vagastirn, fechando 327 + 25 = 352 fontes): mensagem com varias
vagas e link por vaga e dividida em uma vaga por entrada, cada uma
filtrada e deduplicada por empresa+titulo+link, para a mesma vaga
repetida dentro do digest ou em digest seguinte entrar uma vez so.
So contato publico de candidatura que o proprio anuncio publica
(texto integral vai na descricao); nenhum dado de membro e coletado.
Nunca auto-aplica: alimenta staging como qualquer fonte.
"""
from __future__ import annotations

import re
import unicodedata
from datetime import datetime, timedelta, timezone
from urllib.parse import urlparse

from selectolax.lexbor import LexborHTMLParser as HTMLParser

from .http_client import PoliteClient
from .models import JobRecord, ResultadoColeta, normalize_url

CANAIS_TELEGRAM = (
    "javascriptbrvagas", "phpbrasilvagas", "meuhomevagas",
    "empregostec", "vagasbrti", "vagaumdev", "valoreivagas",
    "cafeinavagas", "empregobahia",
    # Meta de 350 fontes (327 + 23 Telegram), 22/12/2026: canais
    # publicos de vaga com previa legivel testados um a um.
    "vagasbackend", "vagastibahia", "vagastechrn",
    "canalbrasilcode", "infovagas_ti", "vagasux", "pythonbrasil",
    "bneempregos", "riovagasrj", "horadoempregodf",
    "empregos_pernambuco", "maisvagases", "vagassp1",
    "empregosbrasiliadf",
    # Pesquisa extra aprovada 22/12/2026: 327 + 25 = 352 fontes.
    "vagas_php", "vagastirn",
)
JANELA_DIAS = 10
MAX_PAGINAS_TELEGRAM = 5   # 5 x ~20 msgs; para antes ao cobrir a janela

_STACK = (
    "react", "next.js", "nextjs", "vue", "nuxt", "angular",
    "typescript", "node.js", "nodejs", "node", "php", "drupal",
    "wordpress", "laravel", "symfony", "javascript", "front-end", "frontend", "front end",
    "full stack", "fullstack", "full-stack",
)
_RE_STACK = re.compile(
    r"(?<![a-z0-9])(" + "|".join(re.escape(t) for t in _STACK) +
    r")(?![a-z0-9])")
_RE_JUNIOR = re.compile(
    r"\b(junior|jr\.?|estagio|estagiario|trainee|aprendiz)\b")
_RE_PLENO_SENIOR = re.compile(
    r"\b(pleno|senior|especialista|staff|principal|tech lead)\b")
_RE_INGLES_AVANCADO = re.compile(
    r"ingles\s+(avancado|fluente|obrigatorio|imprescindivel)|"
    r"(fluencia|fluente)\s+em\s+ingles|english\s+(fluent|advanced|required)")
_RE_INGLES_DIFERENCIAL = re.compile(
    r"ingles\s+(e\s+)?(diferencial|desejavel|nao\s+mandatorio|"
    r"nao\s+obrigatorio|intermediario|basico)")
_RE_CURSO_SPAM = re.compile(
    r"\b(curso|treinamento|mentoria|workshop|bootcamp|coletor de vagas|resumo semanal|"
    r"inscreva-se|turma aberta|wordcamp|evento|webinar|live)\b")
_RE_SINAL_VAGA = re.compile(
    r"\b(vaga|vagas|contratando|contrata-se|oportunidade|"
    r"desenvolvedor|desenvolvedora|developer|programador|"
    r"programadora|pessoa desenvolvedora|analista de sistemas|"
    r"engenheiro de software|software engineer)\b")
_RE_REMOTO = re.compile(
    r"\b(remoto|home\s*office|anywhere|trabalho\s+a\s+distancia)\b")
_RE_PRESENCIAL = re.compile(r"\bpresencial\b")
_RE_HIBRIDO = re.compile(r"\bhibrido\b")
_RE_SC = re.compile(
    r"\b(florianopolis|joinville|blumenau|sao jose|itajai|"
    r"jaragua do sul|chapeco|santa catarina)\b")
_RE_BAHIA = re.compile(
    r"\b(bahia|salvador|feira de santana|vitoria da conquista|"
    r"camacari|itabuna|ilheus|juazeiro|barreiras|"
    r"luis eduardo magalhaes)\b")
_RE_EMPRESA = re.compile(
    r"(?:empresa|contratante)\s*[:\-]\s*([^\n|•]{2,60})", re.I)
_RE_VAGA_TITULO = re.compile(r"^vaga\s*[:\-]\s*", re.I)
_RE_ESPACOS = re.compile(r"\s+")
_RE_LINK_ENTRADA = re.compile(r"🔗\s*(https?://[^\s]+)")
_RE_CABECALHO_DIGEST = re.compile(r"^novas vagas\b", re.I)
_RE_PREFIXO_EMPRESA = re.compile(r"^(.{2,60}?)\s*·\s*\d+\s+vagas?\b", re.I)


def _sem_acento(texto: str) -> str:
    return "".join(c for c in unicodedata.normalize("NFKD", texto)
                   if not unicodedata.combining(c)).lower()


def _handle(board_url: str) -> str:
    """Handle do canal a partir de t.me/s/<handle> ou t.me/<handle>.
    So os canais aprovados: outro handle e erro de config,
    nao fonte nova silenciosa."""
    partes = [p for p in urlparse(board_url).path.split("/") if p]
    if partes and partes[0] == "s":
        partes = partes[1:]
    host = urlparse(board_url).hostname or ""
    if host not in ("t.me", "telegram.me") or len(partes) != 1:
        raise ValueError(f"canal Telegram nao reconhecido: {board_url}")
    handle = partes[0].lower()
    if handle not in CANAIS_TELEGRAM:
        raise ValueError(f"canal Telegram fora da lista aprovada: {handle}")
    return handle


def _titulo(texto: str) -> str | None:
    """Primeira linha significativa do anuncio, sem enfeite."""
    for linha in texto.splitlines():
        limpa = _RE_ESPACOS.sub(" ", linha).strip(" *#•-–—:🚀🧠👉📍💼")
        limpa = _RE_VAGA_TITULO.sub("", limpa).strip()
        # Cabecalho do digest e prefixo "Empresa · N vagas" nao sao
        # titulo da vaga.
        if _RE_CABECALHO_DIGEST.match(_sem_acento(limpa)):
            continue
        if _RE_PREFIXO_EMPRESA.match(limpa):
            continue
        if len(limpa) >= 8 and re.search(r"[A-Za-zÀ-ÿ]", limpa):
            return limpa[:140]
    return None


def _empresa(texto: str, titulo: str, canal: str) -> str:
    m = _RE_EMPRESA.search(texto)
    if m:
        nome = _RE_ESPACOS.sub(" ", m.group(1)).strip(" .-*")
        if nome:
            return nome[:80]
    # Digest: prefixo "Empresa · N vagas" ou meta
    # "Empresa · Local · Remoto · Senior · Stack".
    for linha in texto.splitlines():
        m = _RE_PREFIXO_EMPRESA.match(linha.strip())
        if m:
            return _RE_ESPACOS.sub(" ", m.group(1)).strip(" .-*")[:80]
    for linha in texto.splitlines()[1:]:
        if " · " in linha:
            primeira = linha.split(" · ", 1)[0].strip(" .-*")
            norm = _sem_acento(primeira)
            if (2 <= len(primeira) <= 60
                    and not _RE_REMOTO.search(norm)
                    and not _RE_PRESENCIAL.search(norm)
                    and not _RE_HIBRIDO.search(norm)
                    and not _RE_STACK.search(norm)
                    and not re.search(r"[,\-]\s*[A-Z]{2}$", primeira)
                    and not _RE_PLENO_SENIOR.search(norm)
                    and "rails" not in norm and ")" not in primeira
                    and norm not in ("brasil", "remoto")):
                return primeira[:80]
            break
    # "Cargo | Empresa" ou "Cargo - Empresa" na primeira linha.
    for sep in (" | ", " – ", " — "):
        if sep in titulo:
            resto = titulo.rsplit(sep, 1)[1].strip()
            if 2 <= len(resto) <= 60 and not _RE_STACK.search(
                    _sem_acento(resto)):
                return resto
    return canal


def _senioridade(norm: str) -> str | None:
    if re.search(r"\b(senior|especialista|staff|principal)\b", norm):
        return "Senior"
    if "pleno" in norm:
        return "Pleno"
    return None


def _no_perfil(norm: str, digest: bool = False) -> bool:
    """Filtro grosso pre-staging; ver docstring do modulo. Em
    entrada de digest o sinal de vaga vem do proprio digest
    (titulo curto tipo "PHP Senior" nao traz a palavra vaga)."""
    if not _RE_STACK.search(norm):
        return False
    if not digest and not _RE_SINAL_VAGA.search(norm):
        return False
    if _RE_CURSO_SPAM.search(norm):
        return False
    if _RE_JUNIOR.search(norm) and not _RE_PLENO_SENIOR.search(norm):
        return False
    if _RE_INGLES_AVANCADO.search(norm) and not \
            _RE_INGLES_DIFERENCIAL.search(norm):
        return False
    # Remoto de qualquer lugar do Brasil passa (sem limitar a
    # Bahia). Presencial explicito so Bahia; hibrido explicito so
    # Bahia ou polo tech de Santa Catarina. Sem modalidade
    # declarada, passa para o tracker decidir.
    if _RE_PRESENCIAL.search(norm) and not _RE_REMOTO.search(norm) \
            and not _RE_BAHIA.search(norm):
        return False
    if _RE_HIBRIDO.search(norm) and not _RE_REMOTO.search(norm) \
            and not _RE_BAHIA.search(norm) and not _RE_SC.search(norm):
        return False
    return True


def _texto_com_links(corpo) -> str:
    """Texto da mensagem preservando o href do link de cada vaga:
    ancora precedida de 🔗 vira linha "🔗 <href>"; ancora comum
    (empresa, hashtag) vira so o texto dela."""
    partes: list[str] = []

    def andar(no) -> None:
        if no.tag == "br":
            partes.append("\n")
            return
        if no.tag == "-text":
            partes.append(no.text(deep=False) or "")
            return
        if no.tag == "a":
            href = (no.attributes.get("href") or "").strip()
            antes = "".join(partes).rstrip()
            if href.startswith(("http://", "https://")) \
                    and antes.endswith("🔗"):
                partes.append(f" {href}\n")
            else:
                partes.append(no.text(separator=" ") or "")
            return
        filho = no.child
        while filho is not None:
            andar(filho)
            filho = filho.next

    andar(corpo)
    return "".join(partes).strip()


def _entradas(texto: str) -> list[tuple[str, str | None]]:
    """Mensagem comum -> [(texto, None)]. Digest (cabecalho
    "Novas vagas" ou 2+ links de vaga) -> uma entrada por vaga,
    (texto da entrada, link externo dela). O resto depois do
    ultimo link (rodape do digest) e descartado."""
    links = list(_RE_LINK_ENTRADA.finditer(texto))
    cabecalho = bool(_RE_CABECALHO_DIGEST.search(
        _sem_acento(texto[:80])))
    if not links or (len(links) < 2 and not cabecalho):
        return [(texto, None)]
    entradas: list[tuple[str, str | None]] = []
    inicio = 0
    for m in links:
        entrada = texto[inicio:m.start()].strip(" \n,;")
        if entrada:
            entradas.append((entrada, m.group(1).rstrip(").,;")))
        inicio = m.end()
    return entradas or [(texto, None)]


def parse_telegram(html: str, handle: str,
                   canal: str = "Telegram") -> list[JobRecord]:
    """Mensagens da previa publica -> vagas no perfil, dedupe interno
    por id e por empresa+titulo+link normalizado. Digest vira uma
    vaga por entrada."""
    arvore = HTMLParser(html)
    vagas: list[JobRecord] = []
    ids: set[str] = set()
    chaves: set[str] = set()
    for msg in arvore.css("div.tgme_widget_message"):
        post = msg.attributes.get("data-post") or ""
        if "/" not in post:
            continue
        msg_handle, _, msg_id = post.rpartition("/")
        if msg_handle.lower() != handle or not msg_id.isdigit():
            continue
        if msg_id in ids:
            continue
        ids.add(msg_id)
        corpo = msg.css_first("div.tgme_widget_message_text")
        if corpo is None:
            continue
        texto = _texto_com_links(corpo)
        if not texto:
            continue
        publicada = None
        tempo = msg.css_first("a.tgme_widget_message_date time")
        if tempo is not None:
            bruto = tempo.attributes.get("datetime") or ""
            try:
                publicada = datetime.fromisoformat(
                    bruto.replace("Z", "+00:00"))
                if publicada.tzinfo is None:
                    publicada = publicada.replace(tzinfo=timezone.utc)
            except ValueError:
                publicada = None
        entradas = _entradas(texto)
        digest = len(entradas) > 1 or entradas[0][1] is not None
        for indice, (entrada, link) in enumerate(entradas):
            norm = _sem_acento(entrada)
            if not _no_perfil(norm, digest=digest):
                continue
            titulo = _titulo(entrada)
            if not titulo:
                continue
            empresa = _empresa(entrada, titulo, canal)
            # Dedupe empresa+titulo+link: a mesma vaga repetida
            # dentro do digest ou em digest seguinte entra uma vez.
            chave = (f"{_sem_acento(empresa)}|{_sem_acento(titulo)}|"
                     f"{normalize_url(link) if link else ''}")
            if chave in chaves:
                continue
            chaves.add(chave)
            remoto = bool(_RE_REMOTO.search(norm))
            vagas.append(JobRecord(
                source="crawler:telegram",
                company=empresa,
                title=titulo,
                url=link or f"https://t.me/{handle}/{msg_id}",
                external_id=(f"{handle}:{msg_id}:{indice}"
                             if digest else f"{handle}:{msg_id}"),
                description=entrada,
                location=("Bahia" if _RE_BAHIA.search(norm)
                          else "Remoto" if remoto else None),
                work_model="remoto" if remoto else None,
                contract_type=("PJ" if re.search(r"\bpj\b", norm)
                               else "CLT" if re.search(r"\bclt\b", norm)
                               else None),
                seniority=_senioridade(norm),
                published_at=publicada,
            ))
    return vagas


def _ids_e_datas(html: str, handle: str) -> list[tuple[int, datetime | None]]:
    """(id, datetime) de todas as mensagens da pagina, mesmo as fora
    do perfil: e o que decide paginacao e janela, nao o filtro."""
    arvore = HTMLParser(html)
    saida = []
    for msg in arvore.css("div.tgme_widget_message"):
        post = msg.attributes.get("data-post") or ""
        msg_handle, _, msg_id = post.rpartition("/")
        if msg_handle.lower() != handle or not msg_id.isdigit():
            continue
        data = None
        tempo = msg.css_first("a.tgme_widget_message_date time")
        if tempo is not None:
            bruto = tempo.attributes.get("datetime") or ""
            try:
                data = datetime.fromisoformat(bruto.replace("Z", "+00:00"))
                if data.tzinfo is None:
                    data = data.replace(tzinfo=timezone.utc)
            except ValueError:
                data = None
        saida.append((int(msg_id), data))
    return saida


def coletar_telegram(client: PoliteClient, board_url: str,
                     empresa: str = "Telegram",
                     agora: datetime | None = None) -> ResultadoColeta:
    """Previa publica do canal, paginando ?before=<id> so ate cobrir
    JANELA_DIAS. Sempre parcial: fluxo nao prova encerramento."""
    handle = _handle(board_url)
    agora = agora or datetime.now(timezone.utc)
    limite = agora - timedelta(days=JANELA_DIAS)
    vagas: list[JobRecord] = []
    vistos: set[str] = set()
    chaves: set[str] = set()
    url = f"https://t.me/s/{handle}"
    paginas = 0
    while paginas < MAX_PAGINAS_TELEGRAM:
        status, _final, texto = client.get(url)
        if status == 404:
            return ResultadoColeta(
                vagas, completa=False,
                motivo=f"coleta parcial Telegram @{handle}: 404 "
                       "inesperado; nada fecha")
        if status != 200:
            raise RuntimeError(f"HTTP {status} em {url}")
        paginas += 1
        mensagens = _ids_e_datas(texto, handle)
        if not mensagens:
            break
        for vaga in parse_telegram(texto, handle, empresa):
            chave = (f"{_sem_acento(vaga.company)}|"
                     f"{_sem_acento(vaga.title)}|"
                     f"{normalize_url(vaga.url)}")
            if vaga.identity_key in vistos or chave in chaves:
                continue
            vistos.add(vaga.identity_key)
            chaves.add(chave)
            vagas.append(vaga)
        menor_id = min(i for i, _ in mensagens)
        datas = [d for _, d in mensagens if d is not None]
        # Janela coberta quando a mensagem mais antiga datada da
        # pagina ja passou do limite; sem data nenhuma, nao pagina
        # no escuro (data desconhecida nao vira janela).
        if not datas or min(datas) <= limite:
            break
        url = f"https://t.me/s/{handle}?before={menor_id}"
    return ResultadoColeta(
        vagas, completa=False,
        motivo=f"coleta parcial Telegram @{handle}: janela de "
               f"{JANELA_DIAS} dias em {paginas} pagina(s) da previa "
               f"publica ({len(vagas)} vagas); fechamento por "
               "ausencia suspenso")


ADAPTADORES_TELEGRAM = {
    "telegram": coletar_telegram,
}
