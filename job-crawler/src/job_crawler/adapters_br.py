"""Adaptadores BR (veredito GPT P0, 17/12/2026): QuickIn + Abler, e
Factorial/Breezy se sobrar. Todos via superficie publica do board, sem login.

Investigacao 17/12/2026 (HTTP educado, robots, sem bypass):
- QuickIn: board jobs.quickin.io/{slug}/jobs e Nuxt SSR; o payload
  __NUXT_DATA__ (formato devalue: array JSON com referencias por indice)
  ja traz as vagas publicadas (title, career_url, workplace_type, city...).
  API api.quickin.io/public/{account_id}/jobs exige account_id opaco;
  o SSR dispensa. Paginacao: ?page=N (para quando nao traz vaga nova).
- Abler: board ats.abler.com.br/jobs/{slug} ou {slug}.abler.com.br chama
  anonimamente GET hulk-smash.abler.com.br/api/company/v1/careers_pages/
  {slug}/vacancies?page=N (JSON:API, meta count/items/page/next/last,
  15/pagina). full_url e a URL publica da vaga. salary_value NAO e
  exibido ao candidato quando salary='A combinar' -> nao vaza.
- Factorial: {slug}.factorialhr.com.br/sitemap.xml lista /job_posting/
  {slug}-{id} com lastmod. Titulo derivado do slug (sinal de descoberta).
- Breezy: {slug}.breezy.hr e SSR com <a href="/p/{id}-{slug}"><h2>titulo.

403/429/captcha sobem como BlockedError do PoliteClient (fonte suspensa).
"""
from __future__ import annotations

import html as html_lib
import json
import re
import xml.etree.ElementTree as ET
from datetime import datetime, timezone
from urllib.parse import urljoin, urlparse

from .http_client import BlockedError, FalhaTemporaria, PoliteClient
from .models import JobRecord, ResultadoColeta

MAX_PAGINAS = 20
_RE_TAGS = re.compile(r"<[^>]+>")
_RE_ESPACOS = re.compile(r"\s+")


def _texto(valor) -> str | None:
    if not isinstance(valor, str) or not valor.strip():
        return None
    texto = html_lib.unescape(valor)
    texto = _RE_ESPACOS.sub(" ", _RE_TAGS.sub(" ", texto)).strip()
    return texto or None


def _data(valor) -> datetime | None:
    if not isinstance(valor, str) or not valor.strip():
        return None
    bruto = valor.strip().replace("Z", "+00:00")
    try:
        dt = datetime.fromisoformat(bruto)
    except ValueError:
        try:
            dt = datetime.strptime(bruto[:10], "%Y-%m-%d")
        except ValueError:
            return None
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


# ------------------------------------------------------------------ QuickIn

def slug_quickin(board_url: str) -> str | None:
    p = urlparse(board_url)
    if (p.hostname or "") != "jobs.quickin.io":
        return None
    partes = [x for x in p.path.split("/") if x]
    return partes[0] if partes else None


def _resolver_devalue(arr: list, idx: int, vistos: frozenset = frozenset()):
    """Formato devalue do Nuxt: inteiros sao referencias p/ o array."""
    if idx in vistos or not (0 <= idx < len(arr)):
        return None
    vistos = vistos | {idx}
    valor = arr[idx]
    if isinstance(valor, dict):
        return {k: (_resolver_devalue(arr, v, vistos)
                    if isinstance(v, int) and not isinstance(v, bool) else v)
                for k, v in valor.items()}
    if isinstance(valor, list):
        return [(_resolver_devalue(arr, v, vistos)
                 if isinstance(v, int) and not isinstance(v, bool) else v)
                for v in valor]
    return valor


_MODELO_QUICKIN = {"remote": "remoto", "hybrid": "hibrido",
                   "onsite": "presencial", "on-site": "presencial"}


