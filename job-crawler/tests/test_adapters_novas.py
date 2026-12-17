"""Testes fontes novas (WWR/Himalayas/Jobicy) — fixtures sinteticas."""
import json

from job_crawler.adapters_novas import (coletar_himalayas, parse_himalayas,
                                        parse_jobicy, parse_wwr)

RSS = """<?xml version="1.0"?><rss><channel>
<item><title>Empresa Exemplo: Senior React Developer</title>
<link>https://weworkremotely.com/remote-jobs/empresa-exemplo-senior-react</link>
<region>Anywhere in the World</region><type>Full-Time</type>
<pubDate>Wed, 17 Dec 2026 01:00:00 +0000</pubDate>
<description>&lt;p&gt;React e TypeScript&lt;/p&gt;</description></item>
<item><title>Empresa Exemplo: Senior React Developer</title>
<link>https://weworkremotely.com/remote-jobs/empresa-exemplo-senior-react</link></item>
</channel></rss>"""


def test_parse_wwr():
    vagas = parse_wwr(RSS)
    assert len(vagas) == 1
    assert vagas[0].company == "Empresa Exemplo"
    assert vagas[0].title == "Senior React Developer"
    assert vagas[0].work_model == "remoto"
    assert vagas[0].identity_key == "id:empresa-exemplo-senior-react"
    assert vagas[0].published_at.year == 2026


def test_parse_himalayas_e_jobicy():
    h = parse_himalayas({"jobs": [{
        "title": "Full Stack Developer", "companyName": "Exemplo Inc",
        "guid": "https://himalayas.app/companies/exemplo/jobs/full-stack",
        "locationRestrictions": ["Brazil"], "seniority": ["Senior"],
        "pubDate": 1797368255, "minSalary": 50000, "maxSalary": 80000,
        "currency": "USD"}]})
    assert h[0].location == "Brazil" and h[0].salary_min == 50000
    j = parse_jobicy({"jobs": [{
        "id": 123, "jobTitle": "Frontend Developer", "companyName": "Exemplo",
        "url": "https://jobicy.com/jobs/123-frontend", "jobGeo": "Worldwide",
        "pubDate": "2026-12-16T15:23:32+00:00"}]})
    assert j[0].identity_key == "id:123" and j[0].work_model == "remoto"


class _ClienteFalso:
    def __init__(self):
        self.urls = []

    def get(self, url):
        self.urls.append(url)
        pagina = int(url.rsplit("page=", 1)[-1])
        jobs = [] if pagina > 1 else [{
            "title": "Dev", "companyName": "Exemplo",
            "guid": "https://himalayas.app/companies/exemplo/jobs/dev"}]
        return 200, url, json.dumps({"jobs": jobs})


def test_coletar_himalayas_para_sem_pagina_cheia():
    cliente = _ClienteFalso()
    resultado = coletar_himalayas(
        cliente, "https://himalayas.app/jobs/api/search?q=react&page=1")
    assert len(resultado.vagas) == 1 and len(cliente.urls) == 1
    assert resultado.completa is True  # pagina nao cheia = marcador de fim


class _ClienteHimalayas:
    """Fonte mockada com `total` vagas, 20 por pagina."""

    def __init__(self, total):
        self.total, self.urls = total, []

    def get(self, url):
        self.urls.append(url)
        pagina = int(url.rsplit("page=", 1)[-1])
        ini = (pagina - 1) * 20
        jobs = [{"title": f"Dev {i}", "companyName": "Exemplo",
                 "guid": f"https://himalayas.app/companies/exemplo/jobs/dev-{i}"}
                for i in range(ini, min(ini + 20, self.total))]
        return 200, url, json.dumps({"jobs": jobs})


def test_himalayas_61_vagas_cap_60_parcial_e_nao_fecha_nada():
    # 61 vagas na fonte, teto de 3 paginas x 20 = 60: a 61a fica fora
    # sem marcador de fim -> completa=False e ausencia nao fecha nada.
    from job_crawler import db as dbmod

    cliente = _ClienteHimalayas(total=61)
    resultado = coletar_himalayas(
        cliente, "https://himalayas.app/jobs/api/search?q=react&page=1")
    assert len(resultado.vagas) == 60 and len(cliente.urls) == 3
    assert resultado.completa is False
    assert "parcial" in resultado.motivo

    class ConnFake:
        def __init__(self):
            self.sqls = []

        def cursor(self):
            raise AssertionError("coleta parcial nao pode tocar o banco")

        def commit(self):
            raise AssertionError("coleta parcial nao pode commitar")

    presentes = [v.identity_key for v in resultado.vagas]
    assert dbmod.registrar_ausencias(
        ConnFake(), 1, presentes, complete=resultado.completa) == 0


def test_himalayas_paginacao_completa_normal():
    # 21 vagas: pagina 1 cheia + pagina 2 com 1 (fim) -> completa.
    cliente = _ClienteHimalayas(total=21)
    resultado = coletar_himalayas(
        cliente, "https://himalayas.app/jobs/api/search?q=react&page=1")
    assert len(resultado.vagas) == 21 and len(cliente.urls) == 2
    assert resultado.completa is True and resultado.motivo is None
