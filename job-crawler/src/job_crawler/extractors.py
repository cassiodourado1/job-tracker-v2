"""Extratores genericos: JSON-LD JobPosting, HTML de listagem, RSS/XML."""
from __future__ import annotations

import json
import re
import xml.etree.ElementTree as ET
from datetime import datetime, timezone
from urllib.parse import urljoin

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


# Links que parecem vaga individual em pagina de carreiras propria.
RE_LINK_VAGA = re.compile(r"/(vaga|vagas|job|jobs|oportunidade|carreira)s?[/-]", re.I)


def extrair_html(html: str, url_base: str, empresa: str,
                 source: str = "crawler:site-proprio") -> list[JobRecord]:
    """Heuristica conservadora: ancora com href de vaga + texto de titulo."""
    arvore = HTMLParser(html)
    vagas, vistos = [], set()
    for a in arvore.css("a[href]"):
        href = a.attributes.get("href") or ""
        titulo = (a.text() or "").strip()
        if not RE_LINK_VAGA.search(href) or not (8 <= len(titulo) <= 140):
            continue
        url = urljoin(url_base, href)
        if url in vistos or url.rstrip("/") == url_base.rstrip("/"):
            continue
        vistos.add(url)
        vagas.append(JobRecord(source=source, company=empresa,
                               title=re.sub(r"\s+", " ", titulo), url=url))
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