def parse_quickin(html: str, slug: str, empresa: str) -> list[JobRecord]:
    m = re.search(r'id="__NUXT_DATA__"[^>]*>(.*?)</script>', html, re.S)
    if not m:
        return []
    try:
        arr = json.loads(m.group(1))
    except json.JSONDecodeError:
        return []
    if not isinstance(arr, list):
        return []
    vagas, vistos = [], set()
    for i, item in enumerate(arr):
        if not (isinstance(item, dict) and "title" in item
                and "career_url" in item):
            continue
        j = _resolver_devalue(arr, i)
        if not isinstance(j, dict):
            continue
        titulo = _texto(j.get("title"))
        jid = j.get("_id")
        if not titulo or not jid or str(jid) in vistos:
            continue
        if j.get("publicate") not in (None, "published"):
            continue
        vistos.add(str(jid))
        contrato = j.get("contract_id")
        cliente = j.get("company_id")
        descricao = " ".join(filter(None, [_texto(j.get("description")),
                                           _texto(j.get("requirements"))])) or None
        vagas.append(JobRecord(
            source="crawler:quickin",
            company=empresa,
            title=titulo,
            url=j.get("career_url") or
                f"https://jobs.quickin.io/{slug}/jobs/{jid}",
            external_id=str(jid),
            description=(f"Cliente: {cliente.get('name')}. {descricao or ''}".strip()
                         if isinstance(cliente, dict) and cliente.get("name")
                         else descricao),
            location=", ".join(filter(None, [j.get("city"), j.get("region")])) or None,
            work_model=_MODELO_QUICKIN.get(str(j.get("workplace_type") or "").lower()),
            contract_type=(contrato.get("name")
                           if isinstance(contrato, dict) else None),
            published_at=_data(j.get("created_at")),
        ))
    return vagas


def _quickin_job(j: dict, slug: str, empresa: str) -> JobRecord | None:
    titulo, jid = _texto(j.get("title")), j.get("_id")
    if not titulo or not jid or j.get("publicate") not in (None, "published"):
        return None
    contrato, cliente = j.get("contract_id"), j.get("company_id")
    descricao = " ".join(filter(None, [_texto(j.get("description")),
                                       _texto(j.get("requirements"))])) or None
    if isinstance(cliente, dict) and cliente.get("name"):
        descricao = f"Cliente: {cliente['name']}. {descricao or ''}".strip()
    return JobRecord(
        source="crawler:quickin", company=empresa, title=titulo,
        url=j.get("career_url") or f"https://jobs.quickin.io/{slug}/jobs/{jid}",
        external_id=str(jid), description=descricao,
        location=", ".join(filter(None, [j.get("city"), j.get("region")])) or None,
        work_model=_MODELO_QUICKIN.get(str(j.get("workplace_type") or "").lower()),
        contract_type=contrato.get("name") if isinstance(contrato, dict) else None,
        published_at=_data(j.get("created_at")))


def parse_quickin_api(payload: dict, slug: str, empresa: str) -> list[JobRecord]:
    return [v for v in (_quickin_job(j, slug, empresa)
                        for j in payload.get("docs") or []
                        if isinstance(j, dict)) if v]


def _quickin_account_id(html: str) -> str | None:
    m = re.search(r'id="__NUXT_DATA__"[^>]*>(.*?)</script>', html, re.S)
    if not m:
        return None
    try:
        arr = json.loads(m.group(1))
    except json.JSONDecodeError:
        return None
    if isinstance(arr, list):
        for i, item in enumerate(arr):
            if isinstance(item, dict) and "account_id" in item:
                site = _resolver_devalue(arr, i)
                if isinstance(site, dict) and site.get("account_id"):
                    return str(site["account_id"])
    return None


