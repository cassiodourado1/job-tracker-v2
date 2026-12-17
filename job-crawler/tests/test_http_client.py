"""Regressao P0: corpo >800 KB nao pode ser truncado em silencio.

Antes: `r.text[:800_000]` cortava JSON/HTML no meio -> json.loads quebrava
ou a coleta vinha parcial sem erro. Agora: corpo inteiro ate o limite
configuravel (bytes), acima dele ResponseTooLargeError explicito.
Sem rede: httpx.MockTransport com fixtures sinteticas.

Regressao SSRF: hostname passa por DNS (socket.getaddrinfo mockado,
nunca rede real) e redirect e manual validando cada Location -- alvo
privado/metadados nunca vira requisicao, nem via robots.txt.
"""
import gzip
import ipaddress
import json
import socket

import httpx
import pytest

from job_crawler.discovery import descobrir
from job_crawler.extractors import extrair_jsonld
from job_crawler.http_client import (MAX_RESPONSE_BYTES_PADRAO, BlockedError,
                                     FalhaTemporaria,
                                     PoliteClient, ResponseTooLargeError)

BASE = "https://empresa-exemplo.example"
IP_PUBLICO = "93.184.216.34"  # IP publico sintetico p/ o DNS mockado


def _instalar_dns(monkeypatch, mapa=None):
    """Mock de socket.getaddrinfo: sem rede, deterministico.

    mapa: host -> lista de IPs, ou excecao p/ simular falha de DNS.
    Literal IP resolve para ele mesmo; o resto, p/ IP_PUBLICO.
    """
    mapa = mapa or {}

    def fake_getaddrinfo(host, port, *args, **kwargs):
        nome = str(host).rstrip(".").lower()
        if nome in mapa:
            ips = mapa[nome]
            if isinstance(ips, Exception):
                raise ips
        else:
            try:
                ipaddress.ip_address(nome)
                ips = [nome]
            except ValueError:
                ips = [IP_PUBLICO]
        infos = []
        for ip in ips:
            if ipaddress.ip_address(ip).version == 6:
                infos.append((socket.AF_INET6, socket.SOCK_STREAM, 6, "",
                              (ip, port or 0, 0, 0)))
            else:
                infos.append((socket.AF_INET, socket.SOCK_STREAM, 6, "",
                              (ip, port or 0)))
        return infos

    monkeypatch.setattr(
        "job_crawler.http_client.socket.getaddrinfo", fake_getaddrinfo)


@pytest.fixture(autouse=True)
def _dns_sem_rede(monkeypatch):
    # Todo teste deste arquivo roda com DNS mockado publico; testes de
    # SSRF reinstalam o mock com o mapa que querem provar.
    _instalar_dns(monkeypatch)


def _cliente_handler(handler, **kw):
    kw.setdefault("delay", 0)
    return PoliteClient(transport=httpx.MockTransport(handler), **kw)


def _cliente(rotas, **kw):
    """rotas: path -> httpx.Response ou callable(request) -> Response."""
    def handler(request):
        rota = rotas.get(request.url.path)
        if rota is None:
            return httpx.Response(404, text="nao encontrado")
        return rota(request) if callable(rota) else rota
    kw.setdefault("delay", 0)
    return PoliteClient(transport=httpx.MockTransport(handler), **kw)


def test_json_acima_de_800kb_chega_inteiro_e_parseia():
    # Ultima vaga fica depois do antigo corte de 800_000 caracteres.
    vagas = [{"id": i, "title": f"Dev {i}", "descricao": "x" * 2000}
             for i in range(600)]
    corpo = json.dumps({"data": vagas})
    assert len(corpo) > 800_000
    client = _cliente({"/vagas.json": httpx.Response(
        200, text=corpo, headers={"content-type": "application/json"})})
    status, _final, texto = client.get(f"{BASE}/vagas.json")
    assert status == 200
    assert texto == corpo
    assert json.loads(texto)["data"][-1]["title"] == "Dev 599"


