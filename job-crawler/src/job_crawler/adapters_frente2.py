"""Frente 2 plataformas (17/12/2026) — modulo proprio, sem conflitar com
adapters_novas.py (WWR/Himalayas/Jobicy, outra frente) nem adapters_mais.py
(Trampos/Enlizt).

Verificacao publico/sem login:
- Working Nomads: API publica https://www.workingnomads.com/api/exposed_jobs/
  (JSON, sem chave; ~42 vagas, 25 Development na data). Coleta so Development.
- Kenoby: boards jobs.kenoby.com/{slug} com vagas /job/{slug}/{id}; parser
  pronto, mas o host desconectava sem responder nas tentativas de 17/12
  (fonte falha isolada no run, sem insistir/bypass).
- Wellfound: sem API publica, robots disallow + anti-bot. Nao investir.
- Convenia: nao e ATS de terceiros; a propria Convenia usa Gupy (coberta).
- Coodesh: /vagas sem links SSR/JSON-LD (JS, cadastro). Sem coleta publica.
- Impulso: sem listagem publica (links individuais impulso.link). Sem fonte.
- Arbeitnow: API publica, mas pagina de 300 com descricoes e grande
  (conferir contra CRAWLER_MAX_RESPONSE_BYTES, padrao 10 MB; acima dele
  a fonte falha explicita, sem truncar) e majoritariamente presencial
  EU. Adiar.

Educado: PoliteClient (robots, delay, para 403/429/captcha). Sem bypass.
"""
from __future__ import annotations

import html as _html
import json
import re
from datetime import datetime
from urllib.parse import urljoin, urlparse

from .http_client import PoliteClient
from .models import JobRecord

_RE_TAGS = re.compile(r"<[^>]+>")
_RE_ESPACOS = re.compile(r"\s+")


def _texto(html_bruto: str | None) -> str | None:
    if not html_bruto:
        return None
    limpo = _RE_ESPACOS.sub(" ", _html.unescape(_RE_TAGS.sub(" ", html_bruto))).strip()
    return limpo[:4000] or None


def _host(board_url: str, permitidos: tuple[str, ...], nome: str) -> None:
    host = urlparse(board_url).hostname or ""
    if not any(host == p or host.endswith("." + p) for p in permitidos):
        raise ValueError(f"board {nome} nao reconhecido: {board_url}")


def _data(valor) -> datetime | None:
    if not valor:
        return None
    try:
        return datetime.fromisoformat(str(valor).replace("Z", "+00:00"))
    except ValueError:
        return None


# --- Working Nomads -------------------------------------------------------
def parse_workingnomads(dados: list, empresa: str = "Working Nomads") -> list[JobRecord]:
    vagas: list[JobRecord] = []
    vistos: set[str] = set()
    for item in dados if isinstance(dados, list) else []:
        if item.get("category_name") != "Development":
            continue
        url = item.get("url") or ""
        ident = url.rstrip("/").rsplit("/", 1)[-1]
        if not url or not item.get("title") or ident in vistos:
            continue
        vistos.add(ident)
        vagas.append(JobRecord(
            source="crawler:workingnomads",
            company=item.get("company_name") or empresa,
            title=item["title"],
            url=url,
            external_id=ident,
            description=_texto(item.get("description")),
            location=item.get("location"),
            work_model="remoto",
            published_at=_data(item.get("pub_date")),
        ))
    return vagas


def coletar_workingnomads(client: PoliteClient, board_url: str,
                          empresa: str = "Working Nomads") -> list[JobRecord]:
    _host(board_url, ("workingnomads.com",), "Working Nomads")
    status, _final, texto = client.get(board_url)
    if status == 404:
        return []
    if status != 200:
        raise RuntimeError(f"HTTP {status} em {board_url}")
    return parse_workingnomads(json.loads(texto), empresa)


# --- Kenoby ---------------------------------------------------------------
_RE_KENOBY = re.compile(
    r'<a\b[^>]*href=["\']([^"\']*?/job/([^"\'/?#]+)/([0-9a-f]{16,})[^"\']*)["\'][^>]*>'
    r"(.*?)</a>", re.I | re.S)


def parse_kenoby(html: str, empresa: str, board_url: str) -> list[JobRecord]:
    vagas: list[JobRecord] = []
    vistos: set[str] = set()
    for href, slug, ident, interno in _RE_KENOBY.findall(html):
        if ident in vistos:
            continue
        texto = _texto(interno)
        titulo = texto or slug.replace("-", " ").strip().capitalize()
        if not titulo:
            continue
        vistos.add(ident)
        vagas.append(JobRecord(
            source="crawler:kenoby",
            company=empresa,
            title=titulo,
            url=urljoin(board_url, href),
            external_id=ident,
            work_model="remoto" if "remoto" in (titulo + " " + slug).lower() else None,
        ))
    return vagas


def coletar_kenoby(client: PoliteClient, board_url: str,
                   empresa: str = "Kenoby") -> list[JobRecord]:
    _host(board_url, ("kenoby.com",), "Kenoby")
    status, _final, texto = client.get(board_url)
    if status == 404:
        return []
    if status != 200:
        raise RuntimeError(f"HTTP {status} em {board_url}")
    return parse_kenoby(texto, empresa, board_url)


# --- WordPress Jobs (jobs.wordpress.net) ----------------------------------
def coletar_wordpress(client: PoliteClient, board_url: str,
                      empresa: str = "WordPress Jobs") -> list[JobRecord]:
    _host(board_url, ("jobs.wordpress.net",), "WordPress Jobs")
    status, _final, texto = client.get(board_url)
    if status == 404:
        return []
    if status != 200:
        raise RuntimeError(f"HTTP {status} em {board_url}")
    from .adapters_extra import extrair_feed
    return extrair_feed(texto, empresa, source="crawler:wordpress-jobs")


ADAPTADORES_FRENTE2 = {
    "workingnomads": coletar_workingnomads,
    "kenoby": coletar_kenoby,
    "wordpress-jobs": coletar_wordpress,
}
