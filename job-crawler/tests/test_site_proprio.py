"""Site proprio: extrator, listagem sem link, discovery e coleta.

Fixtures sinteticas (empresa-exemplo), sem rede: cliente falso.
"""
from job_crawler.adapters_site import coletar_site_proprio
from job_crawler.discovery import descobrir
from job_crawler.extractors import (dominio_registravel, extrair_html,
                                    extrair_listagem_titulos)

BASE = "https://empresa-exemplo.com.br/carreiras"


def test_dominio_registravel():
    assert dominio_registravel("www.carreiras.empresa-exemplo.com.br") \
        == "empresa-exemplo.com.br"
    assert dominio_registravel("jobs.empresa-exemplo.com") \
        == "empresa-exemplo.com"


def test_extrair_html_rejeita_cta_secao_e_externo():
    html = """
    <a href="/carreiras/beneficios">Benefícios</a>
    <a href="/carreiras/cultura-e-valores">Cultura e Valores</a>
    <a href="https://exame-exemplo.com/carreira/materia-x">Carreira</a>
    <a href="/vagas/desenvolvedor-full-stack">Quero me inscrever</a>
    <a href="/trabalhe-conosco/analista-de-dados">
      <h3>Analista de Dados Pleno</h3><span>Remoto</span></a>
    <a href="/vagas/banco-de-talentos">Banco de Talentos</a>
    """
    vagas = extrair_html(html, BASE, "Empresa Exemplo")
    titulos = [v.title for v in vagas]
    assert "Analista de Dados Pleno" in titulos
    # CTA com slug de vaga: titulo derivado do slug, nao o CTA.
    assert "Desenvolvedor full stack" in titulos
    assert len(vagas) == 2


def test_listagem_titulos_exige_marcador_e_cargo():
    html = """
    <h2>Vagas abertas</h2>
    <h3>Desenvolvedor Front-end Pleno</h3>
    <h3>Nosso time</h3>
    <h3>Analista de Suporte</h3>
    <h3>Depoimentos</h3>
    <h3>Maria ExemploAnalista de Dados</h3>
    """
    vagas = extrair_listagem_titulos(html, BASE, "Empresa Exemplo")
    assert [v.title for v in vagas] == [
        "Desenvolvedor Front-end Pleno", "Analista de Suporte"]
    assert vagas[0].external_id == "desenvolvedor-front-end-pleno"
    assert extrair_listagem_titulos(
        "<h3>Desenvolvedor Front-end Pleno</h3>", BASE, "X") == []


class ClienteFalso:
    def __init__(self, paginas):
        self.paginas = paginas
        self.chamadas = []

    def get(self, url):
        self.chamadas.append(url)
        if url in self.paginas:
            return 200, url, self.paginas[url]
        return 404, url, ""

    def close(self):
        pass


def test_discovery_ignora_link_externo_e_mencao_ats():
    home = """
    <a href="https://exame-exemplo.com/carreira/materia">Carreira</a>
    <p>Usamos gupy.io no passado.</p>
    <a href="/carreiras">Carreiras</a>
    """
    carreiras = """
    <h2>Vagas abertas</h2>
    <a href="/vagas/desenvolvedor-backend">Desenvolvedor Backend</a>
    """
    cliente = ClienteFalso({
        "https://empresa-exemplo.com.br": home,
        "https://empresa-exemplo.com.br/carreiras": carreiras,
    })
    emp = descobrir(cliente, "Empresa Exemplo",
                    "https://empresa-exemplo.com.br")
    assert emp.platform == "site-proprio"
    assert emp.careers_url == "https://empresa-exemplo.com.br/carreiras"
    assert emp.status == "monitored"


def test_discovery_semente_carreiras_classifica_ela_mesma():
    carreiras = """
    <a href="/trabalhe-conosco/designer-ux">Designer UX Pleno</a>
    """
    url = "https://empresa-exemplo.com.br/trabalhe-conosco"
    cliente = ClienteFalso({url: carreiras})
    emp = descobrir(cliente, "Empresa Exemplo", url)
    assert emp.platform == "site-proprio"
    assert emp.careers_url == url
    assert cliente.chamadas == [url]


