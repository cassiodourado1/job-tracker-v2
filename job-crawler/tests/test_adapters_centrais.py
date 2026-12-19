"""Testes fontes centrais BR (APinfo, GeekHunter, GitHub, ProgramaThor)
e do post_form/charset-meta do PoliteClient. Fixtures sinteticas."""
import ipaddress
import socket
from datetime import datetime, timezone

import httpx
import pytest

from job_crawler.adapters_centrais import (
    coletar_apinfo, coletar_geekhunter, coletar_github_vagas,
    coletar_programathor, form_paginacao_apinfo, parse_apinfo,
    parse_geekhunter, parse_github_vagas, parse_programathor,
    total_paginas_apinfo)
from job_crawler.discovery import detectar_plataforma
from job_crawler.http_client import BlockedError, PoliteClient

# ------------------------------------------------------------------- APinfo
def _bloco_apinfo(codigo, titulo, empresa="Empresa Exemplo",
                  local="Home Office - HO", data="19/12/26"):
    letras = "".join(f'<span class="highlight"></span>{c}' for c in titulo)
    return f"""
    <div class="box-vagas linha pd">
      <div class="info-data">{local} - {data}</div>
      <div class="cargo m-tb"><span>{letras}</span></div>
      <div class="texto"><p>Descricao sintetica da vaga {codigo}.</p>
        <p><strong>Empresa .....:</strong> {empresa}<BR>
        <strong>Codigo .......:</strong> {codigo}
        <a href="https://www.apinfo.com/apinfo/inc/enviecv.cfm?codvaga={codigo}&pkey=TOKEN">Envie</a></p>
      </div>
    </div>"""


HTML_APINFO = (
    _bloco_apinfo("111", "Desenvolvedor Front-end")
    + _bloco_apinfo("222", "Analista de Sistemas", local="Sao Paulo - SP")
    + _bloco_apinfo("111", "Duplicada")
    + '<form METHOD="POST" ACTION="list4.cfm">'
      '<input type="hidden" name="pkey" value="abc">'
      '<input type="hidden" name="tcv" value="861">'
      '<input type="text" name="pag" value="2"></form>'
      "<p>Pagina 1 de 108</p>")


def test_parse_apinfo():
    vagas = parse_apinfo(HTML_APINFO)
    assert [v.external_id for v in vagas] == ["111", "222"]  # dedupe
    assert vagas[0].title == "Desenvolvedor Front-end"
    assert vagas[0].company == "Empresa Exemplo"
    assert vagas[0].work_model == "remoto"
    assert vagas[0].published_at == datetime(2026, 12, 19,
                                             tzinfo=timezone.utc)
    assert vagas[0].url.endswith("enviecv.cfm?codvaga=111")
    assert "pkey" not in vagas[0].url
    assert "Descricao sintetica" in vagas[0].description
    assert "Empresa" not in vagas[0].description
    assert vagas[1].location == "Sao Paulo - SP"
    assert vagas[1].source == "crawler:apinfo"


def test_apinfo_form_e_total():
    assert form_paginacao_apinfo(HTML_APINFO)["pkey"] == "abc"
    assert total_paginas_apinfo(HTML_APINFO) == 108
    assert form_paginacao_apinfo("<html></html>") is None


class _ClienteAPinfo:
    """GET pagina 1; POST devolve pagina nova ate a 3, depois vazia."""
    def __init__(self):
        self.posts = []

    def get(self, url):
        return 200, url, HTML_APINFO

    def post_form(self, url, dados):
        self.posts.append(dados)
        pag = int(dados["pag"])
        if pag > 3:
            return 200, url, "<html>sem vagas</html>"
        return 200, url, _bloco_apinfo(str(100 + pag), f"Vaga Pag {pag}")


def test_coletar_apinfo_pagina_e_para():
    cliente = _ClienteAPinfo()
    resultado = coletar_apinfo(
        cliente, "https://www.apinfo.com/apinfo/inc/list4.cfm")
    assert [v.external_id for v in resultado.vagas] == [
        "111", "222", "102", "103"]
    # Pagina 4 veio sem cards antes do fim conhecido (108): nao e fim;
    # a rodada para nela para tentar de novo.
    assert resultado.completa is False
    assert resultado.proxima_pagina == 4
    assert [p["pag"] for p in cliente.posts] == ["2", "3", "4"]
    assert all(p["pkey"] == "abc" for p in cliente.posts)


