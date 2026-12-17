"""Adaptadores extra (frente plataformas novas) — modulo proprio p/ nao conflitar.

Plataforma nova escolhida: Workable. Evidencia 17/12/2026: indice de carreiras
BR (tools.yukai.uk, 16/12/2026) lista Workable 45 empresas c/ vagas de software
no Brasil vs Breezy 23, BambooHR 14; Teamtailor/Personio/Kenoby/Convenia sem
presenca BR relevante nas buscas (Kenoby so historico 2020-21). Empresas BR no
Workable verificadas: bxblue (apply.workable.com/bxblue), Workana, Valsoft/Fast
Medic (Curitiba). Tracker nao le Workable.

API publica do widget (a mesma que sites de carreiras embutem, sem login):
GET https://apply.workable.com/api/v1/widget/accounts/{slug}
-> {name, jobs:[{title, shortcode, url, telecommuting, employment_type,
   published_on, country, city, state, locations[]}]}  (verificado 200)
Sem ?details=true: payload menor, sem descricao (descricao fica p/ pagina da
vaga/JSON-LD se necessario; titulo+url+local bastam p/ staging/dedupe).

Genericos reforcados (RSS 2.0 + Atom, sitemap urlset/index, JSON-LD robusto)
ficam aqui sem tocar extractors.py; cli pode importar daqui quando integrar.
Educado: PoliteClient (robots, delay, para 403/429/captcha). Sem bypass.
"""
from __future__ import annotations

import json
import re
import xml.etree.ElementTree as ET
from datetime import datetime, timezone
from urllib.parse import urljoin, urlparse

from .http_client import PoliteClient
from .models import JobRecord, ResultadoColeta

MAX_SITEMAPS = 5
MAX_VAGAS_SITEMAP = 500
_RE_TAGS = re.compile(r"<[^>]+>")
_RE_ESPACOS = re.compile(r"\s+")
_RE_VAGA_URL = re.compile(
    r"/(vaga|vagas|job|jobs|oportunidade|oportunidades|career|careers|"
    r"carreira|carreiras|position|positions|opening|openings)[/-]", re.I)


def _texto(valor) -> str | None:
    if not isinstance(valor, str) or not valor.strip():
        return None
    return _RE_ESPACOS.sub(" ", _RE_TAGS.sub(" ", valor)).strip() or None


def _data(valor) -> datetime | None:
    if not isinstance(valor, str) or not valor.strip():
        return None
    try:
        dt = datetime.fromisoformat(valor.strip().replace("Z", "+00:00"))
    except ValueError:
        return None
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


# ------------------------------------------------------------------ Workable

def slug_workable(board_url: str) -> str | None:
    p = urlparse(board_url)
    if (p.hostname or "") != "apply.workable.com":
        return None
    partes = [x for x in p.path.split("/") if x]
    return partes[0] if partes and partes[0] not in ("j", "api") else None


def parse_workable(payload: dict, slug: str, empresa: str) -> list[JobRecord]:
    vagas: list[JobRecord] = []
    nome = _texto(payload.get("name")) or empresa
    for j in payload.get("jobs") or []:
        if not isinstance(j, dict):
            continue
        titulo, code = _texto(j.get("title")), j.get("shortcode")
        if not titulo or not code:
            continue
        locais = j.get("locations") or []
        primeiro = locais[0] if locais and isinstance(locais[0], dict) else {}
        cidade = j.get("city") or primeiro.get("city")
        uf = j.get("state") or primeiro.get("region")
        pais = j.get("country") or primeiro.get("country")
        local = ", ".join(filter(None, [cidade, uf, pais])) or None
        vagas.append(JobRecord(
            source="crawler:workable",
            company=nome,
            title=titulo,
            url=j.get("url") or f"https://apply.workable.com/{slug}/j/{code}/",
            external_id=str(code),
            location=local,
            work_model="remoto" if j.get("telecommuting") else None,
            contract_type=_texto(j.get("employment_type")),
            seniority=_texto(j.get("experience")),
            published_at=_data(j.get("published_on") or j.get("created_at")),
        ))
    return vagas


def coletar_workable(client: PoliteClient, board_url: str,
                     empresa: str) -> list[JobRecord]:
    slug = slug_workable(board_url)
    if not slug:
        raise ValueError(f"board Workable nao reconhecido: {board_url}")
    url = f"https://apply.workable.com/api/v1/widget/accounts/{slug}"
    status, _final, texto = client.get(url)
    if status == 404:
        return []  # conta inexistente/desativada: sem vagas, sem insistir
    if status != 200:
        raise RuntimeError(f"HTTP {status} em {url}")
    return parse_workable(json.loads(texto), slug, empresa)


