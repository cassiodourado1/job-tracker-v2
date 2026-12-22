"""Discovery: pagina de carreiras + deteccao de ATS.

Plataformas ja lidas pelo job-tracker sao marcadas covered_by_tracker=True:
o crawler so encaminha o link pra cadastro, nao coleta de novo.

Site proprio (expansao 17/12/2026): candidato so vale no MESMO dominio
registravel da home (link externo tipo exame.com/carreira/... nao vira
carreiras da empresa), pontuado por segmento exato de carreiras/vagas,
e ATS so e detectado em href de verdade, nao em mencao no texto da
pagina. Bloqueio (403/captcha/robots) para o discovery da empresa:
nao sondar outros caminhos para contornar.
"""
from __future__ import annotations

import re
from urllib.parse import urljoin, urlparse

import httpx

from .extractors import dominio_registravel, extrair_html
from .http_client import (BlockedError, FalhaTemporaria, PoliteClient,
                          ResponseTooLargeError)
from .models import Company

# plataforma -> (padroes, ja suportada pelo tracker)
PLATAFORMAS: dict[str, tuple[list[str], bool]] = {
    "gupy": ([".gupy.io"], True),
    "inhire": ([".inhire.app", "inhire.com.br"], True),
    "greenhouse": (["boards.greenhouse.io", "job-boards.greenhouse.io"], True),
    "lever": (["jobs.lever.co"], True),
    "ashby": (["jobs.ashbyhq.com", "ashbyhq.com"], True),
    "workday": (["myworkdayjobs.com"], True),
    "smartrecruiters": (["smartrecruiters.com"], True),
    "solides": (["vagas.solides.com.br", "solides.com.br/vagas"], False),
    "recruitee": ([".recruitee.com"], False),
    "workable": (["apply.workable.com"], False),
    "teamtailor": (["teamtailor.com"], False),
    "kenoby": (["kenoby.com"], False),
    "quickin": (["jobs.quickin.io"], False),
    "abler": (["ats.abler.com.br", ".abler.com.br"], False),
    "factorial": (["factorialhr.com.br"], False),
    "breezy": ([".breezy.hr"], False),
    "trampos": (["trampos.co"], False),
    "enlizt": ([".enlizt.me"], False),
    "weworkremotely": (["weworkremotely.com"], False),
    "himalayas": (["himalayas.app"], False),
    "jobicy": (["jobicy.com"], False),
    "workingnomads": (["workingnomads.com"], False),
    "wordpress-jobs": (["jobs.wordpress.net"], False),
    # Fontes centrais BR (19/12/2026): listagens que concentram vagas
    # de muitas empresas; adaptadores em adapters_centrais.py.
    "apinfo": (["apinfo.com"], False),
    "geekhunter": (["geekhunter.com"], False),
    "programathor": (["programathor.com.br"], False),
    "github-vagas": (["github.com/frontendbr/vagas",
                      "github.com/backend-br/vagas",
                      "github.com/velrino/jobs"], False),
    # Canais publicos de vagas no Telegram (22/12/2026, piloto com
    # 18 canais + expansao no mesmo dia): so os canais aprovados em
    # adapters_telegram.CANAIS_TELEGRAM, nunca t.me generico, para
    # link de Telegram em pagina de empresa nao virar fonte.
    "telegram": (["t.me/javascriptbrvagas", "t.me/s/javascriptbrvagas",
                  "t.me/phpbrasilvagas", "t.me/s/phpbrasilvagas",
                  "t.me/meuhomevagas", "t.me/s/meuhomevagas",
                  "t.me/empregostec", "t.me/s/empregostec",
                  "t.me/vagasbrti", "t.me/s/vagasbrti",
                  "t.me/vagaumdev", "t.me/s/vagaumdev",
                  "t.me/valoreivagas", "t.me/s/valoreivagas",
                  "t.me/cafeinavagas", "t.me/s/cafeinavagas",
                  "t.me/empregobahia", "t.me/s/empregobahia"], False),
    # ATS externos sem adaptador no crawler: registrar como covered
    # para nao contar a landing da empresa como site proprio nem
    # coletar duplicado (evidencia 17/12/2026: Bluesoft/RHGestor,
    # SmarAPD+Elotech/TOTVS, Senior+CIGAM/Portal de Talentos).
    "rhgestor": (["rhgestor.com.br"], True),
    "totvs-atracao": (["atracaodetalentos.totvs.app"], True),
    "senior-portal": (["portaldetalentos.senior.com.br"], True),
    "selecty": (["selecty.com.br"], True),
}

