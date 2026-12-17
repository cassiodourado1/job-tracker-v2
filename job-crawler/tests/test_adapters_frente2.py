"""Testes frente 2 (Working Nomads, Kenoby) — fixtures sinteticas."""
from job_crawler.adapters_frente2 import (
    coletar_kenoby, coletar_workingnomads, parse_kenoby, parse_workingnomads)

DADOS = [
    {"url": "https://www.workingnomads.com/job/go/111/", "title": "Senior React Developer",
     "description": "<p>React &amp; TypeScript</p>", "company_name": "Empresa Exemplo",
     "category_name": "Development", "tags": "react", "location": "Latin America",
     "pub_date": "2026-12-15T04:40:35-05:00"},
    {"url": "https://www.workingnomads.com/job/go/111/", "title": "duplicada",
     "description": "", "company_name": "X", "category_name": "Development",
     "tags": "", "location": None, "pub_date": None},
    {"url": "https://www.workingnomads.com/job/go/222/", "title": "Sales Rep",
     "description": "", "company_name": "Y", "category_name": "Sales",
     "tags": "", "location": None, "pub_date": None},
]

HTML_KENOBY = """
<a href="/relevolab/job/desenvolvedor-java-pleno-remoto/61b9d3dd0c5dc10c188e5ef0">
  <h3>Desenvolvedor Java Pleno - Remoto</h3></a>
<a href="https://jobs.kenoby.com/relevolab/job/desenvolvedor-java-pleno-remoto/61b9d3dd0c5dc10c188e5ef0">dup</a>
<a href="/relevolab">empresa</a>
"""


class _ClienteFalso:
    def __init__(self, status, texto):
        self.status, self.texto = status, texto

    def get(self, url):
        return self.status, url, self.texto


def test_parse_workingnomads_so_development_e_dedupe():
    vagas = parse_workingnomads(DADOS)
    assert len(vagas) == 1
    v = vagas[0]
    assert v.source == "crawler:workingnomads"
    assert v.external_id == "111" and v.work_model == "remoto"
    assert v.company == "Empresa Exemplo"
    assert v.description == "React & TypeScript"
    assert v.published_at is not None and v.published_at.tzinfo is not None


def test_coletar_workingnomads_404_e_host():
    assert coletar_workingnomads(_ClienteFalso(404, ""),
                                 "https://www.workingnomads.com/api/exposed_jobs/") == []
    try:
        coletar_workingnomads(_ClienteFalso(200, "[]"), "https://exemplo.example/")
    except ValueError:
        pass
    else:
        raise AssertionError("deveria recusar host fora do workingnomads.com")


def test_parse_kenoby():
    vagas = parse_kenoby(HTML_KENOBY, "Relevo Lab", "https://jobs.kenoby.com/relevolab")
    assert len(vagas) == 1
    v = vagas[0]
    assert v.source == "crawler:kenoby" and v.company == "Relevo Lab"
    assert v.external_id == "61b9d3dd0c5dc10c188e5ef0"
    assert v.work_model == "remoto"
    assert v.url.startswith("https://jobs.kenoby.com/relevolab/job/")


def test_coletar_kenoby_404():
    assert coletar_kenoby(_ClienteFalso(404, ""),
                          "https://jobs.kenoby.com/relevolab") == []
