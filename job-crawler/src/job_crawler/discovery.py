"""Discovery: pagina de carreiras + deteccao de ATS (evolucao de levantar-empresas.py).

Plataformas ja lidas pelo job-tracker sao marcadas covered_by_tracker=True:
o crawler so encaminha o link pra cadastro, nao coleta de novo (fase inicial).
"""
from __future__ import annotations

import re
from urllib.parse import urljoin, urlparse

import httpx

from .http_client import (BlockedError, FalhaTemporaria, PoliteClient,
                          ResponseTooLargeError)
from .models import Company

# plataforma -> (padroes, ja suportada pelo tracker)
PLATAFORMAS: dict[str, tuple[list[str], bool]] = {
    "gupy": ([".gupy.io"], True),
    "inhire": ([".inhire.app"], True),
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
}

CAMINHOS = ["/carreiras", "/carreira", "/vagas", "/trabalhe-conosco", "/jobs",
            "/careers", "/oportunidades", "/vem-ser", "/rh", "/recrutamento"]
RE_LINK = re.compile(r'href=["\']([^"\']+)["\']', re.I)
RE_CARREIRAS = re.compile(r"(carreira|vagas|trabalhe.conosco|jobs|careers|oportunidades)", re.I)


def detectar_plataforma(texto: str) -> tuple[str | None, bool]:
    baixo = texto.lower()
    for nome, (padroes, suportada) in PLATAFORMAS.items():
        if any(p in baixo for p in padroes):
            return nome, suportada
    return None, False


def tem_jsonld_vaga(html: str) -> bool:
    return '"jobposting"' in html.lower().replace(" ", "")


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
        # Pagina acima do limite, 429/503, DNS, robots fora do ar ou
        # timeout: nao
        # derrubar o lote inteiro do discover por uma empresa; ela fica
        # 'failed' e o proximo discover tenta de novo.
        empresa.status = "failed"
        return empresa
    if status != 200:
        empresa.status = "no-careers"
        return empresa

    candidatos = [urljoin(final, h) for h in RE_LINK.findall(html)
                  if RE_CARREIRAS.search(h)]
    candidatos = list(dict.fromkeys(candidatos))[:5] or \
        [urljoin(final, c) for c in CAMINHOS]

    for cand in candidatos:
        plat, sup = detectar_plataforma(cand)
        if plat:
            empresa.careers_url, empresa.platform = cand, plat
            empresa.covered_by_tracker, empresa.status = sup, "covered" if sup else "monitored"
            return empresa
        try:
            st, fin, h = client.get(cand)
        except (BlockedError, ResponseTooLargeError,
                FalhaTemporaria, httpx.HTTPError):
            continue
        if st != 200 or not h:
            continue
        plat, sup = detectar_plataforma(fin + h)
        if plat:
            empresa.careers_url, empresa.platform = fin, plat
            empresa.covered_by_tracker, empresa.status = sup, "covered" if sup else "monitored"
            return empresa
        if tem_jsonld_vaga(h):
            # Tracker ja extrai JSON-LD; crawler monitora pra cobertura incremental.
            empresa.careers_url, empresa.platform = fin, "json-ld"
            empresa.status = "monitored"
            return empresa
        if RE_CARREIRAS.search(h) and "vaga" in h.lower():
            empresa.careers_url, empresa.platform = fin, "site-proprio"
            empresa.status = "monitored"
            return empresa

    plat, sup = detectar_plataforma(html)
    if plat:
        empresa.platform, empresa.covered_by_tracker = plat, sup
        empresa.status = "covered" if sup else "monitored"
    else:
        empresa.status = "no-careers"
    return empresa