def test_coletar_site_proprio_listagem_e_paginacao():
    pagina1 = """
    <a href="/vagas/desenvolvedor-a">Desenvolvedor A Pleno</a>
    <a rel="next" href="/carreiras?page=2">Próxima</a>
    """
    pagina2 = """
    <a href="/vagas/analista-b">Analista B Sênior</a>
    """
    cliente = ClienteFalso({
        BASE: pagina1,
        "https://empresa-exemplo.com.br/carreiras?page=2": pagina2,
    })
    resultado = coletar_site_proprio(cliente, BASE, "Empresa Exemplo")
    assert resultado.completa is True
    assert [v.title for v in resultado.vagas] == [
        "Desenvolvedor A Pleno", "Analista B Sênior"]


def test_coletar_site_proprio_wp_rest():
    carreiras = '<link rel="stylesheet" href="/wp-content/themes/x.css">'
    tipos = '{"vagas": {"rest_base": "vagas"}, "post": {"rest_base": "posts"}}'
    itens = ('[{"id": 7, "link": "https://empresa-exemplo.com.br/'
             'vagas/desenvolvedor-c/", "date_gmt": "2026-12-10T12:00:00",'
             ' "title": {"rendered": "Desenvolvedor C"}}]')
    cliente = ClienteFalso({
        BASE: carreiras,
        "https://empresa-exemplo.com.br/wp-json/wp/v2/types": tipos,
        "https://empresa-exemplo.com.br/wp-json/wp/v2/vagas?per_page=100&page=1":
            itens,
    })
    resultado = coletar_site_proprio(cliente, BASE, "Empresa Exemplo")
    assert [v.title for v in resultado.vagas] == ["Desenvolvedor C"]
    assert resultado.completa is True
    assert resultado.vagas[0].external_id == "7"
    assert resultado.vagas[0].published_at is not None


def test_listagem_marcadores_variantes():
    for marcador in ("Oportunidades que transformam carreiras",
                     "O que estamos contratando",
                     "Nossas oportunidades"):
        html = f"<h2>{marcador}</h2><h3>Desenvolvedor Full Stack</h3>"
        vagas = extrair_listagem_titulos(html, BASE, "Empresa Exemplo")
        assert [v.title for v in vagas] == ["Desenvolvedor Full Stack"]


def test_discovery_ats_externo_nao_vira_site_proprio():
    carreiras = """
    <h2>Nossas oportunidades</h2>
    <h3>Analista de Implantacao Pleno</h3>
    <a href="https://carreiras-exemplo.rhgestor.com.br/vagas/1">
      Analista de Implantacao Pleno</a>
    """
    url = "https://empresa-exemplo.com.br/carreiras"
    cliente = ClienteFalso({url: carreiras})
    emp = descobrir(cliente, "Empresa Exemplo", url)
    assert emp.platform == "rhgestor"
    assert emp.status == "covered"
    assert emp.covered_by_tracker is True


# --- Regressao revisao PR #74: bloqueio, paginacao WP, falha de sitemap ---

import json as _json

import pytest

from job_crawler.http_client import BlockedError, FalhaTemporaria

WP = '<link rel="stylesheet" href="/wp-content/themes/x.css">'
TIPOS = '{"vagas": {"rest_base": "vagas"}}'
URL_TIPOS = "https://empresa-exemplo.com.br/wp-json/wp/v2/types"


def _url_wp(pagina):
    return ("https://empresa-exemplo.com.br/wp-json/wp/v2/vagas"
            f"?per_page=100&page={pagina}")


def _itens(inicio, qtd):
    return _json.dumps([{
        "id": i,
        "link": f"https://empresa-exemplo.com.br/vagas/cargo-{i}/",
        "date_gmt": "2026-12-10T12:00:00",
        "title": {"rendered": f"Desenvolvedor {i}"},
    } for i in range(inicio, inicio + qtd)])


class ClienteQueFalha(ClienteFalso):
    """ClienteFalso que levanta excecao nas URLs marcadas."""

    def __init__(self, paginas, falhas):
        super().__init__(paginas)
        self.falhas = falhas  # url -> excecao

    def get(self, url):
        if url in self.falhas:
            self.chamadas.append(url)
            raise self.falhas[url]
        return super().get(url)


def test_wp_rest_bloqueio_propaga_e_nao_sonda_mais():
    cliente = ClienteQueFalha(
        {BASE: WP},
        {URL_TIPOS: BlockedError("captcha", motivo="captcha")})
    with pytest.raises(BlockedError):
        coletar_site_proprio(cliente, BASE, "Empresa Exemplo")
    # Nenhum endpoint sondado depois do bloqueio (nem sitemap).
    assert cliente.chamadas == [BASE, URL_TIPOS]