# ------------------------------------------------------- RSS 2.0 + Atom

def _local(tag: str) -> str:
    return tag.rsplit("}", 1)[-1].lower()


def extrair_feed(xml: str, empresa: str,
                 source: str = "crawler:rss") -> list[JobRecord]:
    """RSS item + Atom entry; guid/id vira external_id; pubDate/updated data."""
    try:
        raiz = ET.fromstring(xml)
    except ET.ParseError:
        return []
    vagas, vistos = [], set()
    for item in raiz.iter():
        if _local(item.tag) not in ("item", "entry"):
            continue
        campos: dict[str, str] = {}
        link_atom = None
        for filho in item:
            nome = _local(filho.tag)
            if nome == "link" and filho.get("href"):
                if filho.get("rel") in (None, "alternate"):
                    link_atom = filho.get("href")
            elif filho.text and filho.text.strip():
                campos.setdefault(nome, filho.text.strip())
        titulo = _texto(campos.get("title"))
        link = campos.get("link") or link_atom
        if not titulo or not link or link in vistos:
            continue
        vistos.add(link)
        vagas.append(JobRecord(
            source=source, company=empresa, title=titulo, url=link,
            description=_texto(campos.get("description") or campos.get("summary")
                               or campos.get("content")),
            external_id=campos.get("guid") or campos.get("id") or None,
            published_at=_data(campos.get("pubdate") or campos.get("published")
                               or campos.get("updated"))))
    return vagas


# ------------------------------------------------------------------ Sitemap

def _titulo_do_slug(url: str) -> str | None:
    slug = urlparse(url).path.rstrip("/").rsplit("/", 1)[-1]
    slug = re.sub(r"\.(html?|php)$", "", slug)
    slug = re.sub(r"[-_]+", " ", slug).strip()
    slug = re.sub(r"^\d+\s+", "", slug)  # id numerico na frente
    if len(slug) < 8 or slug.lower() in ("vagas", "jobs", "carreiras"):
        return None
    return slug[:140].capitalize()


def parse_sitemap(xml: str, empresa: str,
                  source: str = "crawler:sitemap"
                  ) -> tuple[list[JobRecord], list[str], bool]:
    """Retorna (vagas, sub-sitemaps, completa). Titulo derivado do slug
    (sinal fraco: serve p/ descoberta; descricao/JSON-LD vem da pagina
    se coletada depois). completa=False se um cap cortou conteudo:
    mais de MAX_VAGAS_SITEMAP vagas ou mais de MAX_SITEMAPS sub-sitemaps
    no arquivo (o arquivo inteiro e varrido p/ saber se houve corte;
    exatamente no cap, sem nada alem, continua completa)."""
    try:
        raiz = ET.fromstring(xml)
    except ET.ParseError:
        return [], [], False  # XML invalido nao prova zero vagas
    vagas, subs, vistos = [], [], set()
    completa = True
    for no in raiz.iter():
        if _local(no.tag) != "loc" or not (no.text or "").strip():
            continue
        url = no.text.strip()
        if url.lower().endswith((".xml", ".xml.gz")) or "sitemap" in url.lower():
            if len(subs) < MAX_SITEMAPS:
                subs.append(url)
            else:
                completa = False  # sub-sitemap alem do cap ficou de fora
            continue
        if not _RE_VAGA_URL.search(urlparse(url).path) or url in vistos:
            continue
        titulo = _titulo_do_slug(url)
        if not titulo:
            continue
        vistos.add(url)
        if len(vagas) >= MAX_VAGAS_SITEMAP:
            completa = False  # vaga alem do cap ficou de fora
            continue
        vagas.append(JobRecord(source=source, company=empresa,
                               title=titulo, url=url))
    return vagas, subs, completa


def coletar_sitemap(client: PoliteClient, sitemap_url: str,
                    empresa: str) -> ResultadoColeta:
    fila, vagas, vistos = [sitemap_url], [], set()
    completa = True
    while fila and len(vistos) <= MAX_SITEMAPS:
        url = fila.pop(0)
        if url in vistos:
            continue
        vistos.add(url)
        status, _final, texto = client.get(url)
        if status != 200:
            if url == sitemap_url:
                raise RuntimeError(f"HTTP {status} em {url}")
            completa = False  # sub-sitemap nao lido: pedaco faltando
            continue
        lote, subs, lote_completa = parse_sitemap(texto, empresa)
        completa = completa and lote_completa
        vagas.extend(lote)
        fila.extend(s for s in subs if s not in vistos)
    if any(url not in vistos for url in fila):
        completa = False  # teto de sitemaps visitados, fila sobrando
    # dedupe por url preservando ordem
    vagas = list({v.url: v for v in vagas}.values())
    return ResultadoColeta(
        vagas, completa=completa,
        motivo=None if completa else
        f"coleta parcial: cap de sitemap atingido (max {MAX_SITEMAPS} "
        f"sub-sitemaps / {MAX_VAGAS_SITEMAP} vagas por sitemap) ou "
        f"sub-sitemap nao lido; fechamento por ausencia suspenso")


