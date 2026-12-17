"""Fontes novas 17/12/2026 (modulo proprio, sem conflitar Trampos/Enlizt).

Viaveis (API/RSS publico, sem login, custo micro):
- WeWorkRemotely: RSS publico por categoria (programming), uso permitido
  com link de volta. Titulo "Empresa: Cargo", region/country/pubDate.
- Himalayas: API JSON publica de busca (20/pagina, sem chave p/ uso leve),
  link de volta p/ himalayas.app. Coleta ate 3 paginas da query da semente.
- Jobicy: API JSON publica remote-jobs industry=dev.

Avaliadas e fora por ora: Coodesh (board JS, api.coodesh.com sem doc
publica), Kenoby (absorvida pela Gupy, tracker ja le), Catho/Vagas/
Empregos (portal generalista, login/captcha provavel, duplicacao),
Wellfound/YCombinator/Contra/Arc (login ou foco US, sem feed publico),
Revelo/BairesDev/Nearsure (talent network fechada), Rocketseat/DIO/
Alura/Impulso/Trybe/Cubos/Zup/Thoughtworks (empresa direta: entram via
discovery site-proprio/ATS ja existente, nao adaptador novo).
Educado: PoliteClient (robots, delay, para 403/429/captcha). Sem bypass.
"""
from __future__ import annotations

import html as _html
import json
import re
import xml.etree.ElementTree as ET
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from urllib.parse import parse_qs, urlencode, urlparse, urlunparse

from .http_client import PoliteClient
from .models import JobRecord, ResultadoColeta

_RE_TAGS = re.compile(r"<[^>]+>")
_RE_ESPACOS = re.compile(r"\s+")


def _texto(valor) -> str | None:
    if not valor:
        return None
    limpo = _RE_ESPACOS.sub(" ", _html.unescape(_RE_TAGS.sub(" ", str(valor)))).strip()
    return limpo or None


def _data(valor) -> datetime | None:
    if not valor:
        return None
    try:
        if isinstance(valor, (int, float)):
            return datetime.fromtimestamp(valor, tz=timezone.utc)
        texto = str(valor).strip()
        if texto.isdigit():
            return datetime.fromtimestamp(int(texto), tz=timezone.utc)
        try:
            return datetime.fromisoformat(texto.replace("Z", "+00:00"))
        except ValueError:
            return parsedate_to_datetime(texto)
    except (ValueError, OverflowError, OSError):
        return None


def _host(board_url: str, permitidos: tuple[str, ...], nome: str) -> None:
    host = urlparse(board_url).hostname or ""
    if host not in permitidos and not any(host.endswith("." + p) for p in permitidos):
        raise ValueError(f"board {nome} nao reconhecido: {board_url}")


def _get(client: PoliteClient, url: str) -> str | None:
    status, _final, texto = client.get(url)
    if status == 404:
        return None
    if status != 200:
        raise RuntimeError(f"HTTP {status} em {url}")
    return texto


# --- We Work Remotely (RSS) ---
def parse_wwr(xml: str, empresa: str = "We Work Remotely") -> list[JobRecord]:
    vagas, vistos = [], set()
    try:
        raiz = ET.fromstring(xml)
    except ET.ParseError:
        return []
    for item in raiz.iter("item"):
        def campo(tag):
            el = item.find(tag)
            return el.text.strip() if el is not None and el.text else None
        link = campo("link") or campo("guid")
        titulo_bruto = campo("title") or ""
        if not link or link in vistos or not titulo_bruto:
            continue
        vistos.add(link)
        companhia, sep, titulo = titulo_bruto.partition(":")
        if not sep:
            companhia, titulo = empresa, titulo_bruto
        slug = urlparse(link).path.rstrip("/").rsplit("/", 1)[-1]
        vagas.append(JobRecord(
            source="crawler:weworkremotely", company=companhia.strip() or empresa,
            title=titulo.strip(), url=link, external_id=slug or None,
            description=_texto(campo("description")),
            location=campo("region") or campo("country"),
            work_model="remoto", contract_type=campo("type"),
            published_at=_data(campo("pubDate"))))
    return vagas


def coletar_wwr(client, board_url, empresa="We Work Remotely"):
    _host(board_url, ("weworkremotely.com",), "WeWorkRemotely")
    texto = _get(client, board_url)
    return parse_wwr(texto, empresa) if texto else []