CAMINHOS = ["/carreiras", "/vagas", "/trabalhe-conosco", "/carreira",
            "/jobs", "/careers", "/oportunidades", "/vem-ser"]
RE_LINK = re.compile(r'href=["\']([^"\']+)["\']', re.I)
_SEG_EXATOS = {"carreiras", "carreira", "vagas", "trabalhe-conosco",
               "jobs", "careers", "oportunidades", "vem-ser",
               "trabalhe", "junte-se", "talentos", "join-us"}
_SEG_RUINS = {"blog", "noticias", "noticia", "imprensa", "produto",
              "produtos", "solucoes", "servicos", "cases", "clientes",
              "cursos", "curso", "conteudo", "materiais"}


def detectar_plataforma(texto: str) -> tuple[str | None, bool]:
    baixo = texto.lower()
    for nome, (padroes, suportada) in PLATAFORMAS.items():
        if any(p in baixo for p in padroes):
            return nome, suportada
    return None, False


def tem_jsonld_vaga(html: str) -> bool:
    return '"jobposting"' in html.lower().replace(" ", "")


def _pontuar_candidato(url: str, base_reg: str) -> int:
    p = urlparse(url)
    if dominio_registravel(p.netloc) != base_reg:
        return -999
    segmentos = [s.lower() for s in p.path.split("/") if s]
    if not segmentos:
        return -999
    pontos = 0
    for seg in segmentos:
        if seg in _SEG_EXATOS:
            pontos += 10
        elif any(e in seg for e in ("carreira", "vaga",
                                    "trabalhe-conosco", "oportunidade")):
            pontos += 4
        if seg in _SEG_RUINS:
            pontos -= 8
    return pontos - len(segmentos)


def _classificar_pagina(empresa: Company, nome: str, fin: str,
                        h: str) -> bool:
    """True se a pagina classifica a empresa (ATS em href, JSON-LD ou
    site proprio com vaga extraivel / landing de carreiras)."""
    for href in RE_LINK.findall(h):
        plat, sup = detectar_plataforma(urljoin(fin, href))
        if plat:
            empresa.careers_url = urljoin(fin, href)
            empresa.platform = plat
            empresa.covered_by_tracker = sup
            empresa.status = "covered" if sup else "monitored"
            return True
    if tem_jsonld_vaga(h):
        empresa.careers_url, empresa.platform = fin, "json-ld"
        empresa.status = "monitored"
        return True
    if extrair_html(h, fin, nome):
        empresa.careers_url, empresa.platform = fin, "site-proprio"
        empresa.status = "monitored"
        return True
    segmentos = [s.lower() for s in urlparse(fin).path.split("/") if s]
    # Landing que aponta para listagem propria (/vagas, /oportunidades)
    # no mesmo dominio: nao classificar a landing; discovery segue o
    # link e classifica a listagem (evidencia: Consistem /carreiras ->
    # /vagas com as vagas reais).
    base_reg = dominio_registravel(urlparse(fin).netloc)
    for href in RE_LINK.findall(h):
        alvo = urljoin(fin, href)
        if dominio_registravel(urlparse(alvo).netloc) != base_reg:
            continue
        seg_alvo = [x.lower() for x in urlparse(alvo).path.split("/") if x]
        if seg_alvo and seg_alvo != segmentos and \
                seg_alvo[-1] in ("vagas", "oportunidades", "jobs"):
            return False
    if any(s in _SEG_EXATOS for s in segmentos) \
            and re.search(r"vaga|carreira|trabalhe", h, re.I):
        # Landing de carreiras sem vaga extraivel hoje: monitorar (a
        # coleta volta a tentar), mas nao conta como fonte validada.
        empresa.careers_url, empresa.platform = fin, "site-proprio"
        empresa.status = "monitored"
        return True
    return False


