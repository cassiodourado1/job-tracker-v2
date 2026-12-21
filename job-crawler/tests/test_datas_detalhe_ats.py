"""Enlizt, Breezy, Teamtailor e ProgramaThor: data do detalhe com o mesmo
cache e o mesmo teto de requisicoes do site proprio. Fixtures sinteticas,
sem rede: cliente falso."""
from datetime import datetime, timedelta, timezone

import pytest

from job_crawler import adapters_site, cli
from job_crawler.http_client import BlockedError
from job_crawler.models import JobRecord, ResultadoColeta

DETALHE = """<html><head><script type="application/ld+json">
{"@type":"JobPosting","title":"Dev","datePosted":"2025-01-26T18:14:33Z"}
</script></head><body><h1>Dev</h1></body></html>"""


class Cliente:
    def __init__(self, paginas):
        self.paginas, self.chamadas = paginas, []

    def get(self, url):
        self.chamadas.append(url)
        if url in self.paginas:
            return 200, url, self.paginas[url]
        return 404, url, ""


def _vagas(kind, n=2, data=None):
    return [JobRecord(source=f"crawler:{kind}", company="Empresa Exemplo",
                      title=f"Dev {i}", url=f"https://ex.example/{kind}/{i}",
                      external_id=f"{kind}-{i}", published_at=data)
            for i in range(n)]


def _fonte(kind):
    return {"kind": kind, "url": f"https://ex.example/{kind}",
            "company_name": "Empresa Exemplo", "pagina_cursor": 2}


@pytest.fixture
def adaptador(monkeypatch):
    def usar(kind, vagas, paginado=False):
        if paginado:
            fn = (lambda client, url, nome, pagina_inicial=2:
                  ResultadoColeta(list(vagas), completa=False,
                                  proxima_pagina=3, motivo="parcial"))
        else:
            fn = lambda client, url, nome: list(vagas)  # noqa: E731
        monkeypatch.setitem(cli.ADAPTADORES, kind, fn)
    return usar


@pytest.mark.parametrize("kind", ["enlizt", "programathor"])
def test_ats_busca_data_no_detalhe(adaptador, kind):
    vagas = _vagas(kind)
    adaptador(kind, vagas, paginado=kind == "programathor")
    cliente = Cliente({v.url: DETALHE for v in vagas})
    r = cli._coletar_fonte(cliente, _fonte(kind), {})
    assert all(v.published_at.year == 2025 for v in r.vagas)
    assert len(r.datas_verificadas) == 2
    if kind == "programathor":  # paginacao preservada
        assert r.completa is False and r.proxima_pagina == 3


def test_teamtailor_generico_busca_data_no_detalhe():
    # Teamtailor nao tem adaptador: listagem pelo extrator generico.
    lista = """<h2>Vagas abertas</h2>
    <a href="https://ex.example/teamtailor/jobs/1-dev-front-end">
      <h3>Desenvolvedor Front-end</h3><span>Remoto</span></a>"""
    detalhe = "https://ex.example/teamtailor/jobs/1-dev-front-end"
    cliente = Cliente({"https://ex.example/teamtailor": lista,
                       detalhe: DETALHE})
    r = cli._coletar_fonte(cliente, _fonte("teamtailor"), {})
    assert [v.published_at.year for v in r.vagas] == [2025]
    assert detalhe in cliente.chamadas


def test_ats_reusa_cache_sem_nova_requisicao(adaptador):
    vagas = _vagas("enlizt")
    adaptador("enlizt", vagas)
    agora = datetime.now(timezone.utc)
    data = datetime(2025, 1, 26, tzinfo=timezone.utc)
    cache = {vagas[0].canonical_url: (data, None),
             vagas[1].canonical_url: (None, agora - timedelta(days=1))}
    cliente = Cliente({})
    r = cli._coletar_fonte(cliente, _fonte("enlizt"), cache)
    assert cliente.chamadas == []          # nada baixado de novo
    assert r.vagas[0].published_at == data
    assert r.vagas[1].published_at is None  # sem data, dentro do prazo


