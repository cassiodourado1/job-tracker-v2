"""Extratores genericos: JSON-LD JobPosting, HTML de listagem, RSS/XML."""
from __future__ import annotations

import json
import re
import unicodedata
import xml.etree.ElementTree as ET
from datetime import datetime, timezone
from urllib.parse import parse_qs, urljoin, urlparse

from selectolax.lexbor import LexborHTMLParser as HTMLParser

from .models import JobRecord

RE_JSONLD = re.compile(
    r'<script[^>]+type=["\']application/ld\+json["\'][^>]*>(.*?)</script>',
    re.I | re.S)


def _data(valor: str | None) -> datetime | None:
    if not valor:
        return None
    try:
        return datetime.fromisoformat(valor.replace("Z", "+00:00"))
    except ValueError:
        return None


def _data_aware(valor) -> datetime | None:
    if not isinstance(valor, str) or not valor.strip():
        return None
    data = _data(valor.strip())
    if data is None:
        return None
    return data if data.tzinfo else data.replace(tzinfo=timezone.utc)


def extrair_data_publicacao(html: str) -> datetime | None:
    """Data de publicacao dos metadados estruturados da pagina da vaga.

    Muita pagina de vaga nao mostra a data no texto visivel nem na
    listagem, mas a declara nos metadados: JSON-LD JobPosting
    ``datePosted``, ``article:published_time``, ``itemprop=datePosted``
    ou ``<time datetime>``. Sem nenhum deles, devolve None — data
    desconhecida continua desconhecida, nunca vira a data da coleta.
    """
    for bloco in RE_JSONLD.findall(html):
        try:
            dados = json.loads(bloco)
        except json.JSONDecodeError:
            continue
        pilha = [dados]
        while pilha:
            item = pilha.pop()
            if isinstance(item, list):
                pilha.extend(item)
            elif isinstance(item, dict):
                data = _data_aware(item.get("datePosted")
                                   or item.get("datePublished"))
                if data:
                    return data
                pilha.extend(v for v in item.values()
                             if isinstance(v, (dict, list)))
    arvore = HTMLParser(html)
    for sel in ('meta[property="article:published_time"]',
                'meta[itemprop="datePosted"]',
                'meta[name="date"]'):
        el = arvore.css_first(sel)
        if el:
            data = _data_aware(el.attributes.get("content"))
            if data:
                return data
    el = arvore.css_first("time[datetime]")
    if el:
        return _data_aware(el.attributes.get("datetime"))
    return None


def _encerrada(valid_through: str | None) -> bool:
    """validThrough no passado = encerramento explicito da fonte."""
    vt = _data(valid_through)
    if vt is None:
        return False
    if vt.tzinfo is None:
        vt = vt.replace(tzinfo=timezone.utc)
    return vt < datetime.now(timezone.utc)


def _texto(valor) -> str | None:
    if isinstance(valor, str):
        return re.sub(r"<[^>]+>", " ", valor).strip() or None
    return None


def extrair_jsonld(html: str, url_base: str, empresa: str,
                   source: str = "crawler:json-ld") -> list[JobRecord]:
    vagas: list[JobRecord] = []
    for bloco in RE_JSONLD.findall(html):
        try:
            dados = json.loads(bloco)
        except json.JSONDecodeError:
            continue
        itens = dados if isinstance(dados, list) else [dados]
        # @graph aninhado
        expandidos = []
        for item in itens:
            if isinstance(item, dict) and isinstance(item.get("@graph"), list):
                expandidos += item["@graph"]
            else:
                expandidos.append(item)
        for item in expandidos:
            if not isinstance(item, dict) or item.get("@type") != "JobPosting":
                continue
            titulo = _texto(item.get("title"))
            if not titulo:
                continue
            org = item.get("hiringOrganization") or {}
            loc = item.get("jobLocation") or {}
            endereco = loc.get("address") or {} if isinstance(loc, dict) else {}
            local = ", ".join(filter(None, [endereco.get("addressLocality"),
                                            endereco.get("addressRegion")])) or None
            salario = item.get("baseSalary") or {}
            valor = salario.get("value") or {} if isinstance(salario, dict) else {}
            vagas.append(JobRecord(
                source=source,
                company=_texto(org.get("name")) or empresa,
                title=titulo,
                url=urljoin(url_base, item.get("url") or url_base),
                external_id=str(item["identifier"]["value"])
                if isinstance(item.get("identifier"), dict)
                and item["identifier"].get("value") else None,
                description=_texto(item.get("description")),
                location=local,
                work_model="remoto" if item.get("jobLocationType") == "TELECOMMUTE" else None,
                contract_type=_texto(item.get("employmentType")),
                salary_text=str(valor.get("value")) if valor.get("value") else None,
                published_at=_data(item.get("datePosted")),
                explicit_closed=_encerrada(item.get("validThrough")),
            ))
    return vagas