def test_coletar_apinfo_teto_parcial():
    class Cliente:
        def get(self, url):
            return 200, url, HTML_APINFO

        def post_form(self, url, dados):
            return 200, url, _bloco_apinfo(
                f"9{dados['pag']}", "Vaga Sintetica")

    resultado = coletar_apinfo(
        Cliente(), "https://www.apinfo.com/apinfo/inc/list4.cfm")
    assert resultado.completa is False
    assert "rodada de 20 paginas" in resultado.motivo
    assert resultado.proxima_pagina == 21
    assert len(resultado.vagas) == 2 + 19


# --------------------------------------------------------------- GeekHunter
def _card_geek(slug, titulo, idade="2 dias", empresa_slug="empresa-exemplo",
               verbo="Publicada", nivel="Pleno"):
    # Formato real: 1a idade cola no resto do atributo id, titulo no
    # h3>a, idade repetida, nivel opcional, regime, local.
    nivel_html = f"<p>{nivel}</p>" if nivel else ""
    return f"""
    <li id="job-{slug}" class="css-x"><article>
      <p>{verbo} ha {idade}</p>
      <h3><a href="https://www.geekhunter.com/pt/{empresa_slug}/jobs/{slug}">{titulo}</a></h3>
      <p>{verbo} ha {idade}</p>
      {nivel_html}<p>Remoto</p><p>Brasil</p>
      <p>Tarefas e Responsabilidades</p><p>Descricao sintetica.</p>
      <p>Requisitos</p><p>Python</p>
    </article></li>"""


def test_parse_geekhunter():
    agora = datetime(2026, 12, 19, 12, tzinfo=timezone.utc)
    html = (_card_geek("dev-python-1", "Dev Python")
            + _card_geek("dev-python-1", "Duplicada")
            + _card_geek("dev-web-2", "Dev Web", idade="14 horas",
                         empresa_slug="confidential", verbo="Atualizada",
                         nivel=None))
    vagas = parse_geekhunter(html, agora=agora)
    assert [v.external_id for v in vagas] == ["dev-python-1", "dev-web-2"]
    assert vagas[1].title == "Dev Web"
    assert vagas[1].seniority is None
    assert vagas[1].work_model == "remoto"
    assert vagas[0].title == "Dev Python"
    assert vagas[0].company == "empresa-exemplo"
    assert vagas[0].seniority == "Pleno"
    assert vagas[0].work_model == "remoto"
    assert vagas[0].location == "Brasil"
    # idade relativa da fonte subtraida do instante da coleta
    # Cortada para o dia (UTC): a data nao desliza com as horas
    assert vagas[0].published_at == datetime(2026, 12, 17,
                                             tzinfo=timezone.utc)
    assert vagas[1].company == "Confidencial"
    # "Atualizada" nao e publicacao: data desconhecida, nunca inventada
    assert vagas[1].published_at is None


def test_coletar_geekhunter_pagina_curta_nao_e_fim():
    class Cliente:
        def __init__(self):
            self.urls = []

        def get(self, url):
            self.urls.append(url)
            n = url.rsplit("page=", 1)[-1] if "page=" in url else "1"
            return 200, url, _card_geek(f"dev-{n}", "Dev")

    cliente = Cliente()
    resultado = coletar_geekhunter(cliente,
                                   "https://www.geekhunter.com/pt/vagas")
    # Sem marcador de fim confiavel no HTML: nunca completa
    assert resultado.completa is False
    assert resultado.proxima_pagina == 5
    assert cliente.urls[0] == "https://www.geekhunter.com/pt/vagas"
    assert cliente.urls[1:] == [
        f"https://www.geekhunter.com/pt/vagas?page={p}" for p in (2, 3, 4)]


