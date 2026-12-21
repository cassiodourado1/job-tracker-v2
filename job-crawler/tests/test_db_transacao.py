"""Integracao (Postgres real): transacao do run-once.

Regressao da VM: um erro de SQL numa fonte deixava a transacao abortada,
o registro da falha levantava InFailedSqlTransaction e a rodada inteira
caia. Aqui o erro e de verdade (o Postgres aborta a transacao), nao um
mock que finge.
"""
from types import SimpleNamespace

import psycopg
import pytest

from job_crawler import cli, db
from job_crawler.models import JobRecord, ResultadoColeta


def _vaga(fonte, i):
    return JobRecord(source=f"crawler:{fonte}", company="Exemplo",
                     title=f"Dev {i}", url=f"https://{fonte}.example/v/{i}",
                     external_id=str(i))


def _fonte(conn, kind):
    with conn.cursor() as cur:
        cur.execute("INSERT INTO crawler.sources (kind, url) VALUES (%s, %s) "
                    "RETURNING id", (kind, f"https://{kind}.example/vagas"))
        sid = cur.fetchone()["id"]
    conn.commit()
    return sid


def _q(conn, sql, *params):
    with conn.cursor() as cur:
        cur.execute(sql, params)
        linhas = cur.fetchall()
    conn.commit()
    return linhas


def _rodar(monkeypatch, adaptadores, force=True):
    monkeypatch.setattr(cli, "PoliteClient",
                        lambda: SimpleNamespace(close=lambda: None))
    monkeypatch.setattr(cli, "ADAPTADORES", adaptadores)
    return cli.cmd_run_once(SimpleNamespace(force=force, max_jobs=20))


def _ok(fonte, n=3, completa=True):
    return lambda *a: ResultadoColeta([_vaga(fonte, i) for i in range(n)],
                                      completa=completa)


def test_erro_de_sql_na_gravacao_nao_derruba_rodada_nem_grava_metade(
        pg, monkeypatch):
    a = _fonte(pg, "fa")
    b = _fonte(pg, "fb")
    original = db.registrar_ausencias

    def quebra_depois_de_gravar(conn, source_id, *args, **kw):
        if source_id == a:
            with conn.cursor() as cur:
                cur.execute("SELECT 1/0")  # aborta a transacao de verdade
        return original(conn, source_id, *args, **kw)

    monkeypatch.setattr(db, "registrar_ausencias", quebra_depois_de_gravar)
    assert _rodar(monkeypatch, {"fa": _ok("fa"), "fb": _ok("fb")}) == 0

    # Fonte A: as vagas ja inseridas foram desfeitas junto (atomicidade).
    assert _q(pg, "SELECT count(*) n FROM crawler.staging_jobs "
                  "WHERE source_id=%s", a)[0]["n"] == 0
    run_a = _q(pg, "SELECT status, error FROM crawler.runs WHERE source_id=%s", a)
    assert run_a[0]["status"] == "failed"
    assert "DivisionByZero" in run_a[0]["error"]
    # Fonte B: seguiu normal na mesma conexao.
    assert _q(pg, "SELECT count(*) n FROM crawler.staging_jobs "
                  "WHERE source_id=%s", b)[0]["n"] == 3
    assert _q(pg, "SELECT status FROM crawler.runs WHERE source_id=%s",
              b)[0]["status"] == "ok"
    jobs = {r["source_id"]: r["status"] for r in _q(
        pg, "SELECT source_id, status FROM crawler.crawl_jobs")}
    assert jobs[b] == "done" and jobs[a] in ("pending", "failed")


def test_nova_tentativa_e_idempotente(pg, monkeypatch):
    a = _fonte(pg, "fa")
    assert _rodar(monkeypatch, {"fa": _ok("fa")}) == 0
    assert _rodar(monkeypatch, {"fa": _ok("fa")}) == 0
    runs = _q(pg, "SELECT jobs_found, jobs_new FROM crawler.runs "
                  "WHERE source_id=%s ORDER BY id", a)
    assert [(r["jobs_found"], r["jobs_new"]) for r in runs] == [(3, 3), (3, 0)]
    assert _q(pg, "SELECT count(*) n FROM crawler.staging_jobs")[0]["n"] == 3


def test_coleta_parcial_nao_conta_como_sucesso(pg, monkeypatch):
    a = _fonte(pg, "fa")
    assert _rodar(monkeypatch, {"fa": _ok("fa", completa=False)}) == 0
    run = _q(pg, "SELECT status, completeness FROM crawler.runs")[0]
    assert (run["status"], run["completeness"]) == ("partial", "partial")
    assert _q(pg, "SELECT last_status FROM crawler.sources WHERE id=%s",
              a)[0]["last_status"] == "partial"
    assert _q(pg, "SELECT status FROM crawler.crawl_jobs")[0]["status"] == \
        "partial"