# --- Himalayas (API JSON busca) ---
def parse_himalayas(dados: dict, empresa: str = "Himalayas") -> list[JobRecord]:
    vagas, vistos = [], set()
    for job in dados.get("jobs", []) or []:
        link = job.get("guid") or job.get("applicationLink")
        titulo = job.get("title")
        if not link or not titulo or link in vistos:
            continue
        vistos.add(link)
        restricoes = job.get("locationRestrictions") or []
        senioridade = job.get("seniority") or []
        vagas.append(JobRecord(
            source="crawler:himalayas",
            company=job.get("companyName") or empresa, title=titulo, url=link,
            external_id=urlparse(link).path.rstrip("/"),
            description=_texto(job.get("description") or job.get("excerpt")),
            location=", ".join(restricoes) if restricoes else "Worldwide",
            work_model="remoto",
            contract_type=job.get("employmentType"),
            seniority=", ".join(senioridade) if isinstance(senioridade, list) else senioridade,
            salary_min=job.get("minSalary"), salary_max=job.get("maxSalary"),
            salary_currency=job.get("currency"),
            published_at=_data(job.get("pubDate"))))
    return vagas


MAX_PAGINAS_HIMALAYAS = 3   # teto micro: 3x20 vagas por rodada
TAMANHO_PAGINA_HIMALAYAS = 20


def coletar_himalayas(client, board_url, empresa="Himalayas"):
    _host(board_url, ("himalayas.app",), "Himalayas")
    vagas, vistos = [], set()
    for pagina in range(1, MAX_PAGINAS_HIMALAYAS + 1):
        partes = urlparse(board_url)
        query = parse_qs(partes.query)
        query["page"] = [str(pagina)]
        url = urlunparse(partes._replace(query=urlencode(query, doseq=True)))
        texto = _get(client, url)
        if not texto:
            return ResultadoColeta(vagas, completa=True)  # 404: sem mais paginas
        lote = parse_himalayas(json.loads(texto), empresa)
        novas = [v for v in lote if v.identity_key not in vistos]
        vistos.update(v.identity_key for v in novas)
        vagas.extend(novas)
        if len(lote) < TAMANHO_PAGINA_HIMALAYAS:
            return ResultadoColeta(vagas, completa=True)  # pagina nao cheia = fim
    # 3 paginas cheias (60 vagas) sem marcador de fim: pode haver a 61a.
    return ResultadoColeta(
        vagas, completa=False,
        motivo=f"coleta parcial: teto de {MAX_PAGINAS_HIMALAYAS} paginas "
               f"({MAX_PAGINAS_HIMALAYAS * TAMANHO_PAGINA_HIMALAYAS} vagas) "
               f"do Himalayas atingido sem marcador de fim; "
               f"fechamento por ausencia suspenso")


# --- Jobicy (API JSON) ---
def parse_jobicy(dados: dict, empresa: str = "Jobicy") -> list[JobRecord]:
    vagas, vistos = [], set()
    for job in dados.get("jobs", []) or []:
        link, titulo = job.get("url"), job.get("jobTitle")
        ident = str(job.get("id")) if job.get("id") is not None else link
        if not link or not titulo or ident in vistos:
            continue
        vistos.add(ident)
        tipos = job.get("jobType") or []
        vagas.append(JobRecord(
            source="crawler:jobicy",
            company=job.get("companyName") or empresa, title=titulo, url=link,
            external_id=ident,
            description=_texto(job.get("jobDescription") or job.get("jobExcerpt")),
            location=job.get("jobGeo"), work_model="remoto",
            contract_type=", ".join(tipos) if isinstance(tipos, list) else tipos,
            seniority=job.get("jobLevel"),
            salary_min=job.get("salaryMin"), salary_max=job.get("salaryMax"),
            salary_currency=job.get("salaryCurrency"),
            published_at=_data(job.get("pubDate"))))
    return vagas


def coletar_jobicy(client, board_url, empresa="Jobicy"):
    _host(board_url, ("jobicy.com",), "Jobicy")
    texto = _get(client, board_url)
    return parse_jobicy(json.loads(texto), empresa) if texto else []


ADAPTADORES_NOVAS = {
    "weworkremotely": coletar_wwr,
    "himalayas": coletar_himalayas,
    "jobicy": coletar_jobicy,
}