# ------------------------------------------------------------------- GitHub
PAYLOAD_GITHUB = [
    {"number": 10, "state": "open",
     "title": "[Remoto] Desenvolvedor Front-end na Empresa Exemplo",
     "html_url": "https://github.com/frontendbr/vagas/issues/10",
     "created_at": "2026-12-18T10:00:00Z", "body": "Descricao sintetica",
     "labels": [{"name": "Pleno"}, {"name": "CLT"}, {"name": "Remoto"}]},
    {"number": 11, "state": "open", "title": "PR nao e vaga",
     "html_url": "https://github.com/frontendbr/vagas/pull/11",
     "created_at": "2026-12-18T10:00:00Z", "body": "",
     "labels": [], "pull_request": {"url": "x"}},
    {"number": 10, "state": "open", "title": "Duplicada",
     "html_url": "https://github.com/frontendbr/vagas/issues/10",
     "created_at": "2026-12-18T10:00:00Z", "body": "", "labels": []},
    {"number": 9, "state": "closed", "title": "Fechada",
     "html_url": "https://github.com/frontendbr/vagas/issues/9",
     "created_at": "2026-12-01T10:00:00Z", "body": "", "labels": []},
]


def test_parse_github_vagas():
    vagas = parse_github_vagas(PAYLOAD_GITHUB, "GitHub FrontendBR",
                               "frontendbr/vagas")
    assert len(vagas) == 1  # PR, duplicada e fechada fora
    vaga = vagas[0]
    assert vaga.external_id == "frontendbr/vagas#10"
    assert vaga.title == "Desenvolvedor Front-end na Empresa Exemplo"
    assert vaga.company == "Empresa Exemplo"
    assert vaga.location == "Remoto"
    assert vaga.work_model == "remoto"
    assert vaga.contract_type == "CLT"
    assert vaga.seniority == "Pleno"
    assert vaga.published_at == datetime(2026, 12, 18, 10,
                                         tzinfo=timezone.utc)
    assert vaga.source == "crawler:github-vagas"


def test_parse_github_vagas_velrino():
    payload = [{"number": 42, "state": "open",
                "title": "[Empresa Exemplo] Desenvolvedor Front-End "
                         "S\u00eanior \u2014 Brazil / Remote",
                "html_url": "https://github.com/velrino/jobs/issues/42",
                "created_at": "2026-12-15T10:00:00Z",
                "body": "Descricao sintetica", "labels": []}]
    vagas = parse_github_vagas(payload, "GitHub Velrino Jobs",
                               "velrino/jobs")
    assert len(vagas) == 1
    vaga = vagas[0]
    assert vaga.company == "Empresa Exemplo"
    assert vaga.title == "Desenvolvedor Front-End S\u00eanior"
    assert vaga.location == "Brazil / Remote"
    assert vaga.work_model == "remoto"
    assert vaga.external_id == "velrino/jobs#42"
    assert vaga.published_at == datetime(2026, 12, 15, 10,
                                         tzinfo=timezone.utc)


def test_coletar_github_vagas_api():
    import json

    class Cliente:
        def __init__(self):
            self.urls = []

        def get(self, url):
            self.urls.append(url)
            return 200, url, json.dumps(PAYLOAD_GITHUB)

    cliente = Cliente()
    resultado = coletar_github_vagas(
        cliente, "https://github.com/frontendbr/vagas",
        "GitHub FrontendBR")
    assert resultado.completa is True
    assert len(resultado.vagas) == 1
    assert cliente.urls == [
        "https://api.github.com/repos/frontendbr/vagas/issues"
        "?state=open&per_page=100&page=1"]


# ------------------------------------------------------------- ProgramaThor
def _card_thor(ident, titulo, externa=False):
    selo = "<span><b>VAGA EXTERNA</b></span>" if externa else ""
    return f"""
    <div class="cell-list"><a href="/jobs/{ident}-vaga-exemplo">
      <div class="cell-list-content">{selo}
      <h3 class="text-24">{titulo}</h3>
      <div class='cell-list-content-icon'><span>Empresa Exemplo</span>
      <span>Remoto</span><span>Startup</span><span>Senior</span>
      <span>PJ</span></div>
      <div><span class='tag-list background-gray'>Python</span></div>
      </div></a></div>"""


def test_parse_programathor_filtra_externa():
    html = (_card_thor("301", "Dev Back-end")
            + _card_thor("302", "Dev Internacional", externa=True)
            + _card_thor("301", "Duplicada"))
    vagas = parse_programathor(html)
    assert [v.external_id for v in vagas] == ["301"]
    assert vagas[0].company == "Empresa Exemplo"
    assert vagas[0].work_model == "remoto"
    assert vagas[0].contract_type == "PJ"
    assert vagas[0].published_at is None  # listagem nao expoe data
    assert vagas[0].url == "https://programathor.com.br/jobs/301-vaga-exemplo"