def test_html_acima_de_800kb_preserva_jsonld_no_fim():
    enchimento = "<!-- " + "x" * 900_000 + " -->"
    html = (f"<html><body>{enchimento}"
            '<script type="application/ld+json">'
            '{"@type":"JobPosting","title":"Dev Remoto",'
            '"url":"https://empresa-exemplo.example/vaga/1"}'
            "</script></body></html>")
    assert len(html) > 800_000
    client = _cliente({"/carreiras": httpx.Response(
        200, text=html, headers={"content-type": "text/html"})})
    _status, final, texto = client.get(f"{BASE}/carreiras")
    assert texto == html
    vagas = extrair_jsonld(texto, final, "Exemplo")
    assert [v.title for v in vagas] == ["Dev Remoto"]


def test_acima_do_limite_erro_explicito_sem_corpo_parcial():
    client = _cliente({"/grande": httpx.Response(200, text="x" * 1001)},
                      max_response_bytes=1000)
    with pytest.raises(ResponseTooLargeError) as exc:
        client.get(f"{BASE}/grande")
    erro = exc.value
    assert not isinstance(erro, BlockedError)  # limite nosso, nao bloqueio
    assert erro.limite_bytes == 1000
    assert erro.recebidos_bytes >= 1001
    assert "CRAWLER_MAX_RESPONSE_BYTES" in str(erro)
    assert "nao truncado" in str(erro)


def test_exatamente_no_limite_passa():
    client = _cliente({"/ok": httpx.Response(200, text="x" * 1000)},
                      max_response_bytes=1000)
    assert len(client.get(f"{BASE}/ok")[2]) == 1000


def test_sem_content_length_streaming_tambem_respeita_limite():
    # Corpo em pedacos (sem Content-Length confiavel): a contagem e na
    # leitura, nao no header.
    def rota(_request):
        return httpx.Response(200, content=iter([b"x" * 600, b"y" * 600]))
    client = _cliente({"/stream": rota}, max_response_bytes=1000)
    with pytest.raises(ResponseTooLargeError):
        client.get(f"{BASE}/stream")


def test_limite_conta_bytes_decodificados_nao_caracteres():
    # 600 caracteres 'a' acentuado = 1200 bytes em UTF-8.
    corpo = "á" * 600
    client = _cliente({"/acentos": httpx.Response(200, text=corpo)},
                      max_response_bytes=1000)
    with pytest.raises(ResponseTooLargeError):
        client.get(f"{BASE}/acentos")
    client = _cliente({"/acentos": httpx.Response(200, text=corpo)},
                      max_response_bytes=1200)
    assert client.get(f"{BASE}/acentos")[2] == corpo


def test_gzip_conta_tamanho_decodificado():
    bruto = b"x" * 5000
    comprimido = gzip.compress(bruto)
    assert len(comprimido) < 1000  # no fio cabe; decodificado nao
    rota = httpx.Response(200, content=comprimido,
                          headers={"content-encoding": "gzip"})
    client = _cliente({"/gz": rota}, max_response_bytes=1000)
    with pytest.raises(ResponseTooLargeError):
        client.get(f"{BASE}/gz")


def test_charset_do_header_e_respeitado():
    rota = httpx.Response(
        200, content="vaga remota ção".encode("iso-8859-1"),
        headers={"content-type": "text/html; charset=iso-8859-1"})
    client = _cliente({"/latin": rota})
    assert client.get(f"{BASE}/latin")[2] == "vaga remota ção"


def test_limite_configuravel_por_env(monkeypatch):
    rota = {"/ok": httpx.Response(200, text="x" * 500)}
    monkeypatch.setenv("CRAWLER_MAX_RESPONSE_BYTES", "100")
    with pytest.raises(ResponseTooLargeError):
        _cliente(rota).get(f"{BASE}/ok")
    monkeypatch.setenv("CRAWLER_MAX_RESPONSE_BYTES", "1000")
    assert len(_cliente(rota).get(f"{BASE}/ok")[2]) == 500