def test_wp_rest_falha_temporaria_propaga():
    cliente = ClienteQueFalha(
        {BASE: WP, URL_TIPOS: TIPOS},
        {_url_wp(1): FalhaTemporaria("429", motivo="http_429",
                                     retry_after=60)})
    with pytest.raises(FalhaTemporaria):
        coletar_site_proprio(cliente, BASE, "Empresa Exemplo")
    assert cliente.chamadas == [BASE, URL_TIPOS, _url_wp(1)]


def test_wp_rest_timeout_na_pagina_seguinte_propaga():
    # Timeout do PoliteClient e FalhaTemporaria: mesmo no meio da
    # paginacao, propaga para reagendamento (nao vira parcial silencioso).
    cliente = ClienteQueFalha(
        {BASE: WP, URL_TIPOS: TIPOS, _url_wp(1): _itens(1, 100)},
        {_url_wp(2): FalhaTemporaria("timeout", motivo="rede")})
    with pytest.raises(FalhaTemporaria):
        coletar_site_proprio(cliente, BASE, "Empresa Exemplo")


def test_wp_rest_paginacao_acima_de_100():
    cliente = ClienteFalso({
        BASE: WP, URL_TIPOS: TIPOS,
        _url_wp(1): _itens(1, 100),
        _url_wp(2): _itens(101, 37),
    })
    resultado = coletar_site_proprio(cliente, BASE, "Empresa Exemplo")
    assert len(resultado.vagas) == 137
    assert resultado.completa is True


def test_wp_rest_teto_de_paginas_sem_termino_e_parcial():
    paginas = {BASE: WP, URL_TIPOS: TIPOS}
    for pagina in range(1, 11):
        paginas[_url_wp(pagina)] = _itens((pagina - 1) * 100 + 1, 100)
    cliente = ClienteFalso(paginas)
    resultado = coletar_site_proprio(cliente, BASE, "Empresa Exemplo")
    assert len(resultado.vagas) == 1000
    assert resultado.completa is False
    assert "teto" in resultado.motivo


def test_wp_rest_falha_tecnica_no_meio_e_parcial():
    cliente = ClienteQueFalha(
        {BASE: WP, URL_TIPOS: TIPOS, _url_wp(1): _itens(1, 100)},
        {_url_wp(2): ConnectionError("reset")})
    resultado = coletar_site_proprio(cliente, BASE, "Empresa Exemplo")
    assert len(resultado.vagas) == 100
    assert resultado.completa is False


def test_sitemap_ausente_e_completa_vazia():
    cliente = ClienteFalso({BASE: "<h1>Carreiras</h1>"})
    resultado = coletar_site_proprio(cliente, BASE, "Empresa Exemplo")
    assert resultado.vagas == []
    assert resultado.completa is True


def test_sitemap_falha_tecnica_e_parcial_nao_completa():
    url_sitemap = "https://empresa-exemplo.com.br/sitemap.xml"
    cliente = ClienteQueFalha(
        {BASE: "<h1>Carreiras</h1>"},
        {url_sitemap: ConnectionError("timeout")})
    resultado = coletar_site_proprio(cliente, BASE, "Empresa Exemplo")
    assert resultado.vagas == []
    assert resultado.completa is False
    assert "ausencia" in resultado.motivo


def test_sitemap_http_500_e_parcial():
    class Cliente500(ClienteFalso):
        def get(self, url):
            if url.endswith("/sitemap.xml"):
                self.chamadas.append(url)
                return 500, url, "erro"
            return super().get(url)

    cliente = Cliente500({BASE: "<h1>Carreiras</h1>"})
    resultado = coletar_site_proprio(cliente, BASE, "Empresa Exemplo")
    assert resultado.vagas == []
    assert resultado.completa is False


# --- Regressao residual PR #74: falha tecnica no WP nao vira completa
# --- via fallback. Cenario: 3 vagas ativas, sitemap so enxerga 1; se a
# --- coleta fosse completa, as outras 2 fechariam por ausencia.

URL_SITEMAP = "https://empresa-exemplo.com.br/sitemap.xml"
SITEMAP_1_VAGA = (
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">'
    "<url><loc>https://empresa-exemplo.com.br/vagas/"
    "desenvolvedor-full-stack-pleno/</loc></url></urlset>")