def test_ats_respeita_teto_por_rodada(adaptador, monkeypatch):
    monkeypatch.setattr(adapters_site, "MAX_DETALHES_DATA_POR_RODADA", 3)
    adaptador("programathor", _vagas("programathor", n=10), paginado=True)
    cliente = Cliente({})
    cli._coletar_fonte(cliente, _fonte("programathor"), {})
    assert len(cliente.chamadas) == 3


def test_ats_vaga_com_data_nao_pede_detalhe(adaptador):
    adaptador("enlizt", _vagas("enlizt", data=datetime(2026, 12, 1,
                                                       tzinfo=timezone.utc)))
    cliente = Cliente({})
    cli._coletar_fonte(cliente, _fonte("enlizt"), {})
    assert cliente.chamadas == []


def test_bloqueio_no_detalhe_propaga(adaptador):
    adaptador("teamtailor", _vagas("teamtailor"))

    class Bloqueado(Cliente):
        def get(self, url):
            raise BlockedError("403", "http_403")

    with pytest.raises(BlockedError):
        cli._coletar_fonte(Bloqueado({}), _fonte("teamtailor"), {})


def test_fonte_fora_da_lista_nao_pede_detalhe(adaptador):
    adaptador("quickin", _vagas("quickin"))
    cliente = Cliente({})
    cli._coletar_fonte(cliente, _fonte("quickin"), {})
    assert cliente.chamadas == []


def test_cache_de_datas_carregado_para_ats(monkeypatch):
    chamado = []
    monkeypatch.setattr(cli.db, "datas_conhecidas",
                        lambda conn, sid: chamado.append(sid) or {})

    class Conn:
        def commit(self):
            pass

    assert cli._datas_conhecidas(Conn(), {"kind": "teamtailor", "id": 7}) == {}
    assert chamado == [7]
    assert cli._datas_conhecidas(Conn(), {"kind": "quickin", "id": 8}) == {}
    assert chamado == [7]


# --- Breezy: data pelo /json do board, uma requisicao ---------------------

LISTA_BREEZY = """<a href="/p/abc123def456-dev-front-end"><h2>Dev Front-end</h2></a>
<a href="/p/0987fedcba12-analista"><h2>Analista</h2></a>"""
JSON_BREEZY = """[{"id":"abc123def456","name":"Dev Front-end",
 "published_date":"2025-01-26T18:14:33.040Z"},
 {"id":"0987fedcba12","name":"Analista","published_date":null}]"""


def test_breezy_data_pelo_json_em_uma_requisicao():
    from job_crawler.adapters_br import coletar_breezy
    cliente = Cliente({"https://exemplo.breezy.hr/": LISTA_BREEZY,
                       "https://exemplo.breezy.hr/json": JSON_BREEZY})
    vagas = coletar_breezy(cliente, "https://exemplo.breezy.hr",
                           "Empresa Exemplo")
    datas = {v.external_id: v.published_at for v in vagas}
    assert datas["abc123def456"].year == 2025
    assert datas["0987fedcba12"] is None
    # listagem + /json; nenhum detalhe de vaga
    assert cliente.chamadas == ["https://exemplo.breezy.hr/",
                                "https://exemplo.breezy.hr/json"]


def test_breezy_json_quebrado_nao_derruba_listagem():
    from job_crawler.adapters_br import coletar_breezy
    cliente = Cliente({"https://exemplo.breezy.hr/": LISTA_BREEZY,
                       "https://exemplo.breezy.hr/json": "<html>"})
    vagas = coletar_breezy(cliente, "https://exemplo.breezy.hr",
                           "Empresa Exemplo")
    assert len(vagas) == 2 and all(v.published_at is None for v in vagas)


def test_breezy_bloqueio_no_json_propaga():
    from job_crawler.adapters_br import coletar_breezy

    class Cli(Cliente):
        def get(self, url):
            if url.endswith("/json"):
                raise BlockedError("403", "http_403")
            return super().get(url)

    with pytest.raises(BlockedError):
        coletar_breezy(Cli({"https://exemplo.breezy.hr/": LISTA_BREEZY}),
                       "https://exemplo.breezy.hr", "Empresa Exemplo")
