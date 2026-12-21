"""Acesso ao schema crawler. Fila SKIP LOCKED + staging idempotente."""
from __future__ import annotations

import json
import os

import psycopg
from psycopg.rows import dict_row

from . import politica
from .models import Company, JobRecord


def conectar() -> psycopg.Connection:
    url = os.environ.get("DATABASE_URL")
    if not url:
        raise RuntimeError("DATABASE_URL nao definida (ver .env.example)")
    return psycopg.connect(url, row_factory=dict_row)


def migrar(conn: psycopg.Connection, sql: str) -> None:
    with conn.cursor() as cur:
        cur.execute(sql)
    conn.commit()


def upsert_company(conn: psycopg.Connection, e: Company) -> int:
    with conn.cursor() as cur:
        cur.execute(
            """INSERT INTO crawler.companies
                 (name, domain, careers_url, platform, covered_by_tracker, status, last_checked_at)
               VALUES (%s,%s,%s,%s,%s,%s,now())
               ON CONFLICT (domain) DO UPDATE SET
                 name=EXCLUDED.name, careers_url=EXCLUDED.careers_url,
                 platform=EXCLUDED.platform,
                 covered_by_tracker=EXCLUDED.covered_by_tracker,
                 status=EXCLUDED.status, last_checked_at=now(), updated_at=now()
               RETURNING id""",
            (e.name, e.domain, e.careers_url, e.platform,
             e.covered_by_tracker, e.status))
        cid = cur.fetchone()["id"]
        if e.careers_url and not e.covered_by_tracker and e.status == "monitored":
            kind = e.platform or "html"
            cur.execute(
                """INSERT INTO crawler.sources (company_id, kind, url)
                   VALUES (%s,%s,%s) ON CONFLICT (url) DO UPDATE SET kind=EXCLUDED.kind, company_id=EXCLUDED.company_id""",
                (cid, kind, e.careers_url))
    conn.commit()
    return cid


def enfileirar_coletas(conn: psycopg.Connection, force: bool = False) -> int:
    """Cria job pra cada fonte vencida sem job pendente/rodando.

    Fonte suspensa (suspended_until no futuro) fica fora mesmo com
    force: --force e para recoletar o que esta em dia, nao para insistir
    em quem nos bloqueou ou pediu para esperar. Quando o prazo passa, a
    fonte volta logo (sem esperar o intervalo normal): e a nova
    tentativa prevista pela politica.
    """
    vencida = "true" if force else (
        "s.last_run_at IS NULL OR s.last_run_at < "
        "now() - make_interval(mins => s.interval_minutes)"
        " OR s.suspended_until IS NOT NULL")
    with conn.cursor() as cur:
        cur.execute(
            f"""INSERT INTO crawler.crawl_jobs (source_id, kind)
               SELECT s.id, 'collect' FROM crawler.sources s
               WHERE s.enabled AND ({vencida})
                 AND (s.suspended_until IS NULL OR s.suspended_until <= now())
                 AND NOT EXISTS (SELECT 1 FROM crawler.crawl_jobs j
                                 WHERE j.source_id = s.id
                                   AND j.status IN ('pending','running'))
               RETURNING id""")
        n = len(cur.fetchall())
    conn.commit()
    return n


def pegar_job(conn: psycopg.Connection) -> dict | None:
    """Reserva um job com SKIP LOCKED; recupera running sem heartbeat > 15min.

    Job interrompido (processo morto, OOM, VM reiniciada) volta para a
    fila, mas so ate max_attempts: uma fonte que derruba o processo toda
    vez nao pode virar um loop infinito de tentativas.
    """
    with conn.cursor() as cur:
        cur.execute(
            """UPDATE crawler.crawl_jobs SET
                 status = CASE WHEN attempts >= max_attempts
                               THEN 'failed' ELSE 'pending' END,
                 last_error = COALESCE(last_error,
                   'interrompido: processo parou sem concluir o job')
               WHERE status='running'
                 AND heartbeat_at < now() - interval '15 minutes'""")
        cur.execute(
            """UPDATE crawler.crawl_jobs SET status='running',
                 heartbeat_at=now(), attempts=attempts+1
               WHERE id = (SELECT id FROM crawler.crawl_jobs
                           WHERE status='pending' AND run_after <= now()
                           ORDER BY run_after FOR UPDATE SKIP LOCKED LIMIT 1)
               RETURNING *""")
        job = cur.fetchone()
    conn.commit()
    return job