def test_wp_timeout_primeira_pagina_sitemap_subconjunto_e_parcial():
    cliente = ClienteQueFalha(
        {BASE: WP, URL_TIPOS: TIPOS, URL_SITEMAP: SITEMAP_1_VAGA},
        {_url_wp(1): TimeoutError("timeout")})
    resultado = coletar_site_proprio(cliente, BASE, "Empresa Exemplo")
    # Vaga do fallback preservada, mas coleta parcial: ausencia das
    # outras vagas nao pode fechar nada.
    assert [v.title for v in resultado.vagas] == [
        "Desenvolvedor full stack pleno"]
    assert resultado.completa is False
    assert "wp-json" in resultado.motivo
    assert "ausencia" in resultado.motivo


def test_wp_falha_tecnica_types_sitemap_com_vagas_e_parcial():
    cliente = ClienteQueFalha(
        {BASE: WP, URL_SITEMAP: SITEMAP_1_VAGA},
        {URL_TIPOS: ConnectionError("reset")})
    resultado = coletar_site_proprio(cliente, BASE, "Empresa Exemplo")
    assert len(resultado.vagas) == 1
    assert resultado.completa is False
    assert "wp-json" in resultado.motivo


def test_wp_types_http_500_sitemap_com_vagas_e_parcial():
    class Cliente500Types(ClienteFalso):
        def get(self, url):
            if url == URL_TIPOS:
                self.chamadas.append(url)
                return 500, url, "erro"
            return super().get(url)

    cliente = Cliente500Types({BASE: WP, URL_SITEMAP: SITEMAP_1_VAGA})
    resultado = coletar_site_proprio(cliente, BASE, "Empresa Exemplo")
    assert len(resultado.vagas) == 1
    assert resultado.completa is False


def test_wp_primeira_pagina_http_500_sitemap_com_vagas_e_parcial():
    class Cliente500Pagina(ClienteFalso):
        def get(self, url):
            if url == _url_wp(1):
                self.chamadas.append(url)
                return 500, url, "erro"
            return super().get(url)

    cliente = Cliente500Pagina(
        {BASE: WP, URL_TIPOS: TIPOS, URL_SITEMAP: SITEMAP_1_VAGA})
    resultado = coletar_site_proprio(cliente, BASE, "Empresa Exemplo")
    assert len(resultado.vagas) == 1
    assert resultado.completa is False


def test_wp_types_404_ausencia_legitima_sitemap_completa():
    # wp-json nao exposto (404 em /types) e ausencia legitima: nao
    # contamina o fallback, que pode fechar a coleta como completa.
    cliente = ClienteFalso({BASE: WP, URL_SITEMAP: SITEMAP_1_VAGA})
    resultado = coletar_site_proprio(cliente, BASE, "Empresa Exemplo")
    assert len(resultado.vagas) == 1
    assert resultado.completa is True


def test_data_antiga_so_nos_metadados_do_detalhe():
    """Listagem sem data + detalhe com article:published_time antigo:
    a vaga sai com a data real antiga, nao sem data nem como recente."""
    listagem = """
    <h2>Vagas abertas</h2>
    <a href="/trabalhe-conosco/vagas/desenvolvedor-front-end">
      <h3>Desenvolvedor Front-end</h3><span>Remoto</span></a>
    <a href="/trabalhe-conosco/vagas/analista-de-dados">
      <h3>Analista de Dados</h3><span>Remoto</span></a>
    """
    detalhe_antigo = """
    <html><head>
    <meta property="article:published_time"
          content="2025-01-26T18:14:33.000Z">
    </head><body><h1>Desenvolvedor Front-end</h1></body></html>
    """
    detalhe_jsonld = """
    <html><head><script type="application/ld+json">
    {"@type":"JobPosting","title":"Analista de Dados",
     "datePosted":"2026-12-18T12:00:00Z"}
    </script></head><body><h1>Analista de Dados</h1></body></html>
    """
    cliente = ClienteFalso({
        BASE: listagem,
        "https://empresa-exemplo.com.br/trabalhe-conosco/vagas/"
        "desenvolvedor-front-end": detalhe_antigo,
        "https://empresa-exemplo.com.br/trabalhe-conosco/vagas/"
        "analista-de-dados": detalhe_jsonld,
    })
    resultado = coletar_site_proprio(cliente, BASE, "Empresa Exemplo")
    por_titulo = {v.title: v for v in resultado.vagas}
    antiga = por_titulo["Desenvolvedor Front-end"]
    assert antiga.published_at is not None
    assert antiga.published_at.year == 2025
    assert antiga.published_at.month == 1
    recente = por_titulo["Analista de Dados"]
    assert recente.published_at is not None
    assert recente.published_at.year == 2026


