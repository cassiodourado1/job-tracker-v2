"""Regressao: bloqueio explicito suspende, falha temporaria reagenda.

Antes: 403/429 viravam o mesmo BlockedError, nada era gravado na fonte e
ela voltava a fila na rodada seguinte (na VM, a mesma fonte da QuickIn
levou 403 quatro vezes no mesmo dia). 503 caia no erro generico.
"""
from datetime import datetime, timedelta, timezone
from email.utils import format_datetime
from types import SimpleNamespace

import httpx
import pytest

from job_crawler import cli, politica
from job_crawler.http_client import (BlockedError, FalhaTemporaria,
                                     PoliteClient, retry_after_segundos)
from job_crawler.models import ResultadoColeta

BASE = "https://empresa-exemplo.example"
D = timedelta(days=1)
H = timedelta(hours=1)


# --- politica (pura) ---

def test_403_suspende_por_dias_e_dobra_ate_o_teto():
    assert [politica.prazo("http_403", n) for n in (1, 2, 3, 4)] == [
        7 * D, 14 * D, 28 * D, 30 * D]
    assert politica.prazo("captcha", 1) == 7 * D
    assert politica.explicito("http_403") and politica.explicito("captcha")


def test_robots_e_ssrf_suspendem_30_dias_sem_dobrar():
    assert politica.prazo("robots", 1) == politica.prazo("robots", 5) == 30 * D
    assert politica.prazo("ssrf", 3) == 30 * D


def test_temporarias_reagendam_em_horas_com_backoff_e_teto_de_um_dia():
    assert [politica.prazo("http_503", n) for n in (1, 2, 3)] == [
        H / 2, H, 2 * H]
    assert politica.prazo("http_503", 20) == D
    assert not politica.explicito("http_503")
    assert not politica.explicito("http_429")


def test_retry_after_e_piso_mas_respeita_teto_geral():
    assert politica.prazo("http_429", 1, retry_after=7200) == 2 * H
    assert politica.prazo("http_429", 1, retry_after=60) == H  # nosso piso
    assert politica.prazo("http_429", 1, retry_after=90 * 86400) == 30 * D


def test_motivo_desconhecido_cai_na_regra_conservadora():
    assert politica.prazo("algo_novo", 1) == 7 * D


@pytest.mark.parametrize("valor,esperado", [
    ("120", 120.0), (" 0 ", 0.0), (None, None), ("", None),
    ("amanha", None), ("-5", None)])
def test_retry_after_segundos(valor, esperado):
    assert retry_after_segundos(valor) == esperado


def test_retry_after_em_data_http():
    agora = datetime(2026, 12, 17, 12, 0, tzinfo=timezone.utc)
    daqui = format_datetime(agora + timedelta(minutes=30), usegmt=True)
    assert retry_after_segundos(daqui, agora=agora.timestamp()) == 1800.0
    passado = format_datetime(agora - H, usegmt=True)
    assert retry_after_segundos(passado, agora=agora.timestamp()) == 0.0


# --- http_client: classificacao ---

@pytest.fixture(autouse=True)
def _dns_publico(monkeypatch):
    import socket

    def fake(host, port, *a, **k):
        return [(socket.AF_INET, socket.SOCK_STREAM, 6, "",
                 ("93.184.216.34", port))]

    monkeypatch.setattr("job_crawler.http_client.socket.getaddrinfo", fake)


def _cliente(resposta):
    def handler(request):
        if request.url.path == "/robots.txt":
            return httpx.Response(404)
        return resposta(request) if callable(resposta) else resposta
    return PoliteClient(delay=0, transport=httpx.MockTransport(handler))


def test_403_e_bloqueio_explicito():
    with pytest.raises(BlockedError) as e:
        _cliente(httpx.Response(403)).get(f"{BASE}/vagas")
    assert e.value.motivo == "http_403"


def test_429_e_temporaria_com_retry_after():
    resp = httpx.Response(429, headers={"Retry-After": "120"})
    with pytest.raises(FalhaTemporaria) as e:
        _cliente(resp).get(f"{BASE}/vagas")
    assert (e.value.motivo, e.value.retry_after) == ("http_429", 120.0)


@pytest.mark.parametrize("status", [502, 503, 504])
def test_5xx_de_indisponibilidade_e_temporaria(status):
    with pytest.raises(FalhaTemporaria) as e:
        _cliente(httpx.Response(status)).get(f"{BASE}/vagas")
    assert e.value.motivo == "http_503" and e.value.retry_after is None


def test_500_continua_erro_comum_do_adaptador():
    # 500 e defeito do site, nao "volte depois": o adaptador decide.
    assert _cliente(httpx.Response(500)).get(f"{BASE}/vagas")[0] == 500


def test_captcha_e_bloqueio_explicito():
    pagina = httpx.Response(200, text="<p>Verify you are human: captcha</p>")
    with pytest.raises(BlockedError) as e:
        _cliente(pagina).get(f"{BASE}/vagas")
    assert e.value.motivo == "captcha"


