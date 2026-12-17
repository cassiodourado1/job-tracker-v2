"""Adaptadores de plataforma: Solides e Recruitee (APIs publicas do board).

Investigacao 17/12/2026 nos boards descobertos (HTTP educado, sem login):
- Solides: o board {slug}.vagas.solides.com.br e Next.js e busca as vagas
  anonimamente em GET https://apigw.solides.com.br/jobs/v3/companies/
  {slug}/vacancies?take=N&page=P (mesma chamada do JS publico; Authorization
  so e enviado se houver candidato logado). Pagina da vaga: /vaga/{id}
  (verificado 200). Resposta: {totalPages, currentPage, count, data[]}.
- Recruitee: GET https://{slug}.recruitee.com/api/offers/ e a API publica
  de carreiras. Board inexistente/desativado responde 404
  {"error":"Not Found"} (justdigitalbr em 17/12/2026) -> fonte sem vagas,
  sem retry agressivo. Board ativo sem vaga: {"offers": []}.

403/429/captcha continuam subindo como BlockedError do PoliteClient.
"""
from __future__ import annotations

import json
import re
from datetime import datetime, timezone
from urllib.parse import urlparse

from .http_client import PoliteClient
from .models import JobRecord, ResultadoColeta

SOLIDES_API = "https://apigw.solides.com.br/jobs/v3"
MAX_PAGINAS = 20          # teto de seguranca por coleta
TAKE = 20                  # teto da API (take=30 -> HTTP 400, verificado)

_RE_TAGS = re.compile(r"<[^>]+>")
_RE_ESPACOS = re.compile(r"\s+")


def _texto_html(valor) -> str | None:
    if not isinstance(valor, str) or not valor.strip():
        return None
    texto = _RE_ESPACOS.sub(" ", _RE_TAGS.sub(" ", valor)).strip()
    texto = re.sub(r"<[^>]*$", "", texto).strip()  # tag cortada no fim
    return texto or None


def _data(valor) -> datetime | None:
    if not isinstance(valor, str) or not valor.strip():
        return None
    bruto = valor.strip().replace(" UTC", "+00:00").replace("Z", "+00:00")
    try:
        dt = datetime.fromisoformat(bruto)
    except ValueError:
        return None
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


def slug_solides(board_url: str) -> str | None:
    host = urlparse(board_url).hostname or ""
    m = re.match(r"^([a-z0-9-]+)\.vagas\.solides\.com\.br$", host)
    return m.group(1) if m else None


def slug_recruitee(board_url: str) -> str | None:
    host = urlparse(board_url).hostname or ""
    m = re.match(r"^([a-z0-9-]+)\.recruitee\.com$", host)
    return m.group(1) if m else None


# ---------------------------------------------------------------- Solides

_MODELO_SOLIDES = {"remoto": "remoto", "hibrido": "hibrido",
                   "híbrido": "hibrido", "presencial": "presencial"}


def parse_solides(payload: dict, slug: str, empresa: str) -> list[JobRecord]:
    vagas: list[JobRecord] = []
    for v in payload.get("data") or []:
        if not isinstance(v, dict) or v.get("isHiddenJob") or v.get("isDisabled"):
            continue
        titulo = (v.get("title") or "").strip()
        vid = v.get("id")
        if not titulo or vid is None:
            continue
        cidade = (v.get("city") or {}).get("name")
        uf = (v.get("state") or {}).get("code")
        local = ", ".join(filter(None, [cidade, uf])) or None
        modelo = _MODELO_SOLIDES.get(str(v.get("jobType") or "").lower())
        if modelo is None and v.get("homeOffice"):
            modelo = "remoto"
        contratos = [c.get("name") for c in v.get("recruitmentContractType") or []
                     if isinstance(c, dict) and c.get("name")]
        senioridades = [s.get("name") for s in v.get("seniority") or []
                        if isinstance(s, dict) and s.get("name")]
        salario = v.get("salary") or {}
        sal_min = sal_max = None
        sal_texto = None
        if salario.get("showRangeToApplicant"):
            ini, fim = salario.get("initialRange"), salario.get("finalRange")
            sal_min = int(ini) if isinstance(ini, (int, float)) and ini > 0 else None
            sal_max = int(fim) if isinstance(fim, (int, float)) and fim > 0 else None
            if sal_min and sal_max:
                sal_texto = f"R$ {sal_min} a R$ {sal_max}"
            elif sal_max:
                sal_texto = f"ate R$ {sal_max}"
        vagas.append(JobRecord(
            source="crawler:solides",
            company=(v.get("companyName") or empresa).strip(),
            title=titulo,
            url=f"https://{slug}.vagas.solides.com.br/vaga/{vid}",
            external_id=str(vid),
            description=_texto_html(v.get("description")),
            location=local,
            work_model=modelo,
            contract_type=", ".join(contratos) or None,
            salary_text=sal_texto,
            salary_min=sal_min,
            salary_max=sal_max,
            salary_currency="BRL" if sal_texto else None,
            seniority=", ".join(senioridades) or None,
            published_at=_data(v.get("createdAt")),
        ))
    return vagas