def test_limite_invalido_falha_na_construcao(monkeypatch):
    monkeypatch.setenv("CRAWLER_MAX_RESPONSE_BYTES", "muito")
    with pytest.raises(ValueError, match="CRAWLER_MAX_RESPONSE_BYTES"):
        _cliente({})
    monkeypatch.delenv("CRAWLER_MAX_RESPONSE_BYTES")
    with pytest.raises(ValueError):
        _cliente({}, max_response_bytes=0)
    with pytest.raises(ValueError):
        _cliente({}, max_response_bytes=-1)


def test_padrao_acima_do_antigo_corte_de_800kb(monkeypatch):
    monkeypatch.delenv("CRAWLER_MAX_RESPONSE_BYTES", raising=False)
    client = _cliente({"/ok": httpx.Response(200, text="x" * 900_000)})
    assert client.max_response_bytes == MAX_RESPONSE_BYTES_PADRAO > 800_000
    assert len(client.get(f"{BASE}/ok")[2]) == 900_000


def test_robots_acima_do_limite_nao_e_truncado_nem_ignorado():
    # Robots cortado poderia esconder um Disallow: erro explicito.
    client = _cliente(
        {"/robots.txt": httpx.Response(200, text="x" * 2000),
         "/carreiras": httpx.Response(200, text="ok")},
        max_response_bytes=1000)
    with pytest.raises(ResponseTooLargeError):
        client.get(f"{BASE}/carreiras")


def test_robots_disallow_e_403_continuam_bloqueando():
    client = _cliente({
        "/robots.txt": httpx.Response(200, text="User-agent: *\nDisallow: /"),
        "/carreiras": httpx.Response(200, text="ok")})
    with pytest.raises(BlockedError):
        client.get(f"{BASE}/carreiras")

    client = _cliente({"/carreiras": httpx.Response(403, text="x" * 5000)},
                      max_response_bytes=1000)
    with pytest.raises(BlockedError):  # status antes de ler o corpo
        client.get(f"{BASE}/carreiras")


def test_discovery_pagina_gigante_vira_failed_sem_derrubar_lote():
    client = _cliente({"/": httpx.Response(200, text="x" * 5000)},
                      max_response_bytes=1000)
    empresa = descobrir(client, "Exemplo", BASE)
    assert empresa.status == "failed"
    assert empresa.careers_url is None  # nenhuma fonte criada a partir disso


# --- SSRF: DNS + redirect manual (sem rede real) ---

def _registrador(rotas):
    """Handler host+path -> Response, registrando (host, path) pedidos."""
    pedidos = []

    def handler(request):
        pedidos.append((request.url.host, request.url.path))
        rota = rotas.get((request.url.host, request.url.path))
        if rota is None:
            return httpx.Response(404, text="nao encontrado")
        return rota(request) if callable(rota) else rota

    return handler, pedidos


def test_redirect_para_metadados_recusado_sem_requisitar_alvo():
    handler, pedidos = _registrador({
        ("empresa-exemplo.example", "/carreiras"): httpx.Response(
            302, headers={
                "Location": "http://169.254.169.254/latest/meta-data/"}),
    })
    client = _cliente_handler(handler)
    with pytest.raises(BlockedError, match="169.254.169.254"):
        client.get(f"{BASE}/carreiras")
    # Nem a pagina nem o robots do alvo foram requisitados.
    assert pedidos == [("empresa-exemplo.example", "/robots.txt"),
                       ("empresa-exemplo.example", "/carreiras")]


def test_hostname_resolvendo_para_privado_recusado_sem_requisicao(monkeypatch):
    _instalar_dns(monkeypatch, {"empresa-exemplo.example": ["10.0.0.5"]})
    handler, pedidos = _registrador({
        ("empresa-exemplo.example", "/carreiras"):
            httpx.Response(200, text="ok")})
    client = _cliente_handler(handler)
    with pytest.raises(BlockedError, match="10.0.0.5"):
        client.get(f"{BASE}/carreiras")
    assert pedidos == []  # nem robots: validacao vem antes de tudo