def coletar_quickin(client: PoliteClient, board_url: str,
                    empresa: str) -> ResultadoColeta:
    """Board SSR traz account_id; vagas vem da API publica paginada
    api.quickin.io/public/{account_id}/jobs?page=N (12/pagina)."""
    slug = slug_quickin(board_url)
    if not slug:
        raise ValueError(f"board QuickIn nao reconhecido: {board_url}")
    status, _final, texto = client.get(f"https://jobs.quickin.io/{slug}/jobs")
    if status == 404:
        return ResultadoColeta([], completa=True)  # board morto: sem vagas
    if status != 200:
        raise RuntimeError(f"HTTP {status} em jobs.quickin.io/{slug}/jobs")
    account_id = _quickin_account_id(texto)
    if not account_id:
        # Fallback SSR so enxerga a pagina 1: parcial, nao fecha por ausencia.
        return ResultadoColeta(
            parse_quickin(texto, slug, empresa), completa=False,
            motivo="coleta parcial: QuickIn sem account_id, fallback SSR "
                   "da pagina 1; fechamento por ausencia suspenso")
    vagas, vistos = [], set()
    for pagina in range(1, MAX_PAGINAS + 1):
        url = f"https://api.quickin.io/public/{account_id}/jobs?page={pagina}"
        status, _final, texto = client.get(url)
        if status != 200:
            raise RuntimeError(f"HTTP {status} em {url}")
        payload = json.loads(texto)
        lote = [v for v in parse_quickin_api(payload, slug, empresa)
                if v.external_id not in vistos]
        if not lote:
            return ResultadoColeta(vagas, completa=True)
        vistos.update(v.external_id for v in lote)
        vagas.extend(lote)
        if pagina >= (payload.get("pages") or pagina):
            return ResultadoColeta(vagas, completa=True)
    return ResultadoColeta(
        vagas, completa=False,
        motivo=f"coleta parcial: teto de {MAX_PAGINAS} paginas da QuickIn "
               f"atingido sem marcador de fim; fechamento por ausencia suspenso")


# -------------------------------------------------------------------- Abler

ABLER_API = "https://hulk-smash.abler.com.br/api/company/v1"


def slug_abler(board_url: str) -> str | None:
    p = urlparse(board_url)
    host = p.hostname or ""
    if host == "ats.abler.com.br":
        partes = [x for x in p.path.split("/") if x]
        return partes[1] if len(partes) >= 2 and partes[0] == "jobs" else None
    m = re.match(r"^([a-z0-9-]+)\.abler\.com\.br$", host)
    if m and m.group(1) not in ("ats", "candidatos", "www", "blog", "help"):
        return m.group(1)
    return None


def parse_abler(payload: dict, slug: str, empresa: str) -> list[JobRecord]:
    vagas: list[JobRecord] = []
    for item in payload.get("data") or []:
        if not isinstance(item, dict):
            continue
        a = item.get("attributes") or {}
        titulo = _texto(a.get("title"))
        vid = item.get("id")
        if not titulo or vid is None:
            continue
        salario_txt = _texto(a.get("salary"))
        if salario_txt and salario_txt.lower() == "a combinar":
            salario_txt = None  # salary_value interno nao vaza
        sal_min = a.get("initial_salary_range")
        sal_max = a.get("final_salary_range")
        sal_min = int(sal_min) if isinstance(sal_min, (int, float)) and sal_min > 0 else None
        sal_max = int(sal_max) if isinstance(sal_max, (int, float)) and sal_max > 0 else None
        if not salario_txt and (sal_min or sal_max):
            salario_txt = " a ".join(f"R$ {x}" for x in (sal_min, sal_max) if x)
        modelo = None
        jornada = (_texto(a.get("working_journey")) or "").lower()
        if a.get("available_for_homeoffice") and "remoto" in jornada:
            modelo = "remoto"
        elif "hibrid" in jornada or "híbrid" in jornada:
            modelo = "hibrido"
        elif "presencial" in jornada:
            modelo = "presencial"
        descricao = " ".join(filter(None, [
            _texto(a.get("role_description") or a.get("description")),
            _texto(a.get("mandatory_requirements"))])) or None
        vagas.append(JobRecord(
            source="crawler:abler",
            company=_texto(a.get("company_name")) or empresa,
            title=titulo,
            url=a.get("full_url") or
                f"https://ats.abler.com.br/jobs/{slug}?slug={a.get('slug')}",
            external_id=str(vid),
            description=descricao,
            location=", ".join(filter(None, [a.get("city"), a.get("state")])) or None,
            work_model=modelo,
            contract_type=_texto(a.get("contracting_regime")),
            salary_text=salario_txt,
            salary_min=sal_min,
            salary_max=sal_max,
            salary_currency="BRL" if salario_txt else None,
            seniority=_texto(a.get("seniority_level_formatted")),
            published_at=_data(a.get("published_at") or a.get("created_at")),
        ))
    return vagas


