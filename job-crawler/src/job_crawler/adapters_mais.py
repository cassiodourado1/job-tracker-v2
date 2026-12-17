"""Adaptadores mais (frente fontes alternativas) — modulo proprio p/ nao
conflitar com QuickIn/Abler (adapters_br.py) nem cli.py.

Avaliacao 17/12/2026 (Trampos, Selecty, Pandape, Enlizt/Plooral, JobConvo):
- Trampos: MELHOR custo/beneficio. Landing SSR
  vagasdesenvolvedores.trampos.co lista vagas TI com links
  trampos.co/oportunidades/{id}; 1 requisicao, sem login, sem JS.
  Publico agencia/startup, dev remoto aparece (PYXYS Full-stack HO,
  BBDA Front-end). Volume baixo (6 vagas TI na data) mas inedito.
- Enlizt (Plooral): boards {slug}.enlizt.me SSR com /vagas/{slug} e codigo
  numerico; facil, mas publico operacional/RH, pouco dev. Segundo lugar.
- Pandape: boards {slug}.pandape.infojobs.com.br SSR; multipublica em
  InfoJobs/Catho (tracker ja le InfoJobs) -> duplicacao alta. Adiar.
- JobConvo: app.jobconvo.com/pt-br/careers/{slug}/{uuid} SSR; industria/
  saude, dev raro, uuid por board dificulta discovery. Adiar.
- Selecty: portal selecty.jobs, padrao de board/API publico nao confirmado;
  vagas operacionais. Nao investir sem prova de board dev.

Diretorios p/ discovery (sementes, nao coleta): Brasscom (>100 associadas,
grandes TIC, maioria ja coberta), Assespro (3.500 empresas via 15 entidades
regionais; listas por estado, ex. AL/RJ/RS), ABRADi (~400 agencias digitais,
listas regionais em PDF), Clutch (cobertura BR rasa, dolar; Softdex e o
diretorio nacional de software houses). Uso: extrair nome+dominio, discovery
existente acha carreiras/ATS e marca coberta sem coletar.

Educado: PoliteClient (robots, delay, para 403/429/captcha). Sem bypass.
"""
from __future__ import annotations

import html as _html
import re
from urllib.parse import urljoin, urlparse

from .http_client import PoliteClient
from .models import JobRecord

_RE_ANCORA = re.compile(
    r'<a\b[^>]*href=["\']([^"\']*?/oportunidades/(\d+)[^"\']*)["\'][^>]*>'
    r"(.*?)</a>", re.I | re.S)
_RE_TAGS = re.compile(r"<[^>]+>")
_RE_ESPACOS = re.compile(r"\s+")
_TIPOS = {"emprego", "freela", "estágio", "estagio", "banco de talentos",
          "temporário", "temporario", "pj", "clt"}


def _partes(html_interno: str) -> list[str]:
    # Cada bloco (titulo, empresa, tipo, local) vem em elemento proprio.
    texto = re.sub(r"</[^>]+>", "\n", html_interno)
    texto = _html.unescape(_RE_TAGS.sub(" ", texto))
    return [p for p in (_RE_ESPACOS.sub(" ", linha).strip()
                        for linha in texto.splitlines()) if p]


def parse_trampos(html: str, empresa: str = "Trampos") -> list[JobRecord]:
    """Landing SSR do Trampos: ancora p/ /oportunidades/{id} com
    titulo/empresa/tipo/local no texto. Dedupe por id, ordem preservada."""
    vagas: list[JobRecord] = []
    vistos: set[str] = set()
    for href, ident, interno in _RE_ANCORA.findall(html):
        if ident in vistos:
            continue
        partes = _partes(interno)
        if not partes:
            continue
        vistos.add(ident)
        titulo = partes[0]
        resto = partes[1:]
        companhia = empresa
        local = None
        contrato = None
        for parte in resto:
            if parte.lower() in _TIPOS:
                contrato = parte
            elif companhia == empresa and local is None:
                companhia = parte
            else:
                local = parte
        texto_todo = " ".join(partes).lower()
        vagas.append(JobRecord(
            source="crawler:trampos",
            company=companhia,
            title=titulo,
            url=urljoin("https://trampos.co/", href),
            external_id=ident,
            location=local,
            work_model="remoto" if "home office" in texto_todo else None,
            contract_type=contrato,
        ))
    return vagas


def coletar_trampos(client: PoliteClient, board_url: str,
                    empresa: str = "Trampos") -> list[JobRecord]:
    host = urlparse(board_url).hostname or ""
    if not (host == "trampos.co" or host.endswith(".trampos.co")):
        raise ValueError(f"board Trampos nao reconhecido: {board_url}")
    status, _final, texto = client.get(board_url)
    if status == 404:
        return []  # landing inexistente: sem vagas, sem insistir
    if status != 200:
        raise RuntimeError(f"HTTP {status} em {board_url}")
    return parse_trampos(texto, empresa)


ADAPTADORES_MAIS = {"trampos": coletar_trampos}

_RE_ENLIZT = re.compile(r'<a\b[^>]*href=["\']([^"\']*?/vagas/([^"\'/?#]+)[^"\']*)["\'][^>]*>(.*?)</a>', re.I|re.S)
def parse_enlizt(html: str, empresa: str, board_url: str) -> list[JobRecord]:
    vagas=[]; vistos=set()
    for href, slug, interno in _RE_ENLIZT.findall(html):
        if slug in vistos: continue
        partes=_partes(interno)
        if not partes: continue
        vistos.add(slug); titulo=partes[0]
        texto=" ".join(partes).lower()
        vagas.append(JobRecord(source="crawler:enlizt", company=empresa, title=titulo,
            url=urljoin(board_url, href), external_id=slug,
            location=partes[1] if len(partes)>1 else None,
            work_model="remoto" if "remoto" in texto or "home office" in texto else None))
    return vagas
def coletar_enlizt(client: PoliteClient, board_url: str, empresa: str="Enlizt") -> list[JobRecord]:
    host=urlparse(board_url).hostname or ""
    if not host.endswith(".enlizt.me"): raise ValueError(f"board Enlizt nao reconhecido: {board_url}")
    status,_final,texto=client.get(board_url)
    if status==404: return []
    if status!=200: raise RuntimeError(f"HTTP {status} em {board_url}")
    return parse_enlizt(texto, empresa, board_url)
ADAPTADORES_MAIS["enlizt"]=coletar_enlizt