def test_conexao_perdida_encerra_com_codigo_1_e_recupera_depois(
        pg, pg_url, monkeypatch, capsys):
    a = _fonte(pg, "fa")
    _fonte(pg, "fb")

    def derruba_a_propria_conexao(*a_):
        # Outra sessao mata o backend desta: o mesmo que o tunel cair.
        conn_cli = derruba_a_propria_conexao.conn
        with psycopg.connect(pg_url, autocommit=True) as admin:
            admin.execute("SELECT pg_terminate_backend(%s)",
                          (conn_cli.info.backend_pid,))
        return ResultadoColeta([_vaga("fa", 1)], completa=True)

    conectar_original = db.conectar

    def conectar_registrando():
        conn = conectar_original()
        derruba_a_propria_conexao.conn = conn
        return conn

    monkeypatch.setattr(cli.db, "conectar", conectar_registrando)
    ret = _rodar(monkeypatch, {"fa": derruba_a_propria_conexao,
                               "fb": _ok("fb")})
    assert ret == 1
    assert "banco indisponivel" in capsys.readouterr().err

    # Estado deixado: run aberto e job 'running'. Simula 20 min depois.
    _q(pg, "UPDATE crawler.runs SET started_at = now() - interval '20 min' "
           "RETURNING id")
    _q(pg, "UPDATE crawler.crawl_jobs SET heartbeat_at = now() - "
           "interval '20 min' WHERE status='running' RETURNING id")
    monkeypatch.setattr(cli.db, "conectar", conectar_original)
    assert _rodar(monkeypatch, {"fa": _ok("fa"), "fb": _ok("fb")},
                  force=False) == 0
    runs_a = _q(pg, "SELECT status, error FROM crawler.runs "
                    "WHERE source_id=%s ORDER BY id", a)
    assert runs_a[0]["status"] == "failed"
    assert "interrompido" in runs_a[0]["error"]
    assert runs_a[-1]["status"] == "ok"  # retomado e concluido
    assert _q(pg, "SELECT count(*) n FROM crawler.runs "
                  "WHERE finished_at IS NULL")[0]["n"] == 0


def test_job_interrompido_demais_vira_failed_em_vez_de_loop(pg):
    a = _fonte(pg, "fa")
    _q(pg, """INSERT INTO crawler.crawl_jobs (source_id, status, attempts,
                max_attempts, heartbeat_at)
              VALUES (%s, 'running', 3, 3, now() - interval '20 min')
              RETURNING id""", a)
    assert db.pegar_job(pg) is None
    job = _q(pg, "SELECT status, last_error FROM crawler.crawl_jobs")[0]
    assert job["status"] == "failed"
    assert "interrompido" in job["last_error"]


@pytest.mark.parametrize("motivo", ["http_403"])
def test_suspensao_e_atomica_com_run_e_job(pg, monkeypatch, motivo):
    from job_crawler.http_client import BlockedError
    a = _fonte(pg, "fa")

    def bloqueia(*a_):
        raise BlockedError("HTTP 403", motivo)

    assert _rodar(monkeypatch, {"fa": bloqueia}) == 0
    assert _q(pg, "SELECT suspension_reason FROM crawler.sources WHERE id=%s",
              a)[0]["suspension_reason"] == motivo
    assert _q(pg, "SELECT status FROM crawler.runs")[0]["status"] == "blocked"
    assert _q(pg, "SELECT status FROM crawler.crawl_jobs")[0]["status"] == \
        "blocked"


def test_cache_de_datas_do_detalhe(pg):
    """Gravar e ler o cache: None nao apaga data conhecida e a data das
    vagas ja gravadas entra no cache sem nova leitura."""
    from datetime import datetime, timezone
    from job_crawler import db
    with pg.cursor() as cur:
        cur.execute("INSERT INTO crawler.sources (kind, url) VALUES "
                    "('site-proprio', 'https://empresa-exemplo.example/vagas') "
                    "RETURNING id")
        sid = cur.fetchone()["id"]
    pg.commit()
    data = datetime(2026, 12, 1, tzinfo=timezone.utc)
    db.gravar_datas_verificadas(pg, sid, [("https://e.example/a", data),
                                          ("https://e.example/b", None)])
    db.gravar_datas_verificadas(pg, sid, [("https://e.example/a", None)])
    # Detalhe relido com data mais nova (site reescreve datePosted): fica
    # a antiga.
    db.gravar_datas_verificadas(
        pg, sid, [("https://e.example/a", datetime(2026, 12, 20,
                                                    tzinfo=timezone.utc))])
    cache = db.datas_conhecidas(pg, sid)
    assert cache["https://e.example/a"][0] == data
    assert cache["https://e.example/b"][0] is None
    assert cache["https://e.example/b"][1] is not None