def test_coletar_programathor_sem_proxima_completa():
    class Cliente:
        def get(self, url):
            return 200, url, _card_thor("301", "Dev Back-end")

    resultado = coletar_programathor(
        Cliente(), "https://programathor.com.br/jobs-city/remoto")
    assert resultado.completa is True
    assert len(resultado.vagas) == 1


# ------------------------------------------------------- discovery / hosts
def test_discovery_fontes_centrais():
    assert detectar_plataforma(
        "https://www.apinfo.com/apinfo/inc/list4.cfm") == ("apinfo", False)
    assert detectar_plataforma(
        "https://www.geekhunter.com/pt/vagas") == ("geekhunter", False)
    assert detectar_plataforma(
        "https://programathor.com.br/jobs-city/remoto"
    ) == ("programathor", False)
    assert detectar_plataforma(
        "https://github.com/frontendbr/vagas") == ("github-vagas", False)
    assert detectar_plataforma(
        "https://github.com/backend-br/vagas") == ("github-vagas", False)
    assert detectar_plataforma(
        "https://github.com/velrino/jobs") == ("github-vagas", False)


def test_host_invalido_recusado():
    class Cliente:
        def get(self, url):
            raise AssertionError("nao deveria requisitar")

    with pytest.raises(ValueError):
        coletar_apinfo(Cliente(), "https://exemplo.example/list4.cfm")
    with pytest.raises(ValueError):
        coletar_github_vagas(Cliente(), "https://github.com/so-um-segmento")


# ------------------------------------------- PoliteClient post_form/charset
@pytest.fixture(autouse=True)
def _dns_sem_rede(monkeypatch):
    def fake_getaddrinfo(host, port, *args, **kwargs):
        nome = str(host).rstrip(".").lower()
        try:
            ipaddress.ip_address(nome)
            ips = [nome]
        except ValueError:
            ips = ["93.184.216.34"]
        return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", (ip, port or 0))
                for ip in ips]

    monkeypatch.setattr(
        "job_crawler.http_client.socket.getaddrinfo", fake_getaddrinfo)


def _cliente_handler(handler):
    return PoliteClient(delay=0, transport=httpx.MockTransport(handler))


def test_post_form_envia_campos_e_respeita_robots():
    vistos = []

    def handler(request):
        vistos.append((request.method, request.url.path,
                       request.content.decode()))
        if request.url.path == "/robots.txt":
            return httpx.Response(404, text="")
        return httpx.Response(200, text="pagina 2")

    client = _cliente_handler(handler)
    status, _final, texto = client.post_form(
        "https://empresa-exemplo.example/list4.cfm",
        {"pkey": "abc", "pag": "2"})
    assert (status, texto) == (200, "pagina 2")
    assert ("POST", "/list4.cfm", "pkey=abc&pag=2") in vistos


def test_post_form_403_e_bloqueio():
    def handler(request):
        if request.url.path == "/robots.txt":
            return httpx.Response(404, text="")
        return httpx.Response(403, text="proibido")

    with pytest.raises(BlockedError):
        _cliente_handler(handler).post_form(
            "https://empresa-exemplo.example/list4.cfm", {"pag": "2"})


def test_post_form_redirect_303_vira_get():
    vistos = []

    def handler(request):
        vistos.append((request.method, request.url.path))
        if request.url.path == "/robots.txt":
            return httpx.Response(404, text="")
        if request.url.path == "/list4.cfm":
            return httpx.Response(303, headers={"Location": "/resultado"})
        return httpx.Response(200, text="ok")

    status, _final, texto = _cliente_handler(handler).post_form(
        "https://empresa-exemplo.example/list4.cfm", {"pag": "2"})
    assert (status, texto) == (200, "ok")
    assert vistos[-2:] == [("POST", "/list4.cfm"), ("GET", "/resultado")]


def test_charset_so_no_meta_e_respeitado():
    corpo = ('<html><head><meta charset="iso-8859-1"></head>'
             "<body>vaga remota ção</body></html>").encode("iso-8859-1")

    def handler(request):
        if request.url.path == "/robots.txt":
            return httpx.Response(404, text="")
        return httpx.Response(200, content=corpo,
                              headers={"content-type": "text/html"})

    texto = _cliente_handler(handler).get(
        "https://empresa-exemplo.example/vagas")[2]
    assert "vaga remota ção" in texto
