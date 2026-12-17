"""Adaptadores Solides/Recruitee com fixtures reais sanitizadas (17/12/2026)."""
import json
from pathlib import Path

from job_crawler.adapters import (coletar_recruitee, coletar_solides,
                                  parse_recruitee, parse_solides,
                                  slug_recruitee, slug_solides)

FIX = Path(__file__).parent / "fixtures"


def test_slug():
    assert slug_solides("https://tribo.vagas.solides.com.br") == "tribo"
    assert slug_solides("https://vagas.solides.com.br") is None
    assert slug_recruitee("https://crawly.recruitee.com") == "crawly"
    assert slug_recruitee("https://recruitee.com") is None


def test_parse_solides_fixture_sintetica():
    payload = json.loads((FIX / "solides_vacancies.json").read_text())
    vagas = parse_solides(payload, "empresa-exemplo", "Empresa Exemplo")
    assert len(vagas) == 1
    v = vagas[0]
    assert v.title == "Desenvolvedor Full Stack Pleno"
    assert v.url == "https://empresa-exemplo.vagas.solides.com.br/vaga/1001"
    assert v.external_id == "1001"
    assert v.identity_key == "id:1001"
    assert v.source == "crawler:solides"
    assert v.work_model == "hibrido"
    assert v.location == "Sao Paulo, SP"
    assert v.salary_max == 5500 and v.salary_currency == "BRL"
    assert v.seniority == "Pleno"
    assert "Freelancer" in v.contract_type
    assert v.published_at is not None and v.published_at.year == 2026
    assert "<" not in (v.description or "")


def test_parse_solides_ignora_oculta_e_sem_titulo():
    payload = {"data": [
        {"id": 1, "title": "Oculta", "isHiddenJob": True},
        {"id": 2, "title": "  "},
        {"id": 3, "title": "Visivel", "jobType": "remoto",
         "salary": {"showRangeToApplicant": False, "finalRange": 9000}},
    ]}
    vagas = parse_solides(payload, "exemplo", "Exemplo")
    assert [v.external_id for v in vagas] == ["3"]
    assert vagas[0].salary_text is None  # salario nao exibido nao vaza


def test_parse_recruitee_fixture_sintetica():
    payload = json.loads((FIX / "recruitee_offers.json").read_text())
    vagas = parse_recruitee(payload, "empresa-exemplo", "Empresa Exemplo")
    assert len(vagas) == 2
    v = vagas[0]
    assert v.title == "Pessoa Desenvolvedora Front End Senior"
    assert v.url == "https://empresa-exemplo.recruitee.com/o/dev-front-end-senior"
    assert v.external_id == "2001"
    assert v.source == "crawler:recruitee"
    assert v.work_model == "hibrido"
    assert v.location == "Curitiba, Parana, Brasil"
    assert v.published_at is not None and v.published_at.tzinfo is not None
    assert "<" not in (v.description or "")


class _ClienteFalso:
    """Respostas enfileiradas por URL, sem rede."""

    def __init__(self, respostas):
        self.respostas = respostas
        self.chamadas = []

    def get(self, url):
        self.chamadas.append(url)
        status, texto = self.respostas[url]
        return status, url, texto


def test_coletar_solides_pagina():
    p1 = {"totalPages": 2, "currentPage": 1, "count": 2,
          "data": [{"id": 1, "title": "Vaga Um", "jobType": "remoto"}]}
    p2 = {"totalPages": 2, "currentPage": 2, "count": 2,
          "data": [{"id": 2, "title": "Vaga Dois", "jobType": "remoto"}]}
    base = "https://apigw.solides.com.br/jobs/v3/companies/exemplo/vacancies"
    cliente = _ClienteFalso({
        f"{base}?take=20&page=1": (200, json.dumps(p1)),
        f"{base}?take=20&page=2": (200, json.dumps(p2)),
    })
    resultado = coletar_solides(cliente, "https://exemplo.vagas.solides.com.br", "Exemplo")
    assert [v.external_id for v in resultado.vagas] == ["1", "2"]
    assert resultado.completa is True  # totalPages alcancado: paginacao completa
    assert len(cliente.chamadas) == 2


def test_coletar_solides_teto_sem_fim_e_parcial():
    # totalPages=25 > teto de 20: para no teto sem marcador de fim.
    class Cliente:
        def __init__(self):
            self.chamadas = []

        def get(self, url):
            self.chamadas.append(url)
            pagina = int(url.rsplit("page=", 1)[-1])
            payload = {"totalPages": 25, "currentPage": pagina,
                       "data": [{"id": pagina, "title": f"Vaga {pagina}"}]}
            return 200, url, json.dumps(payload)

    cliente = Cliente()
    resultado = coletar_solides(
        cliente, "https://exemplo.vagas.solides.com.br", "Exemplo")
    assert len(resultado.vagas) == 20 and len(cliente.chamadas) == 20
    assert resultado.completa is False
    assert "parcial" in resultado.motivo


def test_coletar_recruitee_board_morto_404():
    cliente = _ClienteFalso({
        "https://justdigitalbr.recruitee.com/api/offers/":
            (404, '{"error":"Not Found"}')})
    assert coletar_recruitee(
        cliente, "https://justdigitalbr.recruitee.com", "Just Digital") == []