def coletar_abler(client: PoliteClient, board_url: str,
                  empresa: str) -> ResultadoColeta:
    slug = slug_abler(board_url)
    if not slug:
        raise ValueError(f"board Abler nao reconhecido: {board_url}")
    vagas: list[JobRecord] = []
    for pagina in range(1, MAX_PAGINAS + 1):
        url = f"{ABLER_API}/careers_pages/{slug}/vacancies?page={pagina}"
        status, _final, texto = client.get(url)
        if status == 404:
            if pagina == 1:
                # Board inexistente/desativado: sem vagas, coleta completa.
                return ResultadoColeta([], completa=True)
            # 404 no meio da paginacao, sem marcador de fim: parcial.
            return ResultadoColeta(
                vagas, completa=False,
                motivo="coleta parcial: Abler respondeu 404 no meio da "
                       "paginacao; fechamento por ausencia suspenso")
        if status != 200:
            raise RuntimeError(f"HTTP {status} em {url}")
        payload = json.loads(texto)
        vagas.extend(parse_abler(payload, slug, empresa))
        meta = payload.get("meta") or {}
        if not meta.get("next") or pagina >= (meta.get("last") or pagina):
            return ResultadoColeta(vagas, completa=True)
    return ResultadoColeta(
        vagas, completa=False,
        motivo=f"coleta parcial: teto de {MAX_PAGINAS} paginas da Abler "
               f"atingido sem marcador de fim; fechamento por ausencia suspenso")


# ---------------------------------------------------------------- Factorial

def slug_factorial(board_url: str) -> str | None:
    host = urlparse(board_url).hostname or ""
    m = re.match(r"^([a-z0-9-]+)\.factorialhr\.com\.br$", host)
    return m.group(1) if m else None


def parse_factorial_sitemap(xml: str, slug: str,
                            empresa: str) -> list[JobRecord]:
    """Sitemap lista /job_posting/{titulo}-{id} + lastmod. Sem descricao:
    titulo do slug basta p/ staging/dedupe (tracker filtra/score)."""
    try:
        raiz = ET.fromstring(xml)
    except ET.ParseError:
        return []
    vagas, vistos = [], set()
    for no in raiz.iter():
        if no.tag.rsplit("}", 1)[-1].lower() != "url":
            continue
        loc = lastmod = None
        for filho in no:
            nome = filho.tag.rsplit("}", 1)[-1].lower()
            if nome == "loc":
                loc = (filho.text or "").strip()
            elif nome == "lastmod":
                lastmod = (filho.text or "").strip()
        if not loc:
            continue
        m = re.search(r"/job_posting/(.+)-(\d+)$", urlparse(loc).path)
        if not m or m.group(2) in vistos:
            continue
        vistos.add(m.group(2))
        titulo = re.sub(r"[-_]+", " ", m.group(1)).strip().capitalize()
        if len(titulo) < 4:
            continue
        vagas.append(JobRecord(
            source="crawler:factorial", company=empresa, title=titulo,
            url=loc, external_id=m.group(2), published_at=_data(lastmod)))
    return vagas