def suspender_fonte(conn: psycopg.Connection, source_id: int, motivo: str,
                    detalhe: str, retry_after: float | None = None, *,
                    commit: bool = True) -> dict:
    """Grava a suspensao/reagendamento da fonte pela politica e commita.

    Le e incrementa consecutive_failures na mesma transacao (FOR UPDATE)
    para dois workers nao calcularem o mesmo prazo. last_run_at anda
    junto: a rodada aconteceu, so nao coletou.
    """
    with conn.cursor() as cur:
        cur.execute(
            "SELECT consecutive_failures FROM crawler.sources "
            "WHERE id=%s FOR UPDATE", (source_id,))
        linha = cur.fetchone()
        consecutivos = (linha["consecutive_failures"] if linha else 0) + 1
        segundos = politica.prazo(motivo, consecutivos,
                                  retry_after).total_seconds()
        estado = "blocked" if politica.explicito(motivo) else "deferred"
        cur.execute(
            """UPDATE crawler.sources SET last_run_at=now(), last_status=%s,
                 suspended_until=now() + make_interval(secs => %s),
                 suspension_reason=%s, suspension_detail=%s,
                 consecutive_failures=%s
               WHERE id=%s RETURNING suspended_until""",
            (estado, segundos, motivo, detalhe[:500], consecutivos,
             source_id))
        ate = cur.fetchone()
    if commit:
        conn.commit()
    return {"estado": estado, "consecutivos": consecutivos,
            "segundos": segundos,
            "ate": ate["suspended_until"] if ate else None}


def fonte_ok(conn: psycopg.Connection, source_id: int,
             status: str = "ok") -> None:
    """Site respondeu e a coleta foi gravada: limpa suspensao e contagem.

    status 'partial' quando a coleta nao foi completa: o site nao nos
    bloqueou, mas a rodada nao conta como sucesso. Sem commit: entra na
    mesma transacao das vagas gravadas.
    """
    with conn.cursor() as cur:
        cur.execute(
            """UPDATE crawler.sources SET last_run_at=now(), last_status=%s,
                 suspended_until=NULL, suspension_reason=NULL,
                 suspension_detail=NULL, consecutive_failures=0
               WHERE id=%s""", (status, source_id))


def concluir_job(conn: psycopg.Connection, job_id: int, status: str,
                 erro: str | None = None, *,
                 commit: bool = True) -> None:
    with conn.cursor() as cur:
        if status == "failed":
            # backoff exponencial simples, respeitando max_attempts
            cur.execute(
                """UPDATE crawler.crawl_jobs SET
                     status = CASE WHEN attempts >= max_attempts THEN 'failed' ELSE 'pending' END,
                     run_after = now() + make_interval(mins => 30 * attempts),
                     last_error = %s
                   WHERE id = %s""", (erro, job_id))
        else:
            cur.execute(
                "UPDATE crawler.crawl_jobs SET status=%s, last_error=%s WHERE id=%s",
                (status, erro, job_id))
    if commit:
        conn.commit()


