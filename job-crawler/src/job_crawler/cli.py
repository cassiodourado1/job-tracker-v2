"""CLI: migrate | discover | collect | run-once | status.

Sem score/IA/dashboard. Coleta educada; bloqueio suspende a fonte.
"""
from __future__ import annotations

import argparse
import os
import sys
from pathlib import Path

import psycopg
import yaml

from . import db
from .adapters import ADAPTADORES
from .adapters_br import ADAPTADORES_BR
from .adapters_extra import ADAPTADORES_EXTRA, extrair_feed, extrair_jsonld_v2
from .adapters_mais import ADAPTADORES_MAIS
from .adapters_frente2 import ADAPTADORES_FRENTE2
from .adapters_novas import ADAPTADORES_NOVAS
from .adapters_centrais import ADAPTADORES_CENTRAIS
from .adapters_site import coletar_site_proprio

ADAPTADORES = {**ADAPTADORES, **ADAPTADORES_EXTRA, **ADAPTADORES_BR, **ADAPTADORES_MAIS, **ADAPTADORES_NOVAS, **ADAPTADORES_FRENTE2, **ADAPTADORES_CENTRAIS}
from .discovery import descobrir
from .extractors import extrair_html, extrair_jsonld, extrair_rss
from .http_client import BlockedError, FalhaTemporaria, PoliteClient
from .models import ResultadoColeta

RAIZ = Path(__file__).resolve().parents[2]


def _carregar_env() -> None:
    env = RAIZ / ".env"
    if not env.exists():
        return
    for linha in env.read_text(encoding="utf-8").splitlines():
        linha = linha.strip()
        if linha and not linha.startswith("#") and "=" in linha:
            chave, valor = linha.split("=", 1)
            os.environ.setdefault(chave.strip(), valor.strip().strip('"'))


def _seeds(caminho: str) -> list[dict]:
    dados = yaml.safe_load(Path(caminho).read_text(encoding="utf-8")) or {}
    vistos, seeds = set(), []
    for seed in dados.get("companies", []):
        chave = (str(seed.get("name", "")).strip().lower(),
                 str(seed.get("url", "")).strip().lower().rstrip("/"))
        if chave in vistos:
            continue
        vistos.add(chave)
        seeds.append(seed)
    return seeds


def cmd_migrate(_args) -> int:
    arquivos = sorted((RAIZ / "migrations").glob("*.sql"))
    with db.conectar() as conn:
        for arq in arquivos:
            db.migrar(conn, arq.read_text(encoding="utf-8"))
            print(f"migration {arq.name} ok")
    print("schema crawler ok")
    return 0


def cmd_retention(args) -> int:
    with db.conectar() as conn:
        n = db.retencao_fechadas(conn, dias=args.days, apply=args.apply)
    modo = "removidas" if args.apply else "seriam removidas (dry-run)"
    print(f"fechadas ha mais de {args.days}d: {n} {modo}")
    return 0


def cmd_discover(args) -> int:
    client = PoliteClient()
    limite = int(os.environ.get("CRAWLER_MAX_COMPANIES_PER_RUN", "2000"))
    try:
        with db.conectar() as conn:
            for seed in _seeds(args.config)[:limite]:
                empresa = descobrir(client, seed["name"], seed["url"])
                db.upsert_company(conn, empresa)
                print(f"{empresa.status:12} {empresa.platform or '-':16} "
                      f"{empresa.name} {empresa.careers_url or ''}")
    finally:
        client.close()
    return 0


def _coletar_fonte(client: PoliteClient, fonte: dict) -> ResultadoColeta:
    """Normaliza list|ResultadoColeta: list (adaptador de pagina unica
    ou extrator generico) e coleta completa; adaptador paginado que
    bateu no teto sem marcador de fim devolve completa=False."""
    nome = fonte.get("company_name") or fonte["url"]
    if fonte["kind"] in ("site-proprio", "json-ld", "html"):
        return coletar_site_proprio(client, fonte["url"], nome)
    adaptador = ADAPTADORES.get(fonte["kind"])
    if adaptador:
        resultado = adaptador(client, fonte["url"], nome)
        if isinstance(resultado, ResultadoColeta):
            return resultado
        return ResultadoColeta(list(resultado), completa=True)
    status, final, texto = client.get(fonte["url"])
    if status != 200:
        raise RuntimeError(f"HTTP {status} em {fonte['url']}")
    vagas = extrair_jsonld_v2(texto, final, nome) or extrair_jsonld(texto, final, nome)
    if not vagas and fonte["kind"] in ("rss", "atom", "feed"):
        vagas = extrair_feed(texto, nome) or extrair_rss(texto, nome)
    if not vagas:
        vagas = extrair_html(texto, final, nome,
                             source=f"crawler:{fonte['kind']}")
    return ResultadoColeta(vagas, completa=True)


