"""Contrato de saida v1 (staging -> job-tracker). Sem score/IA: so aquisicao."""
from __future__ import annotations

import hashlib
from dataclasses import dataclass
from datetime import datetime, timezone
from urllib.parse import parse_qsl, urlencode, urlparse, urlunparse

from pydantic import BaseModel, Field, field_validator

from . import CONTRACT_VERSION

# Parametros de rastreio removidos na normalizacao; identificadores preservados.
TRACKING_PARAMS = {"utm_source", "utm_medium", "utm_campaign", "utm_term",
                   "utm_content", "gclid", "fbclid", "ref", "source"}


def normalize_url(url: str) -> str:
    p = urlparse(url.strip())
    query = urlencode([(k, v) for k, v in parse_qsl(p.query)
                       if k.lower() not in TRACKING_PARAMS])
    path = p.path.rstrip("/") or "/"
    return urlunparse((p.scheme.lower(), p.netloc.lower(), path, "", query, ""))


class Company(BaseModel):
    name: str
    domain: str
    careers_url: str | None = None
    platform: str | None = None          # gupy, solides, site-proprio, ...
    covered_by_tracker: bool = False     # ATS ja lido pelo tracker: so cadastrar link
    status: str = "discovered"           # discovered|monitored|no-careers|blocked|failed


class JobRecord(BaseModel):
    """Vaga normalizada entregue ao tracker via staging (idempotente)."""
    contract_version: str = CONTRACT_VERSION
    source_id: int | None = None         # instancia da fonte (crawler.sources.id)
    source: str                          # ex.: crawler:solides, crawler:site-proprio
    company: str
    title: str
    url: str                             # URL oficial da vaga
    external_id: str | None = None
    description: str | None = None
    location: str | None = None
    work_model: str | None = None        # remoto|hibrido|presencial (se publicado)
    contract_type: str | None = None     # CLT|PJ (se publicado)
    salary_text: str | None = None       # como publicado, sem inventar
    salary_min: int | None = None
    salary_max: int | None = None
    salary_currency: str | None = None
    seniority: str | None = None
    published_at: datetime | None = None  # posted_at; NULL se desconhecido
    explicit_closed: bool = False        # fonte afirmou encerramento
    first_seen_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))
    last_seen_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))

    @field_validator("published_at", "first_seen_at", "last_seen_at")
    @classmethod
    def _utc(cls, v: datetime | None) -> datetime | None:
        # timestamptz UTC: naive e assumido UTC, nunca hora local inventada.
        if v is None:
            return None
        return (v.replace(tzinfo=timezone.utc) if v.tzinfo is None
                else v.astimezone(timezone.utc))

    @property
    def normalized_url(self) -> str:
        return normalize_url(self.url)

    @property
    def canonical_url(self) -> str:
        # Navegavel e com identificador preservado (inclusive ?id=).
        return self.normalized_url

    @property
    def original_url(self) -> str:
        return self.url

    @property
    def source_key(self) -> str:
        return self.source.removeprefix("crawler:")

    @property
    def identity_key(self) -> str:
        # Identidade estavel no escopo da fonte: id: externo ou url: canonica.
        if self.external_id:
            return f"id:{self.external_id}"
        return f"url:{self.canonical_url}"

    @property
    def content_hash(self) -> str:
        base = f"{self.company}|{self.title}|{self.description or ''}"
        return hashlib.sha256(base.encode()).hexdigest()

    @property
    def idempotency_key(self) -> str:
        # PK legada da staging. Com source_id, escopo e a instancia da fonte
        # (dois boards da mesma plataforma podem reusar external_id).
        # Empresa+titulo nunca e chave (requisicoes distintas existem).
        if self.source_id is not None:
            return f"src:{self.source_id}:{self.identity_key}"
        if self.external_id:
            return f"{self.source}:{self.external_id}"
        return f"url:{self.normalized_url}"


@dataclass(frozen=True)
class ResultadoColeta:
    """Resultado de uma coleta: vagas + se a varredura foi completa.

    completa=False quando um teto de paginacao/cap foi atingido sem
    marcador de fim (ou fallback de pagina unica): a ausencia de uma
    vaga nessa coleta NAO prova encerramento, entao o fechamento por
    ausencia fica suspenso (registrar_ausencias complete=False).
    Adaptadores de pagina unica podem continuar retornando list, que
    o cli normaliza como coleta completa.
    """
    vagas: list[JobRecord]
    completa: bool = True
    motivo: str | None = None   # por que parcial (vai p/ runs.error)
    # Paginacao progressiva: pagina a salvar como cursor da proxima
    # rodada (None = fonte nao paginada, cursor intocado).
    proxima_pagina: int | None = None
    # Revalidacao de vagas antigas feita pelo cli: (identity_key, situacao),
    # situacao in {"aberta", "ausente", "fechada"}; desconhecida nao entra.
    verificacoes: tuple = ()
    # Restricao temporaria da fonte a aplicar na mesma transacao da gravacao
    # (ex.: "cota_temporaria"). None = sem adiamento.
    adiamento: str | None = None
    # Datas lidas no detalhe das vagas (canonical_url, data ou None), para
    # o cache de datas, gravado na mesma transacao das vagas.
    datas_verificadas: tuple = ()

    def __iter__(self):
        return iter(self.vagas)

    def __len__(self) -> int:
        return len(self.vagas)

    def __bool__(self) -> bool:
        return bool(self.vagas)
