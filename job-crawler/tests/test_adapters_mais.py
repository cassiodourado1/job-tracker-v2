"""Testes adaptadores mais (Trampos) — fixtures sinteticas."""
from job_crawler.adapters_mais import coletar_trampos, parse_trampos

HTML = """
<html><body>
<h1>2 oportunidade(s) aberta(s)</h1>
<a href="https://trampos.co/oportunidades/111">
  <h3>Desenvolvedor(a) Full-stack</h3><span>Empresa Exemplo</span>
  <span>Emprego</span><span>Home Office</span>
</a>
<a href="/oportunidades/222?tr=av">
  <h3>Programador(a) Front-end</h3><span>Agencia Exemplo</span>
  <span>Emprego</span><span>São Paulo/SP</span>
</a>
<a href="https://trampos.co/oportunidades/111">duplicada</a>
<a href="https://trampos.co/termos">Termos</a>
</body></html>
"""


def test_parse_trampos():
    vagas = parse_trampos(HTML)
    assert [v.external_id for v in vagas] == ["111", "222"]
    assert vagas[0].title == "Desenvolvedor(a) Full-stack"
    assert vagas[0].company == "Empresa Exemplo"
    assert vagas[0].work_model == "remoto"
    assert vagas[0].source == "crawler:trampos"
    assert vagas[0].identity_key == "id:111"
    assert vagas[1].location == "São Paulo/SP"
    assert vagas[1].url == "https://trampos.co/oportunidades/222?tr=av"


def test_parse_trampos_vazio():
    assert parse_trampos("<html>sem vagas</html>") == []


class _ClienteFalso:
    def __init__(self, status, texto):
        self.status, self.texto, self.urls = status, texto, []

    def get(self, url):
        self.urls.append(url)
        return self.status, url, self.texto


def test_coletar_trampos_e_404():
    cliente = _ClienteFalso(200, HTML)
    vagas = coletar_trampos(cliente, "https://vagasdesenvolvedores.trampos.co/")
    assert len(vagas) == 2
    assert coletar_trampos(_ClienteFalso(404, ""),
                           "https://x.trampos.co/") == []


def test_coletar_trampos_host_invalido():
    try:
        coletar_trampos(_ClienteFalso(200, HTML), "https://exemplo.example/")
    except ValueError:
        return
    raise AssertionError("deveria recusar host fora do trampos.co")