def cmd_run_once(args) -> int:
    """Processa a fila: cada fonte numa transacao propria.

    Isolamento: a coleta (rede) roda sem transacao aberta; a gravacao de
    uma fonte (vagas, ausencias, estado da fonte, run e job) e um bloco
    so, com commit no fim ou rollback inteiro. Falha numa fonte nunca
    deixa a conexao abortada para as seguintes; so a conexao perdida de
    vez interrompe a rodada (codigo 1).
    """
    client = PoliteClient()
    processados = 0
    try:
        with db.conectar() as conn:
            orfaos = db.recuperar_runs_interrompidos(conn)
            if orfaos:
                print(f"runs interrompidos fechados como failed: {orfaos}",
                      file=sys.stderr)
            db.enfileirar_coletas(conn, force=args.force)
            while processados < args.max_jobs:
                job = db.pegar_job(conn)
                if not job:
                    break
                processados += 1
                try:
                    _processar_job(conn, client, job)
                except psycopg.Error as e:
                    # Ate o registro da falha deu erro de banco.
                    if not _conexao_usavel(conn):
                        return _banco_caiu(conn, processados, e)
                    print(f"erro de banco ao registrar job {job['id']}: "
                          f"{e}", file=sys.stderr)
    finally:
        client.close()
    print(f"jobs processados: {processados}")
    return 0


def _processar_job(conn, client: PoliteClient, job: dict) -> None:
    with conn.cursor() as cur:
        cur.execute(
            """SELECT s.*, c.name AS company_name FROM crawler.sources s
               LEFT JOIN crawler.companies c ON c.id = s.company_id
               WHERE s.id = %s""", (job["source_id"],))
        fonte = cur.fetchone()
    # Fecha a transacao de leitura: a coleta pode levar minutos e nao
    # deve segurar transacao aberta (idle in transaction) no servidor.
    conn.commit()
    if fonte is None:  # fonte apagada depois de enfileirada
        db.concluir_job(conn, job["id"], "failed", "fonte removida")
        return
    # Commit proprio: se o processo morrer daqui em diante, o run aberto
    # e fechado como interrompido na proxima rodada.
    run_id = db.iniciar_run(conn, fonte["id"])
    try:
        resultado = _coletar_fonte(client, fonte)
    except (BlockedError, FalhaTemporaria) as e:
        _registrar_suspensao(conn, fonte, run_id, job, e)
        return
    except Exception as e:  # isola falha da fonte
        _registrar_falha(conn, fonte, run_id, job, e)
        return
    try:
        _persistir(conn, fonte, run_id, job, resultado)
    except Exception as e:
        # Nada desta fonte fica gravado pela metade: rollback de vagas,
        # ausencias e estado juntos, e a nova tentativa parte do zero
        # (upsert por identidade = mesmo resultado).
        conn.rollback()
        _registrar_falha(conn, fonte, run_id, job, e, fase="gravacao")


def _persistir(conn, fonte: dict, run_id: int, job: dict,
               resultado: ResultadoColeta) -> None:
    """Grava a coleta de uma fonte numa transacao so (commit no fim)."""
    vagas, completa = resultado.vagas, resultado.completa
    ativas_antes = db.contar_ativas(conn, fonte["id"])
    total, novas, reativadas, fechadas_exp = db.gravar_vagas(
        conn, vagas, source_id=fonte["id"], commit=False)
    # Coleta parcial (teto de paginacao sem marcador de fim) ou queda
    # anormal: ausencia nao prova encerramento, fechamento suspenso.
    anomalia = db.queda_anormal(ativas_antes, total)
    sucesso = completa and not anomalia
    fechadas_aus = db.registrar_ausencias(
        conn, fonte["id"], [v.identity_key for v in vagas],
        complete=sucesso, commit=False)
    motivos = []
    if not completa:
        motivos.append(resultado.motivo or "coleta parcial: paginacao nao "
                       "concluida; fechamento por ausencia suspenso")
    if anomalia:
        motivos.append("queda anormal: fechamento suspenso")
    erro = "; ".join(motivos) or None
    # Coleta incompleta nao conta como execucao bem-sucedida: run, job e
    # fonte ficam 'partial', mesmo com as vagas vistas gravadas.
    status = "ok" if sucesso else "partial"
    db.fonte_ok(conn, fonte["id"], status)
    db.finalizar_run(
        conn, run_id, status, "complete" if sucesso else "partial",
        pagination_complete=completa, jobs_found=total, jobs_new=novas,
        jobs_closed=fechadas_exp + fechadas_aus,
        jobs_reactivated=reativadas, http_status=200, error=erro,
        commit=False)
    db.concluir_job(conn, job["id"], "done" if sucesso else "partial", erro,
                    commit=False)
    conn.commit()
    print(f"{status} {fonte['url']} vagas={total} novas={novas} "
          f"reativadas={reativadas} fechadas={fechadas_exp + fechadas_aus}"
          f"{' PARCIAL' if not completa else ''}"
          f"{' ANOMALIA' if anomalia else ''}")