# ------------------------------------------------------- JSON-LD reforcado

_RE_JSONLD = re.compile(
    r'<script[^>]+type=["\']application/ld\+json["\'][^>]*>(.*?)</script>',
    re.I | re.S)


def _itens_jsonld(dados) -> list[dict]:
    if isinstance(dados, list):
        saida = []
        for d in dados:
            saida.extend(_itens_jsonld(d))
        return saida
    if not isinstance(dados, dict):
        return []
    saida = [dados]
    for chave in ("@graph", "itemListElement"):
        valor = dados.get(chave)
        if isinstance(valor, list):
            for v in valor:
                if isinstance(v, dict) and isinstance(v.get("item"), dict):
                    saida.extend(_itens_jsonld(v["item"]))
                else:
                    saida.extend(_itens_jsonld(v))
    return saida


def _eh_jobposting(item: dict) -> bool:
    tipo = item.get("@type")
    tipos = tipo if isinstance(tipo, list) else [tipo]
    return any(str(t).lower() == "jobposting" for t in tipos)


def extrair_jsonld_v2(html: str, url_base: str, empresa: str,
                      source: str = "crawler:json-ld") -> list[JobRecord]:
    """Como extractors.extrair_jsonld, + @type lista, ItemList, jobLocation
    lista, identifier string, baseSalary min/max, employmentType lista."""
    vagas, vistos = [], set()
    for bloco in _RE_JSONLD.findall(html):
        try:
            dados = json.loads(bloco)
        except json.JSONDecodeError:
            continue
        for item in _itens_jsonld(dados):
            if not _eh_jobposting(item):
                continue
            titulo = _texto(item.get("title"))
            if not titulo:
                continue
            url = urljoin(url_base, item.get("url") or url_base)
            if url in vistos:
                continue
            vistos.add(url)
            org = item.get("hiringOrganization") or {}
            locs = item.get("jobLocation") or []
            locs = locs if isinstance(locs, list) else [locs]
            local = None
            for loc in locs:
                end = (loc.get("address") or {}) if isinstance(loc, dict) else {}
                if isinstance(end, str):
                    local = end
                    break
                local = ", ".join(filter(None, [end.get("addressLocality"),
                                                end.get("addressRegion"),
                                                end.get("addressCountry")])) or None
                if local:
                    break
            ident = item.get("identifier")
            external = (str(ident.get("value")) if isinstance(ident, dict)
                        and ident.get("value") else
                        str(ident) if isinstance(ident, (str, int)) else None)
            salario = item.get("baseSalary") or {}
            valor = salario.get("value") or {} if isinstance(salario, dict) else {}
            sal_min = valor.get("minValue") if isinstance(valor, dict) else None
            sal_max = valor.get("maxValue") if isinstance(valor, dict) else None
            moeda = salario.get("currency") if isinstance(salario, dict) else None
            tipos = item.get("employmentType")
            contrato = ", ".join(tipos) if isinstance(tipos, list) else _texto(tipos)
            vt = _data(item.get("validThrough"))
            vagas.append(JobRecord(
                source=source,
                company=(_texto(org.get("name")) if isinstance(org, dict) else None) or empresa,
                title=titulo, url=url, external_id=external,
                description=_texto(item.get("description")),
                location=local,
                work_model="remoto" if item.get("jobLocationType") == "TELECOMMUTE" else None,
                contract_type=contrato,
                salary_min=int(sal_min) if isinstance(sal_min, (int, float)) else None,
                salary_max=int(sal_max) if isinstance(sal_max, (int, float)) else None,
                salary_currency=moeda if (sal_min or sal_max) else None,
                salary_text=(f"{moeda or ''} {sal_min or ''}-{sal_max or ''}".strip()
                             if (sal_min or sal_max) else None),
                published_at=_data(item.get("datePosted")),
                explicit_closed=bool(vt and vt < datetime.now(timezone.utc)),
            ))
    return vagas


ADAPTADORES_EXTRA = {"workable": coletar_workable, "sitemap": coletar_sitemap}