def gravar_vagas(conn: psycopg.Connection, vagas: list[JobRecord],
                 source_id: int | None = None, *,
                 commit: bool = True) -> tuple[int, int, int, int]:
    """Upsert idempotente em staging por (source_id, identity_key).

    Retorna (total, novas, reativadas, fechadas_explicitas).
    Reencontrar reativa mesmo sem mudanca de conteudo: zera miss_count,
    limpa closed_at, preserva first_seen_at.
    """
    for v in vagas:
        if source_id is not None:
            v.source_id = source_id
    novas = reativadas = fechadas = 0
    with conn.cursor() as cur:
        if source_id is not None and vagas:
            # Adota linhas legadas sem fonte com a mesma identidade.
            cur.execute(
                """UPDATE crawler.staging_jobs SET source_id = %s
                   WHERE source_id IS NULL AND identity_key = ANY(%s)""",
                (source_id, [v.identity_key for v in vagas]))
        anteriores: dict[str, str] = {}
        if source_id is not None and vagas:
            cur.execute(
                """SELECT identity_key, state FROM crawler.staging_jobs
                   WHERE source_id = %s AND identity_key = ANY(%s)""",
                (source_id, [v.identity_key for v in vagas]))
            anteriores = {r["identity_key"]: r["state"] for r in cur.fetchall()}
        for v in vagas:
            estado = "closed" if v.explicit_closed else "active"
            conflito = ("(source_id, identity_key) WHERE source_id IS NOT NULL "
                        "AND identity_key IS NOT NULL"
                        if v.source_id is not None else "(idempotency_key)")
            cur.execute(
                f"""INSERT INTO crawler.staging_jobs
                     (idempotency_key, contract_version, source, source_id,
                      source_key, identity_key, company, title, url,
                      original_url, normalized_url, canonical_url, external_id,
                      description, location, work_model, contract_type,
                      seniority, salary_text, salary_min, salary_max,
                      salary_currency, published_at, posted_at, content_hash,
                      state, closed_at, payload)
                   VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,
                           %s,%s,%s,%s,%s,%s,%s,%s,%s,%s,
                           CASE WHEN %s THEN now() ELSE NULL END,%s)
                   ON CONFLICT {conflito} DO UPDATE SET
                     last_seen_at=now(), absent_runs=0, miss_count=0,
                     state=EXCLUDED.state,
                     closed_at=CASE WHEN EXCLUDED.state='closed'
                                    THEN COALESCE(crawler.staging_jobs.closed_at, now())
                                    ELSE NULL END,
                     company=EXCLUDED.company, title=EXCLUDED.title,
                     url=EXCLUDED.url, original_url=EXCLUDED.original_url,
                     normalized_url=EXCLUDED.normalized_url,
                     canonical_url=EXCLUDED.canonical_url,
                     external_id=EXCLUDED.external_id,
                     description=EXCLUDED.description,
                     location=EXCLUDED.location,
                     work_model=EXCLUDED.work_model,
                     contract_type=EXCLUDED.contract_type,
                     seniority=EXCLUDED.seniority,
                     salary_text=EXCLUDED.salary_text,
                     salary_min=EXCLUDED.salary_min,
                     salary_max=EXCLUDED.salary_max,
                     salary_currency=EXCLUDED.salary_currency,
                     -- Recoleta nunca rejuvenesce a vaga. GeekHunter: data
                     -- relativa ("ha X dias") deslizaria a cada rodada; a
                     -- primeira data conhecida fica. Demais fontes: fica a
                     -- MAIS ANTIGA conhecida (LEAST ignora NULL), porque ha
                     -- site que reescreve datePosted a cada visita. Data
                     -- desconhecida (NULL) nunca apaga a conhecida.
                     published_at=CASE
                       WHEN EXCLUDED.source = 'crawler:geekhunter'
                       THEN COALESCE(crawler.staging_jobs.published_at,
                                     EXCLUDED.published_at)
                       ELSE LEAST(EXCLUDED.published_at,
                                  crawler.staging_jobs.published_at) END,
                     posted_at=CASE
                       WHEN EXCLUDED.source = 'crawler:geekhunter'
                       THEN COALESCE(crawler.staging_jobs.posted_at,
                                     EXCLUDED.posted_at)
                       ELSE LEAST(EXCLUDED.posted_at,
                                  crawler.staging_jobs.posted_at) END,
                     content_hash=EXCLUDED.content_hash,
                     payload=EXCLUDED.payload
                   RETURNING (xmax = 0) AS inserida""",
                (v.idempotency_key, v.contract_version, v.source, v.source_id,
                 v.source_key, v.identity_key, v.company, v.title, v.url,
                 v.original_url, v.normalized_url, v.canonical_url,
                 v.external_id, v.description, v.location, v.work_model,
                 v.contract_type, v.seniority, v.salary_text, v.salary_min,
                 v.salary_max, v.salary_currency, v.published_at,
                 v.published_at, v.content_hash, estado, v.explicit_closed,
                 json.dumps(v.model_dump(mode="json"))))
            inserida = cur.fetchone()["inserida"]
            if inserida:
                novas += 1
            elif anteriores.get(v.identity_key) == "closed" and estado == "active":
                reativadas += 1
            if v.explicit_closed:
                fechadas += 1
    if commit:
        conn.commit()
    return len(vagas), novas, reativadas, fechadas


def contar_ativas(conn: psycopg.Connection, source_id: int) -> int:
    with conn.cursor() as cur:
        cur.execute(
            """SELECT count(*) AS n FROM crawler.staging_jobs
               WHERE source_id = %s AND state = 'active'""", (source_id,))
        return cur.fetchone()["n"]


def queda_anormal(ativas_antes: int, encontradas: int) -> bool:
    """Queda anormal suspende fechamento por ausencia (parser quebrou?)."""
    if encontradas == 0 and ativas_antes > 0:
        return True
    return ativas_antes >= 10 and encontradas < ativas_antes * 0.5