def _registrar_suspensao(conn, fonte: dict, run_id: int, job: dict,
                         e: BlockedError | FalhaTemporaria) -> None:
    # Bloqueio explicito suspende por dias; falha temporaria reagenda em
    # horas respeitando Retry-After. Em nenhum caso a rodada insiste.
    conn.rollback()
    susp = db.suspender_fonte(conn, fonte["id"], e.motivo, str(e),
                              getattr(e, "retry_after", None), commit=False)
    bloqueio = susp["estado"] == "blocked"
    erro = f"{e.motivo}: {e}"
    db.finalizar_run(conn, run_id, susp["estado"],
                     "blocked" if bloqueio else "failed", error=erro,
                     commit=False)
    db.concluir_job(conn, job["id"], susp["estado"], erro, commit=False)
    conn.commit()
    print(f"{'bloqueado' if bloqueio else 'adiado'} {fonte['url']} "
          f"[{e.motivo}] ate {susp['ate']} ({susp['consecutivos']}a "
          f"seguida): {e}", file=sys.stderr)


def _registrar_falha(conn, fonte: dict, run_id: int, job: dict,
                     e: Exception, fase: str = "coleta") -> None:
    # rollback antes de gravar: um erro de SQL deixa a transacao
    # abortada, e sem isso o finalizar_run levantava
    # InFailedSqlTransaction e derrubava a rodada inteira.
    conn.rollback()
    erro = f"{fase}: {type(e).__name__}: {e}"
    db.finalizar_run(conn, run_id, "failed", "failed", error=erro,
                     commit=False)
    db.concluir_job(conn, job["id"], "failed", erro, commit=False)
    conn.commit()
    print(f"falha {fonte['url']}: {erro}", file=sys.stderr)


def _conexao_usavel(conn) -> bool:
    """Depois de um psycopg.Error: a conexao ainda serve para a proxima
    fonte? Erro de SQL sim (rollback limpa); conexao perdida nao."""
    if conn.closed or getattr(conn, "broken", False):
        return False
    try:
        conn.rollback()
    except psycopg.Error:
        return False
    return True


def _banco_caiu(conn, processados: int, erro: Exception) -> int:
    """Conexao perdida (banco fora, tunel caiu). Continuar so geraria um
    erro por fonte; para com codigo != 0 para o systemd registrar a
    falha. O job fica 'running' e o pegar_job o devolve a fila em 15
    min; o run aberto e fechado como interrompido na proxima rodada."""
    try:
        # Fecha ja: o __exit__ do `with` tentaria commit numa conexao
        # quebrada e trocaria esta mensagem por um traceback.
        conn.close()
    except Exception:
        pass
    print(f"banco indisponivel, rodada interrompida: {erro}",
          file=sys.stderr)
    print(f"jobs processados: {processados}")
    return 1


def cmd_status(_args) -> int:
    with db.conectar() as conn, conn.cursor() as cur:
        for rotulo, sql in [
            ("empresas", "SELECT status, count(*) n FROM crawler.companies GROUP BY 1"),
            ("fontes", "SELECT kind, count(*) n FROM crawler.sources WHERE enabled GROUP BY 1"),
            ("staging", "SELECT state, count(*) n FROM crawler.staging_jobs GROUP BY 1"),
            ("v1_jobs", "SELECT status, count(*) n FROM crawler.v1_jobs GROUP BY 1"),
            ("runs", "SELECT completeness, count(*) n FROM crawler.runs GROUP BY 1"),
            ("fila", "SELECT status, count(*) n FROM crawler.crawl_jobs GROUP BY 1"),
            ("suspensas", "SELECT suspension_reason, count(*) n, max(suspended_until) ate "
                          "FROM crawler.sources WHERE suspended_until > now() GROUP BY 1"),
        ]:
            cur.execute(sql)
            print(rotulo, cur.fetchall())
    return 0


def main(argv: list[str] | None = None) -> int:
    _carregar_env()
    ap = argparse.ArgumentParser(prog="job-crawler")
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("migrate").set_defaults(fn=cmd_migrate)
    d = sub.add_parser("discover")
    d.add_argument("--config", default=str(RAIZ / "config" / "companies.yaml"))
    d.set_defaults(fn=cmd_discover)
    r = sub.add_parser("run-once")
    r.add_argument("--max-jobs", type=int, default=20)
    r.add_argument("--force", action="store_true", help="recoletar mesmo sem vencer")
    r.set_defaults(fn=cmd_run_once)
    sub.add_parser("status").set_defaults(fn=cmd_status)
    ret = sub.add_parser("retention", help="fechadas antigas (dry-run padrao)")
    ret.add_argument("--days", type=int, default=90)
    ret.add_argument("--apply", action="store_true")
    ret.set_defaults(fn=cmd_retention)
    args = ap.parse_args(argv)
    return args.fn(args)


if __name__ == "__main__":
    raise SystemExit(main())