def test_sem_data_no_detalhe_continua_sem_data():
    listagem = """
    <h2>Vagas abertas</h2>
    <a href="/trabalhe-conosco/vagas/desenvolvedor-backend">
      <h3>Desenvolvedor Backend</h3><span>Remoto</span></a>
    """
    cliente = ClienteFalso({
        BASE: listagem,
        "https://empresa-exemplo.com.br/trabalhe-conosco/vagas/"
        "desenvolvedor-backend": "<h1>Desenvolvedor Backend</h1>",
    })
    resultado = coletar_site_proprio(cliente, BASE, "Empresa Exemplo")
    assert resultado.vagas[0].published_at is None


# --- cache de datas do detalhe ---------------------------------------------

_DET = "https://empresa-exemplo.com.br/trabalhe-conosco/vagas/"
_LISTA_DUAS = """
<h2>Vagas abertas</h2>
<a href="/trabalhe-conosco/vagas/desenvolvedor-front-end">
  <h3>Desenvolvedor Front-end</h3><span>Remoto</span></a>
<a href="/trabalhe-conosco/vagas/analista-de-dados">
  <h3>Analista de Dados</h3><span>Remoto</span></a>
"""
_DETALHE_COM_DATA = """<html><head><script type="application/ld+json">
{"@type":"JobPosting","datePosted":"2026-12-18T12:00:00Z"}
</script></head><body><h1>x</h1></body></html>"""


def _detalhes(cliente):
    return [u for u in cliente.chamadas if u.startswith(_DET)]


def test_cache_data_conhecida_nao_baixa_detalhe_de_novo():
    from datetime import datetime, timezone
    data = datetime(2026, 12, 1, tzinfo=timezone.utc)
    cliente = ClienteFalso({BASE: _LISTA_DUAS,
                            _DET + "analista-de-dados": _DETALHE_COM_DATA})
    cache = {_DET + "desenvolvedor-front-end": (data, None)}
    resultado = coletar_site_proprio(cliente, BASE, "Empresa Exemplo",
                                     datas_conhecidas=cache)
    por_titulo = {v.title: v for v in resultado.vagas}
    assert por_titulo["Desenvolvedor Front-end"].published_at == data
    # So o detalhe sem cache foi baixado.
    assert _detalhes(cliente) == [_DET + "analista-de-dados"]
    # E so a verificacao nova volta para gravar no cache.
    assert [u for u, _ in resultado.datas_verificadas] == \
        [_DET + "analista-de-dados"]


def test_cache_sem_data_recente_nao_rele_e_vencido_rele():
    from datetime import datetime, timedelta, timezone
    agora = datetime.now(timezone.utc)
    cliente = ClienteFalso({BASE: _LISTA_DUAS})
    cache = {
        _DET + "desenvolvedor-front-end": (None, agora - timedelta(days=2)),
        _DET + "analista-de-dados": (None, agora - timedelta(days=60)),
    }
    resultado = coletar_site_proprio(cliente, BASE, "Empresa Exemplo",
                                     datas_conhecidas=cache)
    assert _detalhes(cliente) == [_DET + "analista-de-dados"]
    assert all(v.published_at is None for v in resultado.vagas)


def test_falha_do_detalhe_nao_entra_no_cache():
    cliente = ClienteFalso({BASE: _LISTA_DUAS})  # detalhes 404
    resultado = coletar_site_proprio(cliente, BASE, "Empresa Exemplo")
    assert resultado.datas_verificadas == ()
    assert all(v.published_at is None for v in resultado.vagas)


def test_sem_data_lida_entra_no_cache_como_none():
    cliente = ClienteFalso({BASE: _LISTA_DUAS,
                            _DET + "desenvolvedor-front-end": "<h1>x</h1>",
                            _DET + "analista-de-dados": _DETALHE_COM_DATA})
    resultado = coletar_site_proprio(cliente, BASE, "Empresa Exemplo")
    datas = dict(resultado.datas_verificadas)
    assert datas[_DET + "desenvolvedor-front-end"] is None
    assert datas[_DET + "analista-de-dados"].year == 2026


def test_teto_de_detalhes_por_rodada(monkeypatch):
    from job_crawler import adapters_site
    monkeypatch.setattr(adapters_site, "MAX_DETALHES_DATA_POR_RODADA", 1)
    cliente = ClienteFalso({BASE: _LISTA_DUAS})
    coletar_site_proprio(cliente, BASE, "Empresa Exemplo")
    assert len(_detalhes(cliente)) == 1