# --- Site proprio: links de vaga, listagem em pagina unica, dominio ---
_SUFIXOS_3 = {"com.br","org.br","net.br","ind.br","gov.br","edu.br",
              "coop.br","art.br","emp.br","mil.br","tur.br","eco.br",
              "etc.br","far.br","imb.br","inf.br","jus.br","leg.br",
              "med.br","mus.br","not.br","odo.br","ppg.br","pro.br",
              "psc.br","psi.br","rec.br","srv.br","tmp.br","trd.br",
              "vet.br","zlg.br","blog.br","flog.br","nom.br","vlog.br",
              "wiki.br","co.uk","com.au","com.mx","com.ar","com.co"}


def dominio_registravel(host: str) -> str:
    """example.com.br de www.carreiras.example.com.br (sem PSL externa)."""
    host = (host or "").lower().split(":")[0].removeprefix("www.")
    partes = [x for x in host.split(".") if x]
    if len(partes) >= 3 and ".".join(partes[-2:]) in _SUFIXOS_3:
        return ".".join(partes[-3:])
    return ".".join(partes[-2:]) if len(partes) >= 2 else host


def _norm(texto: str) -> str:
    sem = unicodedata.normalize("NFKD", texto.lower())
    sem = "".join(c for c in sem if not unicodedata.combining(c))
    return re.sub(r"[^a-z0-9 ]", " ", sem).strip()


# Titulos que sao CTA/secao da pagina de carreiras, nao vaga (evidencia
# 17/12/2026: "Beneficios", "Quero me inscrever", "Confira nossas vagas"
# viravam vaga na staging). Comparacao normalizada (sem acento/pontuacao).
_TITULOS_GENERICOS = {
    "carreiras", "carreira", "vagas", "vaga", "jobs", "job",
    "oportunidades", "oportunidade", "saiba mais", "ver vaga",
    "ver vagas", "ver todas as vagas", "ver vagas disponiveis",
    "ver nossas vagas", "confira nossas vagas", "confira as vagas",
    "confira nossas vagas abertas", "conheca nossas vagas",
    "conhecer nossas vagas", "conheca detalhes dos times",
    "banco de talentos", "candidate se", "candidatar se",
    "candidatar", "inscrever se", "quero me inscrever",
    "quero me candidatar", "cadastrar curriculo",
    "cadastre seu curriculo", "envie seu curriculo",
    "acesse seu perfil", "beneficios", "cultura e valores",
    "cultura", "valores", "depoimentos", "sobre nos", "quem somos",
    "processo seletivo", "nossas vagas", "vagas abertas",
    "areas de atuacao", "conheca as vagas", "veja as vagas",
    "aplicar", "apply", "apply now", "learn more", "mais detalhes",
    "detalhes", "linkedin", "glassdoor", "conheca agora",
    "confira as oportunidades", "confira oportunidades academicas",
    "cadastrar para voos futuros", "candidate se tambem pelo linkedin",
    "clique e conheca a nossa stack", "nossa stack", "enviar curriculo",
    "relatorio de igualdade salarial", "lei n 14 611",
    "conferir mais vagas", "find my job", "culture pillars",
}
# Slugs de secao sob /carreiras/<secao>: nao sao vaga individual.
_SLUGS_SECAO = {
    "beneficios", "cultura", "valores", "cultura-e-valores",
    "depoimentos", "sobre", "sobre-nos", "quem-somos",
    "processo-seletivo", "faq", "diversidade", "inclusao",
    "igualdade-salarial", "relatorio-de-igualdade-salarial",
    "stack", "tecnologias", "times", "equipe", "areas",
    "areas-de-atuacao", "banco-de-talentos", "talentos",
    "cadastrar-curriculo", "cadastro", "login", "perfil",
    "acesse-seu-perfil", "oportunidades-academicas",
}
RE_LINK_VAGA = re.compile(
    r"/(vaga|vagas|job|jobs|oportunidade|oportunidades|carreira|"
    r"carreiras|trabalhe-conosco|position|positions|opening|openings)"
    r"/[^/]+", re.I)
_RE_ARQUIVO = re.compile(r"\.(png|jpe?g|svg|gif|webp|pdf|css|js|ico)$", re.I)