def test_qualquer_endereco_privado_entre_publicos_recusa(monkeypatch):
    _instalar_dns(monkeypatch, {"empresa-exemplo.example":
                                [IP_PUBLICO, "192.168.0.10"]})
    handler, pedidos = _registrador({})
    with pytest.raises(BlockedError, match="192.168.0.10"):
        _cliente_handler(handler).get(f"{BASE}/carreiras")
    assert pedidos == []


@pytest.mark.parametrize("ip", ["::ffff:10.0.0.1", "::ffff:169.254.169.254",
                                "100.64.0.1", "0.0.0.0", "::1", "fe80::1"])
def test_dns_para_endereco_nao_publico_recusa(monkeypatch, ip):
    # Inclui IPv4-mapped (desembrulhado) e CGNAT (nao e is_private).
    _instalar_dns(monkeypatch, {"empresa-exemplo.example": [ip]})
    handler, pedidos = _registrador({})
    with pytest.raises(BlockedError):
        _cliente_handler(handler).get(f"{BASE}/carreiras")
    assert pedidos == []


def test_falha_de_dns_e_fail_closed(monkeypatch):
    _instalar_dns(monkeypatch, {"empresa-exemplo.example":
                                socket.gaierror("nome nao resolve")})
    handler, pedidos = _registrador({})
    # Fail-closed (nada requisitado), classificado como falha temporaria.
    with pytest.raises(FalhaTemporaria, match="DNS") as exc:
        _cliente_handler(handler).get(f"{BASE}/carreiras")
    assert exc.value.motivo == "dns"
    assert pedidos == []


@pytest.mark.parametrize("url", ["http://127.0.0.1/carreiras",
                                 "http://localhost/carreiras",
                                 "http://[::ffff:10.0.0.1]/carreiras",
                                 "file:///etc/passwd",
                                 "ftp://empresa-exemplo.example/carreiras"])
def test_url_inicial_nao_publica_ou_scheme_invalido_recusa(url):
    handler, pedidos = _registrador({})
    with pytest.raises(BlockedError):
        _cliente_handler(handler).get(url)
    assert pedidos == []


def test_redirect_legitimo_relativo_e_cross_host_funciona():
    handler, pedidos = _registrador({
        ("empresa-exemplo.example", "/antiga"): httpx.Response(
            301, headers={"Location": "/nova"}),
        ("empresa-exemplo.example", "/nova"): httpx.Response(
            302, headers={
                "Location": "https://outra-empresa.example/vagas"}),
        ("outra-empresa.example", "/vagas"):
            httpx.Response(200, text="vagas ok"),
    })
    status, final, texto = _cliente_handler(handler).get(f"{BASE}/antiga")
    assert (status, texto) == (200, "vagas ok")
    assert final == "https://outra-empresa.example/vagas"
    # Robots consultado tambem no host de destino do redirect.
    assert ("outra-empresa.example", "/robots.txt") in pedidos


def test_redirect_para_scheme_invalido_recusado():
    handler, pedidos = _registrador({
        ("empresa-exemplo.example", "/carreiras"): httpx.Response(
            302, headers={"Location": "file:///etc/passwd"}),
    })
    with pytest.raises(BlockedError, match="scheme"):
        _cliente_handler(handler).get(f"{BASE}/carreiras")
    assert pedidos == [("empresa-exemplo.example", "/robots.txt"),
                       ("empresa-exemplo.example", "/carreiras")]


def _cadeia_redirect(saltos):
    """Handler: /r0 -> /r1 -> ... -> /r{saltos} (200)."""
    pedidos = []

    def handler(request):
        pedidos.append(request.url.path)
        if request.url.path == "/robots.txt":
            return httpx.Response(404, text="sem robots")
        n = int(request.url.path.removeprefix("/r"))
        if n < saltos:
            return httpx.Response(302, headers={"Location": f"/r{n + 1}"})
        return httpx.Response(200, text="fim")

    return handler, pedidos


