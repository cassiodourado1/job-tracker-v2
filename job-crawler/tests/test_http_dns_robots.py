"""Regressao: DNS rebinding fechado na conexao e robots.txt pela RFC 9309.

Sem rede: getaddrinfo e socket sao falsos; o que se prova e que o socket
so abre no IP que acabou de ser validado, e que robots indisponivel nao
vira "liberado".
"""
import socket

import httpcore
import httpx
import pytest

from job_crawler import http_client
from job_crawler.discovery import descobrir
from job_crawler.http_client import (BlockedError, PoliteClient,
                                     RobotsIndisponivelError,
                                     _BackendSoIpPublico)

BASE = "https://empresa-exemplo.example"
IP_PUBLICO = "93.184.216.34"


def _dns(monkeypatch, respostas):
    """respostas: lista de listas de IP, uma por chamada (a ultima repete)."""
    chamadas = []

    def fake(host, port, *a, **k):
        ips = respostas[min(len(chamadas), len(respostas) - 1)]
        chamadas.append(host)
        return [(socket.AF_INET6 if ":" in ip else socket.AF_INET,
                 socket.SOCK_STREAM, 6, "", (ip, port)) for ip in ips]

    monkeypatch.setattr("job_crawler.http_client.socket.getaddrinfo", fake)
    return chamadas


class _SockFake:
    criados = []

    def __init__(self, familia, tipo):
        self.conectado = None
        self.fechado = False
        _SockFake.criados.append(self)

    def settimeout(self, t):
        pass

    def bind(self, addr):
        pass

    def connect(self, addr):
        self.conectado = addr

    def setsockopt(self, *a):
        pass

    def getpeername(self):
        return self.conectado

    def close(self):
        self.fechado = True


@pytest.fixture
def sock_fake(monkeypatch):
    _SockFake.criados = []
    monkeypatch.setattr("job_crawler.http_client.socket.socket", _SockFake)
    return _SockFake


# --- DNS rebinding ---

def test_cliente_de_producao_usa_backend_que_fixa_o_ip():
    client = PoliteClient(delay=0)
    pool = client._client._transport._pool
    assert isinstance(pool._network_backend, _BackendSoIpPublico)
    client.close()


def test_rebinding_para_privado_na_conexao_e_recusado(monkeypatch, sock_fake):
    # A validacao anterior viu IP publico; na hora de conectar o DNS
    # atacante responde privado. Nenhum socket pode ser aberto.
    _dns(monkeypatch, [["10.0.0.5"]])
    with pytest.raises(BlockedError, match="10.0.0.5"):
        _BackendSoIpPublico().connect_tcp("rebind.example", 443)
    assert sock_fake.criados == []


@pytest.mark.parametrize("ip", ["169.254.169.254", "127.0.0.1",
                                "::ffff:10.0.0.1", "100.64.0.1"])
def test_qualquer_endereco_nao_publico_na_conexao_recusa(monkeypatch,
                                                         sock_fake, ip):
    _dns(monkeypatch, [[IP_PUBLICO, ip]])
    with pytest.raises(BlockedError):
        _BackendSoIpPublico().connect_tcp("misto.example", 443)
    assert sock_fake.criados == []


def test_conecta_exatamente_no_ip_validado(monkeypatch, sock_fake):
    chamadas = _dns(monkeypatch, [[IP_PUBLICO]])
    stream = _BackendSoIpPublico().connect_tcp("empresa.example", 443)
    assert len(chamadas) == 1  # uma resolucao so, a validada
    assert [s.conectado for s in sock_fake.criados] == [(IP_PUBLICO, 443)]
    stream.close()


def test_falha_de_conexao_vira_erro_do_httpcore(monkeypatch, sock_fake):
    _dns(monkeypatch, [[IP_PUBLICO]])

    def recusa(self, addr):
        raise ConnectionRefusedError("recusado")

    monkeypatch.setattr(_SockFake, "connect", recusa)
    with pytest.raises(httpcore.ConnectError):
        _BackendSoIpPublico().connect_tcp("empresa.example", 443)
    assert all(s.fechado for s in sock_fake.criados)


def test_estrutura_do_httpx_mudou_recusa_o_cliente(monkeypatch):
    class _TransporteSemPool(httpx.HTTPTransport):
        def __init__(self, *a, **k):
            super().__init__(*a, **k)
            self._pool = object()

    monkeypatch.setattr(http_client.httpx, "HTTPTransport", _TransporteSemPool)
    with pytest.raises(RuntimeError, match="estrutura interna"):
        PoliteClient(delay=0)


# --- robots.txt (RFC 9309) ---

@pytest.fixture
def dns_publico(monkeypatch):
    _dns(monkeypatch, [[IP_PUBLICO]])


def _cliente(robots, registro):
    def handler(request):
        registro.append(request.url.path)
        if request.url.path == "/robots.txt":
            return robots(request) if callable(robots) else robots
        return httpx.Response(200, text="ok")
    return PoliteClient(delay=0, transport=httpx.MockTransport(handler))


@pytest.mark.parametrize("status", [404, 410, 401, 403])
def test_robots_4xx_e_ausente_coleta_liberada(dns_publico, status):
    pedidos = []
    client = _cliente(httpx.Response(status), pedidos)
    assert client.get(f"{BASE}/vagas")[2] == "ok"
    assert pedidos == ["/robots.txt", "/vagas"]


@pytest.mark.parametrize("status", [429, 500, 503])
def test_robots_indisponivel_nao_libera_a_coleta(dns_publico, status):
    pedidos = []
    client = _cliente(httpx.Response(status), pedidos)
    with pytest.raises(RobotsIndisponivelError, match=str(status)):
        client.get(f"{BASE}/vagas")
    assert pedidos == ["/robots.txt"]  # a pagina nao foi pedida


def test_robots_timeout_nao_libera_a_coleta(dns_publico):
    pedidos = []

    def cai(request):
        raise httpx.ConnectTimeout("timeout", request=request)

    client = _cliente(cai, pedidos)
    with pytest.raises(RobotsIndisponivelError, match="inacessivel"):
        client.get(f"{BASE}/vagas")
    assert pedidos == ["/robots.txt"]


def test_robots_indisponivel_nao_fica_em_cache(dns_publico):
    respostas = [httpx.Response(503), httpx.Response(200, text="")]
    pedidos = []
    client = _cliente(lambda r: respostas.pop(0), pedidos)
    with pytest.raises(RobotsIndisponivelError):
        client.get(f"{BASE}/vagas")
    assert client.get(f"{BASE}/vagas")[2] == "ok"  # tentou de novo
    assert pedidos.count("/robots.txt") == 2


def test_robots_bloqueio_explicito_continua_blockederror(dns_publico):
    client = _cliente(
        httpx.Response(200, text="User-agent: *\nDisallow: /"), [])
    with pytest.raises(BlockedError, match="robots"):
        client.get(f"{BASE}/vagas")


def test_discovery_com_robots_fora_do_ar_marca_failed(dns_publico):
    client = _cliente(httpx.Response(503), [])
    empresa = descobrir(client, "Exemplo", BASE)
    assert empresa.status == "failed"
    assert empresa.careers_url is None