def test_robots_disallow_e_bloqueio_explicito():
    def handler(request):
        if request.url.path == "/robots.txt":
            return httpx.Response(200, text="User-agent: *\nDisallow: /")
        return httpx.Response(200, text="ok")
    client = PoliteClient(delay=0, transport=httpx.MockTransport(handler))
    with pytest.raises(BlockedError) as e:
        client.get(f"{BASE}/vagas")
    assert e.value.motivo == "robots"


def test_timeout_na_pagina_e_temporaria():
    def cai(request):
        raise httpx.ReadTimeout("lento", request=request)
    with pytest.raises(FalhaTemporaria) as e:
        _cliente(cai).get(f"{BASE}/vagas")
    assert e.value.motivo == "rede"


def test_redirect_para_privado_segue_ssrf():
    resp = httpx.Response(302, headers={"Location": "http://10.0.0.1/"})
    with pytest.raises(BlockedError) as e:
        _cliente(resp).get(f"{BASE}/vagas")
    assert e.value.motivo == "ssrf"


# --- run-once ---

class _Cur:
    def __init__(self, conn):
        self.conn = conn

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False

    def execute(self, sql, params=None):
        pass

    def fetchone(self):
        sid = self.conn.fonte
        return {"id": sid, "kind": f"k{sid}", "url": f"{BASE}/{sid}",
                "company_name": "Exemplo"}


class _Conn:
    fonte = None

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False

    def cursor(self):
        return _Cur(self)

    def commit(self):
        pass

    def rollback(self):
        pass

    closed = False


def _rodar(monkeypatch, adaptadores):
    conn = _Conn()
    jobs = [{"id": 10 * i, "source_id": i} for i in (1, 2, 3)]
    reg = {"susp": [], "runs": [], "jobs": [], "ok": []}

    def pegar(c):
        if not jobs:
            return None
        j = jobs.pop(0)
        c.fonte = j["source_id"]
        return j

    def suspender(c, sid, motivo, detalhe, retry_after=None, commit=True):
        reg["susp"].append((sid, motivo, retry_after))
        estado = "blocked" if politica.explicito(motivo) else "deferred"
        return {"estado": estado, "consecutivos": 1, "segundos": 1,
                "ate": "depois"}

    monkeypatch.setattr(cli, "PoliteClient",
                        lambda: SimpleNamespace(close=lambda: None))
    monkeypatch.setattr(cli, "ADAPTADORES", adaptadores)
    monkeypatch.setattr(cli.db, "conectar", lambda: conn)
    monkeypatch.setattr(cli.db, "enfileirar_coletas", lambda c, force=False: 3)
    monkeypatch.setattr(cli.db, "pegar_job", pegar)
    monkeypatch.setattr(cli.db, "iniciar_run", lambda c, sid: 100 + sid)
    monkeypatch.setattr(cli.db, "contar_ativas", lambda c, sid: 0)
    monkeypatch.setattr(cli.db, "gravar_vagas",
                        lambda c, v, source_id=None, commit=True:
                        (len(v), 0, 0, 0))
    monkeypatch.setattr(cli.db, "registrar_ausencias",
                        lambda c, sid, p, complete, commit=True: 0)
    monkeypatch.setattr(cli.db, "recuperar_runs_interrompidos", lambda c: 0)
    monkeypatch.setattr(cli.db, "suspender_fonte", suspender)
    monkeypatch.setattr(cli.db, "fonte_ok",
                        lambda c, sid, status="ok": reg["ok"].append(sid))
    monkeypatch.setattr(cli.db, "finalizar_run",
                        lambda c, rid, st, comp, commit=True, **kw:
                        reg["runs"].append((rid, st, comp)))
    monkeypatch.setattr(cli.db, "concluir_job",
                        lambda c, jid, st, erro=None, commit=True:
                        reg["jobs"].append((jid, st)))
    assert cli.cmd_run_once(SimpleNamespace(force=False, max_jobs=20)) == 0
    return reg


def test_run_once_separa_bloqueio_de_falha_temporaria(monkeypatch):
    def bloqueia(*a):
        raise BlockedError("HTTP 403", "http_403")

    def limita(*a):
        raise FalhaTemporaria("HTTP 429", "http_429", 600.0)

    def ok(*a):
        return ResultadoColeta([], completa=True)

    reg = _rodar(monkeypatch, {"k1": bloqueia, "k2": limita, "k3": ok})
    assert reg["susp"] == [(1, "http_403", None), (2, "http_429", 600.0)]
    assert reg["runs"] == [(101, "blocked", "blocked"),
                           (102, "deferred", "failed"),
                           (103, "ok", "complete")]
    assert reg["jobs"] == [(10, "blocked"), (20, "deferred"), (30, "done")]
    assert reg["ok"] == [3]  # so a coleta ok limpa a suspensao