def registrar_ausencias(conn: psycopg.Connection, source_id: int,
                        identity_keys_presentes: list[str],
                        complete: bool, limite: int = 3, *,
                        commit: bool = True) -> int:
    """Fecha apos `limite` ausencias em coletas COMPLETAS da mesma fonte.

    Coleta parcial/falha/bloqueio nao conta ausencia. Retorna fechadas agora.
    """
    if not complete:
        return 0
    with conn.cursor() as cur:
        cur.execute(
            """UPDATE crawler.staging_jobs
               SET miss_count = miss_count + 1,
                   absent_runs = absent_runs + 1
               WHERE source_id = %s AND state = 'active'
                 AND NOT (identity_key = ANY(%s))""",
            (source_id, identity_keys_presentes))
        cur.execute(
            """UPDATE crawler.staging_jobs
               SET state = 'closed', closed_at = now()
               WHERE source_id = %s AND state = 'active' AND miss_count >= %s
               RETURNING identity_key""", (source_id, limite))
        fechadas = len(cur.fetchall())
    if commit:
        conn.commit()
    return fechadas


def recuperar_runs_interrompidos(conn: psycopg.Connection) -> int:
    """Fecha runs abertos ha mais de 15 min (processo morreu no meio).

    Sem isso ficam para sempre sem finished_at/status e somem das
    contagens; marcados como failed, a falha aparece no status.
    """
    with conn.cursor() as cur:
        cur.execute(
            """UPDATE crawler.runs SET finished_at=now(), status='failed',
                 completeness='failed',
                 error=COALESCE(error, 'interrompido: processo parou antes '
                                       'de concluir o run')
               WHERE finished_at IS NULL
                 AND started_at < now() - interval '15 minutes'
               RETURNING id""")
        n = len(cur.fetchall())
    conn.commit()
    return n


def iniciar_run(conn: psycopg.Connection, source_id: int) -> int:
    with conn.cursor() as cur:
        cur.execute(
            "INSERT INTO crawler.runs (source_id) VALUES (%s) RETURNING id",
            (source_id,))
        run_id = cur.fetchone()["id"]
    conn.commit()
    return run_id


def finalizar_run(conn: psycopg.Connection, run_id: int, status: str,
                  completeness: str, pagination_complete: bool | None = None,
                  jobs_found: int = 0, jobs_new: int = 0,
                  jobs_closed: int = 0, jobs_reactivated: int = 0,
                  http_status: int | None = None,
                  error: str | None = None, *,
                  commit: bool = True) -> None:
    with conn.cursor() as cur:
        cur.execute(
            """UPDATE crawler.runs SET finished_at=now(), status=%s,
                 completeness=%s, pagination_complete=%s, jobs_found=%s,
                 jobs_new=%s, jobs_closed=%s, jobs_reactivated=%s,
                 http_status=%s, error=%s
               WHERE id=%s""",
            (status, completeness, pagination_complete, jobs_found, jobs_new,
             jobs_closed, jobs_reactivated, http_status, error, run_id))
    if commit:
        conn.commit()


def retencao_fechadas(conn: psycopg.Connection, dias: int = 90,
                      apply: bool = False) -> int:
    """Vagas fechadas ha mais de `dias`: dry-run por padrao, so conta."""
    with conn.cursor() as cur:
        if apply:
            cur.execute(
                """DELETE FROM crawler.staging_jobs
                   WHERE state = 'closed' AND closed_at IS NOT NULL
                     AND closed_at < now() - make_interval(days => %s)
                   RETURNING identity_key""", (dias,))
        else:
            cur.execute(
                """SELECT count(*) AS n FROM crawler.staging_jobs
                   WHERE state = 'closed' AND closed_at IS NOT NULL
                     AND closed_at < now() - make_interval(days => %s)""",
                (dias,))
            return cur.fetchone()["n"]
        n = len(cur.fetchall())
    conn.commit()
    return n


def ultimas_checagens(conn: psycopg.Connection) -> dict[str, object]:
    """Nome da empresa (minusculo) -> ultima checagem de discovery."""
    with conn.cursor() as cur:
        cur.execute("SELECT lower(name) AS nome, last_checked_at "
                    "FROM crawler.companies WHERE last_checked_at IS NOT NULL")
        return {r["nome"]: r["last_checked_at"] for r in cur.fetchall()}


def salvar_cursor(conn: psycopg.Connection, source_id: int, pagina: int, *,
                  commit: bool = True) -> None:
    """Cursor da paginacao progressiva. Valor minimo 2 (inicio)."""
    with conn.cursor() as cur:
        cur.execute("UPDATE crawler.sources SET pagina_cursor = %s "
                    "WHERE id = %s", (max(2, int(pagina)), source_id))
    if commit:
        conn.commit()


