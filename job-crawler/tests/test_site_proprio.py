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
        "https://empresa-exemplo.com.br/wp-json/wp/v2/vagas?per_page=100":
            itens,
    })
    resultado = coletar_site_proprio(cliente, BASE, "Empresa Exemplo")
    assert [v.title for v in resultado.vagas] == ["Desenvolvedor C"]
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