def coletar_solides(client: PoliteClient, board_url: str,
                    empresa: str) -> ResultadoColeta:
    slug = slug_solides(board_url)
    if not slug:
        raise ValueError(f"board Solides nao reconhecido: {board_url}")
    vagas: list[JobRecord] = []
    for pagina in range(1, MAX_PAGINAS + 1):
        url = f"{SOLIDES_API}/companies/{slug}/vacancies?take={TAKE}&page={pagina}"
        status, _final, texto = client.get(url)
        if status != 200:
            raise RuntimeError(f"HTTP {status} em {url}")
        payload = json.loads(texto)
        vagas.extend(parse_solides(payload, slug, empresa))
        total_paginas = payload.get("totalPages") or 0
        if pagina >= total_paginas or not payload.get("data"):
            return ResultadoColeta(vagas, completa=True)
    # Teto atingido com totalPages alem dele: parcial, nao fecha por ausencia.
    return ResultadoColeta(
        vagas, completa=False,
        motivo=f"coleta parcial: teto de {MAX_PAGINAS} paginas da Solides "
               f"atingido sem marcador de fim; fechamento por ausencia suspenso")


# -------------------------------------------------------------- Recruitee

def parse_recruitee(payload: dict, slug: str, empresa: str) -> list[JobRecord]:
    vagas: list[JobRecord] = []
    for o in payload.get("offers") or []:
        if not isinstance(o, dict) or o.get("status") not in (None, "published"):
            continue
        titulo = (o.get("title") or "").strip()
        oid = o.get("id")
        if not titulo or oid is None:
            continue
        modelo = ("remoto" if o.get("remote") else
                  "hibrido" if o.get("hybrid") else
                  "presencial" if o.get("on_site") else None)
        salario = o.get("salary") or {}
        sal_min = salario.get("min") if isinstance(salario.get("min"), (int, float)) else None
        sal_max = salario.get("max") if isinstance(salario.get("max"), (int, float)) else None
        moeda = salario.get("currency") or None
        sal_texto = None
        if sal_min or sal_max:
            sal_texto = " a ".join(str(int(x)) for x in (sal_min, sal_max) if x)
            if moeda:
                sal_texto = f"{moeda} {sal_texto}"
        descricao = " ".join(filter(None, [_texto_html(o.get("description")),
                                           _texto_html(o.get("requirements"))])) or None
        vagas.append(JobRecord(
            source="crawler:recruitee",
            company=(o.get("company_name") or empresa).strip(),
            title=titulo,
            url=o.get("careers_url") or f"https://{slug}.recruitee.com/o/{o.get('slug')}",
            external_id=str(oid),
            description=descricao,
            location=o.get("location") or ", ".join(
                filter(None, [o.get("city"), o.get("state_name")])) or None,
            work_model=modelo,
            contract_type=o.get("employment_type_code") or None,
            salary_text=sal_texto,
            salary_min=int(sal_min) if sal_min else None,
            salary_max=int(sal_max) if sal_max else None,
            salary_currency=moeda if sal_texto else None,
            seniority=o.get("experience_code") or None,
            published_at=_data(o.get("published_at") or o.get("created_at")),
        ))
    return vagas


def coletar_recruitee(client: PoliteClient, board_url: str,
                      empresa: str) -> list[JobRecord]:
    slug = slug_recruitee(board_url)
    if not slug:
        raise ValueError(f"board Recruitee nao reconhecido: {board_url}")
    url = f"https://{slug}.recruitee.com/api/offers/"
    status, _final, texto = client.get(url)
    if status == 404:
        return []  # board desativado/inexistente: sem vagas, sem insistir
    if status != 200:
        raise RuntimeError(f"HTTP {status} em {url}")
    return parse_recruitee(json.loads(texto), slug, empresa)


ADAPTADORES = {"solides": coletar_solides, "recruitee": coletar_recruitee}