def vagas_para_revalidar(conn: psycopg.Connection, source_id: int,
                         excluir: list[str], limite: int) -> list[dict]:
    """Vagas abertas que a rodada nao viu, as menos revalidadas primeiro."""
    with conn.cursor() as cur:
        cur.execute(
            """SELECT identity_key, url, external_id FROM crawler.staging_jobs
               WHERE source_id = %s AND state = 'active'
                 AND NOT (identity_key = ANY(%s))
               ORDER BY last_seen_at ASC LIMIT %s""",
            (source_id, excluir, limite))
        return cur.fetchall()


def aplicar_verificacoes(conn: psycopg.Connection, source_id: int,
                         verificacoes: tuple, limite: int = 3, *,
                         commit: bool = True) -> int:
    """Aplica a revalidacao por vaga. 'aberta' confirma; 'fechada' e
    prova explicita da fonte; 'ausente' (404 etc.) conta uma ausencia e
    so fecha apos `limite` rodadas, porque 404 isolado pode ser falha.
    Retorna quantas fechou agora."""
    fechadas = 0
    with conn.cursor() as cur:
        for chave, situacao in verificacoes:
            if situacao == "aberta":
                cur.execute(
                    """UPDATE crawler.staging_jobs SET last_seen_at=now(),
                         absent_runs=0, miss_count=0
                       WHERE source_id=%s AND identity_key=%s AND state='active'""",
                    (source_id, chave))
            elif situacao == "fechada":
                cur.execute(
                    """UPDATE crawler.staging_jobs SET state='closed',
                         closed_at=COALESCE(closed_at, now())
                       WHERE source_id=%s AND identity_key=%s AND state='active'
                       RETURNING identity_key""", (source_id, chave))
                fechadas += len(cur.fetchall())
            elif situacao == "ausente":
                cur.execute(
                    """UPDATE crawler.staging_jobs SET
                         miss_count=miss_count+1, absent_runs=absent_runs+1,
                         state=CASE WHEN miss_count+1 >= %s
                                    THEN 'closed' ELSE state END,
                         closed_at=CASE WHEN miss_count+1 >= %s
                                        THEN now() ELSE closed_at END
                       WHERE source_id=%s AND identity_key=%s AND state='active'
                       RETURNING (state = 'closed') AS fechou""",
                    (limite, limite, source_id, chave))
                fechadas += sum(1 for r in cur.fetchall() if r["fechou"])
    if commit:
        conn.commit()
    return fechadas


def datas_conhecidas(conn: psycopg.Connection, source_id: int
                     ) -> dict[str, tuple]:
    """Cache de datas do detalhe da fonte: {canonical_url: (posted_at,
    checked_at)}. Inclui as vagas ja gravadas com data, para nao baixar
    de novo o detalhe de vaga cuja data ja se sabe. checked_at so vem do
    cache (leitura do detalhe); last_seen_at nunca entra aqui."""
    with conn.cursor() as cur:
        cur.execute(
            """SELECT canonical_url, posted_at, checked_at
               FROM crawler.datas_detalhe WHERE source_id = %s""",
            (source_id,))
        cache = {r["canonical_url"]: (r["posted_at"], r["checked_at"])
                 for r in cur.fetchall()}
        cur.execute(
            """SELECT canonical_url, posted_at FROM crawler.staging_jobs
               WHERE source_id = %s AND posted_at IS NOT NULL
                 AND canonical_url IS NOT NULL""", (source_id,))
        for r in cur.fetchall():
            atual = cache.get(r["canonical_url"])
            if atual is None or atual[0] is None:
                cache[r["canonical_url"]] = (r["posted_at"], None)
    return cache


def gravar_datas_verificadas(conn: psycopg.Connection, source_id: int,
                             datas, *, commit: bool = True) -> None:
    """Grava o que a rodada leu no detalhe. Data desconhecida (None) nao
    apaga data conhecida e data mais nova nao substitui a mais antiga
    (recoleta nunca rejuvenesce); so renova checked_at."""
    with conn.cursor() as cur:
        for url, data in datas:
            cur.execute(
                """INSERT INTO crawler.datas_detalhe
                     (source_id, canonical_url, posted_at, checked_at)
                   VALUES (%s, %s, %s, now())
                   ON CONFLICT (source_id, canonical_url) DO UPDATE SET
                     posted_at = LEAST(EXCLUDED.posted_at,
                                       crawler.datas_detalhe.posted_at),
                     checked_at = now()""",
                (source_id, url, data))
    if commit:
        conn.commit()
