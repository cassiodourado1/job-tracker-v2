"""Adaptadores QuickIn/Abler/Factorial/Breezy (17/12/2026)."""
import json
from pathlib import Path

from job_crawler.adapters_br import (coletar_abler, coletar_quickin,
                                     parse_abler, parse_breezy,
                                     parse_factorial_sitemap, parse_quickin,
                                     slug_abler, slug_breezy, slug_factorial,
                                     slug_quickin)
from job_crawler.discovery import detectar_plataforma

FIX = Path(__file__).parent / "fixtures"


def test_slugs_e_discovery():
    assert slug_quickin("https://jobs.quickin.io/cadmus/jobs") == "cadmus"
    assert slug_abler("https://ats.abler.com.br/jobs/benner") == "benner"
    assert slug_abler("https://empresa-exemplo.abler.com.br/") == "empresa-exemplo"
    assert slug_abler("https://ats.abler.com.br/") is None
    assert slug_factorial("https://carreirasfiveacts.factorialhr.com.br/") == "carreirasfiveacts"
    assert slug_breezy("https://cesar.breezy.hr/") == "cesar"
    for url, plat in [("https://jobs.quickin.io/cadmus/jobs", "quickin"),
                      ("https://ats.abler.com.br/jobs/benner", "abler"),
                      ("https://x.factorialhr.com.br", "factorial"),
                      ("https://cesar.breezy.hr", "breezy")]:
        assert detectar_plataforma(url) == (plat, False)


def test_parse_quickin_payload_nuxt():
    vagas = parse_quickin((FIX / "quickin_board.html").read_text(),
                          "exemplo", "Exemplo")
    assert len(vagas) == 1
    v = vagas[0]
    assert v.title == "Desenvolvedor Full Stack Senior"
    assert v.external_id == "abc123" and v.identity_key == "id:abc123"
    assert v.source == "crawler:quickin" and v.work_model == "remoto"
    assert v.contract_type == "PJ"
    assert "Cliente Exemplo" in v.description and "<" not in v.description
    assert v.published_at.year == 2026


def test_parse_abler_fixture_sintetica_sem_vazar_salario():
    payload = json.loads((FIX / "abler_vacancies.json").read_text())
    vagas = parse_abler(payload, "empresa-exemplo", "Empresa Exemplo")
    assert len(vagas) == 2
    v = vagas[0]
    assert v.title == "Pessoa Desenvolvedora React Pleno" and v.external_id == "3001"
    assert v.url.startswith("https://empresa-exemplo.abler.com.br/vagas/")
    assert v.source == "crawler:abler"
    assert v.salary_text is None  # 'A combinar': salary_value nao vaza
    assert "<" not in (v.description or "")


def test_parse_factorial_sitemap_e_breezy():
    xml = """<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
    <url><loc>https://x.factorialhr.com.br</loc></url>
    <url><loc>https://x.factorialhr.com.br/job_posting/dev-full-stack-123</loc>
    <lastmod>2026-12-12</lastmod></url></urlset>"""
    vagas = parse_factorial_sitemap(xml, "x", "X")
    assert len(vagas) == 1 and vagas[0].external_id == "123"
    assert vagas[0].published_at.year == 2026
    html = ('<a href="/p/abc123-dev-full-stack" title="Apply"><h2>Dev Full Stack</h2>'
            '<ul class="meta"><li class="location"><i></i><span>Remote</span></li>'
            '<li class="type"><span>Full-time</span></li></ul></a>')
    vagas = parse_breezy(html, "cesar", "CESAR")
    assert len(vagas) == 1 and vagas[0].external_id == "abc123"
    assert vagas[0].work_model == "remoto"


class _ClienteFalso:
    def __init__(self, respostas):
        self.respostas, self.chamadas = respostas, []

    def get(self, url):
        self.chamadas.append(url)
        status, texto = self.respostas[url]
        return status, url, texto


def test_coletar_abler_pagina_e_quickin_para_sem_nova():
    p1 = {"data": [{"id": "1", "attributes": {"title": "Vaga Um"}}],
          "meta": {"next": 2, "last": 2}}
    p2 = {"data": [{"id": "2", "attributes": {"title": "Vaga Dois"}}],
          "meta": {"next": None, "last": 2}}
    base = "https://hulk-smash.abler.com.br/api/company/v1/careers_pages/ex/vacancies"
    cli = _ClienteFalso({f"{base}?page=1": (200, json.dumps(p1)),
                         f"{base}?page=2": (200, json.dumps(p2))})
    assert [v.external_id for v in coletar_abler(
        cli, "https://ats.abler.com.br/jobs/ex", "Ex")] == ["1", "2"]
    board = (FIX / "quickin_board.html").read_text()
    cli = _ClienteFalso({"https://jobs.quickin.io/exemplo/jobs": (200, board)})
    assert len(coletar_quickin(cli, "https://jobs.quickin.io/exemplo/jobs",
                               "Exemplo")) == 1  # sem account_id: fallback SSR