def descobrir(client: PoliteClient, nome: str, entrada: str) -> Company:
    """Entrada: dominio ou URL. Retorna Company classificada."""
    url = entrada if entrada.startswith("http") else f"https://{entrada}"
    dominio = urlparse(url).netloc
    empresa = Company(name=nome, domain=dominio)

    plat, sup = detectar_plataforma(url)
    if plat:
        # Board em dominio compartilhado (jobs.quickin.io/{slug},
        # ats.abler.com.br/jobs/{slug}): dominio sozinho colidiria
        # empresas distintas no ON CONFLICT (domain).
        caminho = urlparse(url).path.rstrip("/")
        if caminho and caminho not in ("/jobs", "/carreiras"):
            empresa.domain = dominio + caminho
        empresa.careers_url, empresa.platform = url, plat
        empresa.covered_by_tracker = sup
        empresa.status = "monitored" if not sup else "covered"
        return empresa

    try:
        status, final, html = client.get(url)
    except BlockedError:
        empresa.status = "blocked"
        return empresa
    except (ResponseTooLargeError, FalhaTemporaria, httpx.HTTPError):
        empresa.status = "failed"
        return empresa
    if status != 200:
        empresa.status = "no-careers"
        return empresa

    # Semente ja e a pagina de carreiras: classifica ela mesma antes de
    # seguir links (antes o discovery vagava para outra pagina).
    segmentos = [s.lower() for s in urlparse(final).path.split("/") if s]
    if any(s in _SEG_EXATOS for s in segmentos):
        if _classificar_pagina(empresa, nome, final, html):
            return empresa

    base_reg = dominio_registravel(urlparse(final).netloc)
    ats_links: list[tuple[str, bool, str]] = []
    pontuados: dict[str, int] = {}
    for href in RE_LINK.findall(html):
        if href.startswith(("#", "mailto:", "tel:", "javascript:")):
            continue
        candidato = urljoin(final, href)
        plat, sup = detectar_plataforma(candidato)
        if plat:
            ats_links.append((plat, sup, candidato))
            continue
        pontos = _pontuar_candidato(candidato, base_reg)
        if pontos > 0:
            pontuados[candidato] = max(pontos, pontuados.get(candidato, -999))

    candidatos = [u for u, _ in sorted(
        pontuados.items(), key=lambda kv: -kv[1])[:5]]
    if not candidatos and not ats_links:
        candidatos = [urljoin(final, c) for c in CAMINHOS]

    for cand in candidatos:
        try:
            st, fin, h = client.get(cand)
        except BlockedError:
            # 403/captcha/robots: para, nao sonda outro caminho.
            empresa.status = "blocked"
            return empresa
        except (ResponseTooLargeError, FalhaTemporaria, httpx.HTTPError):
            continue
        if st != 200 or not h:
            continue
        plat, sup = detectar_plataforma(fin)
        if plat:
            empresa.careers_url, empresa.platform = fin, plat
            empresa.covered_by_tracker = sup
            empresa.status = "covered" if sup else "monitored"
            return empresa
        if dominio_registravel(urlparse(fin).netloc) != base_reg:
            continue
        if _classificar_pagina(empresa, nome, fin, h):
            return empresa

    if ats_links:
        plat, sup, candidato = ats_links[0]
        empresa.careers_url, empresa.platform = candidato, plat
        empresa.covered_by_tracker = sup
        empresa.status = "covered" if sup else "monitored"
        return empresa

    empresa.status = "no-careers"
    return empresa
