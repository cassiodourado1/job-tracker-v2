"""Integracao (Postgres real): suspensao persistida e fila que a respeita."""

from job_crawler import db


def _fonte(conn, url):
    with conn.cursor() as cur:
        cur.execute("INSERT INTO crawler.sources (kind, url) VALUES ('x', %s) "
                    "RETURNING id", (url,))
        sid = cur.fetchone()["id"]
    conn.commit()
    return sid


def _enfileiradas(conn, force=False):
    with conn.cursor() as cur:
        cur.execute("DELETE FROM crawler.crawl_jobs")
    conn.commit()
    db.enfileirar_coletas(conn, force=force)
    with conn.cursor() as cur:
        cur.execute("SELECT source_id FROM crawler.crawl_jobs ORDER BY 1")
        return [r["source_id"] for r in cur.fetchall()]


def _fonte_estado(conn, sid):
    with conn.cursor() as cur:
        cur.execute("""SELECT last_status, suspension_reason,
                         consecutive_failures,
                         extract(epoch FROM suspended_until - now()) AS falta
                       FROM crawler.sources WHERE id=%s""", (sid,))
        return cur.fetchone()


def test_403_suspende_persistido_e_fora_da_fila_mesmo_com_force(pg):
    a = _fonte(pg, "https://a.example/")
    b = _fonte(pg, "https://b.example/")
    susp = db.suspender_fonte(pg, a, "http_403", "HTTP 403 em a")
    assert susp["estado"] == "blocked" and susp["consecutivos"] == 1
    st = _fonte_estado(pg, a)
    assert st["last_status"] == "blocked"
    assert st["suspension_reason"] == "http_403"
    assert 7 * 86400 - 60 < float(st["falta"]) <= 7 * 86400
    assert _enfileiradas(pg) == [b]
    assert _enfileiradas(pg, force=True) == [b]


def test_bloqueio_repetido_dobra_e_ok_zera(pg):
    a = _fonte(pg, "https://a.example/")
    db.suspender_fonte(pg, a, "http_403", "1")
    segunda = db.suspender_fonte(pg, a, "http_403", "2")
    assert segunda["consecutivos"] == 2
    assert float(_fonte_estado(pg, a)["falta"]) > 13 * 86400
    db.fonte_ok(pg, a)
    pg.commit()
    st = _fonte_estado(pg, a)
    assert (st["last_status"], st["suspension_reason"],
            st["consecutive_failures"], st["falta"]) == ("ok", None, 0, None)


def test_429_respeita_retry_after(pg):
    a = _fonte(pg, "https://a.example/")
    susp = db.suspender_fonte(pg, a, "http_429", "HTTP 429", retry_after=7200)
    assert susp["estado"] == "deferred"
    assert 7200 - 60 < float(_fonte_estado(pg, a)["falta"]) <= 7200


def test_prazo_vencido_volta_a_fila_sem_esperar_intervalo(pg):
    a = _fonte(pg, "https://a.example/")
    db.suspender_fonte(pg, a, "http_503", "HTTP 503")
    assert _enfileiradas(pg) == []
    with pg.cursor() as cur:  # simula o prazo passando
        cur.execute("UPDATE crawler.sources SET suspended_until = now() - "
                    "interval '1 minute' WHERE id=%s", (a,))
    pg.commit()
    # last_run_at e de agora (intervalo de 12h nao venceu), mas a nova
    # tentativa prevista pela politica entra.
    assert _enfileiradas(pg) == [a]


def test_migration_003_e_idempotente(pg):
    from pathlib import Path
    sql = (Path(__file__).resolve().parents[1] / "migrations"
           / "003_suspensao_fonte.sql").read_text()
    db.migrar(pg, sql)
    db.migrar(pg, sql)