def coletar_factorial(client: PoliteClient, board_url: str,
                      empresa: str) -> list[JobRecord]:
    slug = slug_factorial(board_url)
    if not slug:
        raise ValueError(f"board Factorial nao reconhecido: {board_url}")
    url = f"https://{slug}.factorialhr.com.br/sitemap.xml"
    status, _final, texto = client.get(url)
    if status == 404:
        return []
    if status != 200:
        raise RuntimeError(f"HTTP {status} em {url}")
    return parse_factorial_sitemap(texto, slug, empresa)


# ------------------------------------------------------------------- Breezy

def slug_breezy(board_url: str) -> str | None:
    host = urlparse(board_url).hostname or ""
    m = re.match(r"^([a-z0-9-]+)\.breezy\.hr$", host)
    return m.group(1) if m else None


_RE_BREEZY = re.compile(
    r'href="(/p/([a-z0-9]+)-[^"]+)"[^>]*>\s*<h2>(.*?)</h2>'
    r'(?:.*?<li class="location">.*?<span>(.*?)</span>)?'
    r'(?:.*?<li class="type">.*?<span[^>]*>(.*?)</span>)?',
    re.I | re.S)


def parse_breezy(html: str, slug: str, empresa: str) -> list[JobRecord]:
    vagas, vistos = [], set()
    for caminho, pid, titulo, local, tipo in _RE_BREEZY.findall(html):
        if pid in vistos:
            continue
        titulo = _texto(titulo)
        if not titulo:
            continue
        vistos.add(pid)
        local = _texto(local)
        vagas.append(JobRecord(
            source="crawler:breezy", company=empresa, title=titulo,
            url=urljoin(f"https://{slug}.breezy.hr", caminho),
            external_id=pid, location=local,
            work_model="remoto" if local and "remote" in local.lower() else None,
            contract_type=_texto(tipo)))
    return vagas


def coletar_breezy(client: PoliteClient, board_url: str,
                   empresa: str) -> list[JobRecord]:
    slug = slug_breezy(board_url)
    if not slug:
        raise ValueError(f"board Breezy nao reconhecido: {board_url}")
    url = f"https://{slug}.breezy.hr/"
    status, _final, texto = client.get(url)
    if status == 404:
        return []
    if status != 200:
        raise RuntimeError(f"HTTP {status} em {url}")
    vagas = parse_breezy(texto, slug, empresa)
    if vagas:
        _datas_breezy(client, slug, vagas)
    return vagas


def _datas_breezy(client: PoliteClient, slug: str,
                  vagas: list[JobRecord]) -> None:
    """Data de publicacao pelo JSON publico do board (/json), UMA requisicao
    por rodada para todas as vagas: a pagina da vaga no Breezy nao declara
    data (sem JSON-LD), entao buscar detalhe vaga a vaga so gastaria
    requisicao. Bloqueio propaga; qualquer outra falha deixa sem data."""
    try:
        status, _final, texto = client.get(f"https://{slug}.breezy.hr/json")
    except (BlockedError, FalhaTemporaria):
        raise
    except Exception:
        return
    if status != 200:
        return
    try:
        itens = json.loads(texto)
    except ValueError:
        return
    if not isinstance(itens, list):
        return
    datas = {}
    for item in itens:
        if isinstance(item, dict) and isinstance(item.get("id"), str):
            datas[item["id"]] = _data_iso(item.get("published_date"))
    for vaga in vagas:
        if vaga.published_at is None and datas.get(vaga.external_id):
            vaga.published_at = datas[vaga.external_id]


def _data_iso(valor) -> datetime | None:
    if not isinstance(valor, str) or not valor.strip():
        return None
    try:
        data = datetime.fromisoformat(valor.strip().replace("Z", "+00:00"))
    except ValueError:
        return None
    return data if data.tzinfo else data.replace(tzinfo=timezone.utc)


ADAPTADORES_BR = {"quickin": coletar_quickin, "abler": coletar_abler,
                  "factorial": coletar_factorial, "breezy": coletar_breezy}