def _titulo_do_slug(url: str) -> str | None:
    slug = urlparse(url).path.rstrip("/").rsplit("/", 1)[-1]
    slug = re.sub(r"\.(html?|php|asp|aspx)$", "", slug.lower())
    if slug in _SLUGS_SECAO:
        return None
    slug = re.sub(r"^\d+[-_]", "", slug)
    palavras = [w for w in re.split(r"[-_]+", slug) if w]
    if len(palavras) < 2:
        return None
    titulo = " ".join(palavras).capitalize()
    return titulo if 8 <= len(titulo) <= 140 else None


def _titulo_ancora(a) -> str | None:
    for sel in ("h1", "h2", "h3", "h4", "strong"):
        el = a.css_first(sel)
        if el:
            t = re.sub(r"\s+", " ", el.text(strip=True)).strip()
            if 8 <= len(t) <= 140 and _norm(t) not in _TITULOS_GENERICOS:
                return t
    bruto = a.text(separator="\n") if a.text() else ""
    bruto = re.split(r"Estamos em busca|Ver vaga e se candidatar|"
                     r"Candidate-se|Candidatar-se", bruto)[0]
    bruto = re.sub(r"([A-ZÀ-Ú][a-zà-ú]+)/[A-Z]{2}\s*$", "", bruto.strip())
    linhas = [re.sub(r"\s+", " ", x).strip() for x in bruto.split("\n")]
    linhas = [x for x in linhas if x]
    for linha in linhas:
        if 8 <= len(linha) <= 140 and _norm(linha) not in _TITULOS_GENERICOS:
            return linha
    return None


def extrair_html(html: str, url_base: str, empresa: str,
                 source: str = "crawler:site-proprio") -> list[JobRecord]:
    """Links de vaga no MESMO dominio registravel da pagina de carreiras.

    Rejeita CTA/secao (Beneficios, Quero me inscrever...), arquivo,
    link externo (ex.: exame.com/carreira/... numa pagina alheia) e a
    propria listagem. Ancora com texto generico mas slug de vaga usa o
    titulo derivado do slug (padrao "Quero me inscrever" -> /vagas/<slug>).
    """
    arvore = HTMLParser(html)
    vagas, vistos = [], set()
    base_reg = dominio_registravel(urlparse(url_base).netloc)
    for a in arvore.css("a[href]"):
        href = a.attributes.get("href") or ""
        if href.startswith(("#", "mailto:", "tel:", "javascript:")):
            continue
        url = urljoin(url_base, href)
        p = urlparse(url)
        if dominio_registravel(p.netloc) != base_reg:
            continue
        if _RE_ARQUIVO.search(p.path):
            continue
        q = parse_qs(p.query)
        if not (RE_LINK_VAGA.search(p.path)
                or any(k in q for k in ("vaga", "job", "vaga_id", "job_id"))):
            continue
        if url.rstrip("/") == url_base.rstrip("/") or url in vistos:
            continue
        slug = p.path.rstrip("/").rsplit("/", 1)[-1].lower()
        if slug in _SLUGS_SECAO:
            continue
        titulo = _titulo_ancora(a) or _titulo_do_slug(url)
        if not titulo or _norm(titulo) in _TITULOS_GENERICOS:
            continue
        if not titulo_parece_cargo(titulo):
            continue
        vistos.add(url)
        vagas.append(JobRecord(source=source, company=empresa,
                               title=titulo, url=url))
    return vagas


# Cargo reconhecivel num titulo de vaga. Sem isto, secao/area da pagina
# de carreiras ("Data Science", "Culture & Pillars", "Bate-papo com
# People", "Talent Pool") vira vaga na staging (evidencia 17/12/2026).
_RE_CARGO = re.compile(
    r"\b(desenvolvedor|desenvolvedora|developer|dev|engenheir|"
    r"analista|designer|gerente|especialista|assistente|auxiliar|"
    r"consultor|arquitet|cientista|coordenador|supervisor|vendedor|"
    r"executiv|sdr|bdr|product owner|product manager|devops|qa|"
    r"atendimento ao cliente|tech lead|full ?stack|front ?end|back ?end|"
    r"programador|estagiari|trainee|recrutador|recepcionista|"
    r"operador|tecnico|atendente|promotor|estoquista|motorista|"
    r"enfermeir|professor|instrutor|redator|copywriter|"
    r"social media|gestor|lider|diretor|scrum|pesquisador|"
    r"advogado|contador|software engineer|data engineer|"
    r"web design|customer service|customer success|service desk|"
    r"sales ops|filmmaker|videomaker|account executive|"
    r"atendimento (pleno|senior|junior)|estrategista|balconista|"
    r"cozinheir|acougueir|fiscal de|conferente|repositor|"
    r"pessoa desenvolvedora|coordenadora|supervisora|consultora|"
    r"vendedora|executiva|estagiaria|recrutadora|operadora|"
    r"tecnica|promotora|enfermeira|professora|instrutora|"
    r"redatora|gestora|diretora|pesquisadora|advogada|contadora|"
    r"engenheira|arquiteta)\w*\b",
    re.I)