def test_exatamente_cinco_saltos_funciona():
    handler, _pedidos = _cadeia_redirect(5)
    status, final, texto = _cliente_handler(handler).get(f"{BASE}/r0")
    assert (status, texto) == (200, "fim")
    assert final == f"{BASE}/r5"


def test_mais_de_cinco_saltos_e_erro():
    handler, pedidos = _cadeia_redirect(10)
    with pytest.raises(BlockedError, match="redirects demais"):
        _cliente_handler(handler).get(f"{BASE}/r0")
    # Inicial + 5 seguidos; o 6o redirect nao e seguido.
    assert [p for p in pedidos if p != "/robots.txt"] == [
        "/r0", "/r1", "/r2", "/r3", "/r4", "/r5"]


def test_robots_redirecionando_para_privado_recusado_sem_requisitar():
    handler, pedidos = _registrador({
        ("empresa-exemplo.example", "/robots.txt"): httpx.Response(
            302, headers={"Location": "http://169.254.169.254/robots.txt"}),
        ("empresa-exemplo.example", "/carreiras"):
            httpx.Response(200, text="ok"),
    })
    with pytest.raises(BlockedError, match="169.254.169.254"):
        _cliente_handler(handler).get(f"{BASE}/carreiras")
    # Fail-closed: alvo nao requisitado e pagina nao buscada sem robots.
    assert pedidos == [("empresa-exemplo.example", "/robots.txt")]


def test_robots_redirect_legitimo_funciona_sem_recursao():
    handler, pedidos = _registrador({
        ("empresa-exemplo.example", "/robots.txt"): httpx.Response(
            301, headers={"Location": "/robots-novo.txt"}),
        ("empresa-exemplo.example", "/robots-novo.txt"): httpx.Response(
            200, text="User-agent: *\nDisallow: /privado"),
        ("empresa-exemplo.example", "/carreiras"):
            httpx.Response(200, text="ok"),
    })
    client = _cliente_handler(handler)
    assert client.get(f"{BASE}/carreiras")[2] == "ok"
    with pytest.raises(BlockedError, match="robots"):
        client.get(f"{BASE}/privado")
    # Um fetch de robots (+ redirect), sem recursao nem refetch.
    assert pedidos.count(("empresa-exemplo.example", "/robots.txt")) == 1
    assert pedidos.count(
        ("empresa-exemplo.example", "/robots-novo.txt")) == 1


@pytest.mark.parametrize("location", [
    "//169.254.169.254/latest/meta-data/",          # protocol-relative
    "https://empresa-exemplo.example@169.254.169.254/",  # userinfo engana
    "http://[::ffff:169.254.169.254]/",             # mapped literal
    "http://[::1/",                                  # Location malformada
])
def test_redirect_disfarcado_para_privado_recusado(location):
    handler, pedidos = _registrador({
        ("empresa-exemplo.example", "/carreiras"): httpx.Response(
            302, headers={"Location": location}),
    })
    with pytest.raises(BlockedError):
        _cliente_handler(handler).get(f"{BASE}/carreiras")
    assert all(host == "empresa-exemplo.example" for host, _ in pedidos)


def test_redirect_para_hostname_que_resolve_privado_recusado(monkeypatch):
    _instalar_dns(monkeypatch, {"interno.example": ["10.1.2.3"]})
    handler, pedidos = _registrador({
        ("empresa-exemplo.example", "/carreiras"): httpx.Response(
            302, headers={"Location": "https://interno.example/admin"}),
    })
    with pytest.raises(BlockedError, match="10.1.2.3"):
        _cliente_handler(handler).get(f"{BASE}/carreiras")
    assert all(host == "empresa-exemplo.example" for host, _ in pedidos)