_CARGOS_PALAVRA_UNICA = {
    "programador", "programadora", "desenvolvedor", "desenvolvedora",
    "designer", "sdr", "bdr", "trainee", "estagiario", "estagiaria",
    "recrutador", "recrutadora", "vendedor", "vendedora", "copywriter",
    "devops", "qa",
}


def titulo_parece_cargo(titulo: str) -> bool:
    titulo = re.sub(r"(?<=[a-zà-ú])(?=[A-ZÀ-Ú])", " ", titulo)
    baixo = titulo.lower()
    if "banco de talentos" in baixo or "talent pool" in baixo:
        return False
    palavras = _norm(titulo).split()
    # Slug "vaga-desenvolvedor" / titulo "Vaga: Programador": o prefixo
    # nao e parte do cargo.
    while palavras and palavras[0] in ("vaga", "vagas", "oportunidade"):
        palavras = palavras[1:]
    if len(palavras) == 1:
        return palavras[0] in _CARGOS_PALAVRA_UNICA
    if len(palavras) < 2:
        return False
    return bool(_RE_CARGO.search(titulo))


_RE_LISTAGEM = re.compile(
    r"vagas abertas|vagas em aberto|oportunidades abertas|posi[cç][oõ]es abertas|"
    r"vagas dispon[ií]veis|oportunidades dispon[ií]veis|"
    r"oportunidades que transformam|o que estamos contratando|"
    r"estamos contratando|nossas oportunidades|"
    r"open positions|open roles", re.I)


def extrair_listagem_titulos(html: str, url_base: str, empresa: str,
                             source: str = "crawler:site-proprio"
                             ) -> list[JobRecord]:
    """Pagina unica que lista vagas em titulos, sem link individual
    (padrao comum em software house/agencia pequena).

    So entra se a pagina anuncia vagas abertas E o titulo (h2-h4) parece
    cargo; identidade pelo slug do titulo (external_id), URL com ancora.
    Sem marcador de listagem, retorna [] (nao inventa vaga de heading).
    """
    if not _RE_LISTAGEM.search(html):
        return []
    arvore = HTMLParser(html)
    vagas, vistos = [], set()
    marcador_visto = False
    for h in arvore.css("h2, h3, h4"):
        titulo = re.sub(r"\s+", " ", h.text(strip=True)).strip()
        if _RE_LISTAGEM.search(titulo):
            marcador_visto = True
            continue
        if _norm(titulo) in ("depoimentos", "beneficios") or \
                _norm(titulo).startswith("como e trabalhar"):
            # Secao depois da listagem: heading de depoimento com
            # cargo da pessoa nao e vaga (evidencia: Codex).
            if marcador_visto or vagas:
                break
            continue
        if not (8 <= len(titulo) <= 100):
            continue
        if _norm(titulo) in _TITULOS_GENERICOS \
                or re.search(r"formulario|whatsapp|preencha|fale com|"
                             r"atendentes|newsletter|consultoria especialista|"
                             r"anos de repertorio|totalmente dedicada",
                             _norm(titulo)) \
                or (len(titulo) > 70 and "," in titulo) \
                or not titulo_parece_cargo(titulo):
            continue
        slug = re.sub(r"[^a-z0-9]+", "-", _norm(titulo)).strip("-")
        if not slug or slug in vistos:
            continue
        vistos.add(slug)
        vagas.append(JobRecord(
            source=source, company=empresa, title=titulo,
            url=f"{url_base.rstrip('/')}#{slug}", external_id=slug))
    return vagas


def extrair_rss(xml: str, empresa: str,
                source: str = "crawler:rss") -> list[JobRecord]:
    vagas = []
    try:
        raiz = ET.fromstring(xml)
    except ET.ParseError:
        return vagas
    for item in raiz.iter("item"):
        titulo = (item.findtext("title") or "").strip()
        link = (item.findtext("link") or "").strip()
        if titulo and link:
            vagas.append(JobRecord(
                source=source, company=empresa, title=titulo, url=link,
                description=_texto(item.findtext("description")),
                external_id=(item.findtext("guid") or "").strip() or None))
    return vagas
