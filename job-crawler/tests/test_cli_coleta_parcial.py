"""cli: coleta parcial (completa=False) nao fecha por ausencia e o run
fica partial/pagination_complete=False com error explicando; coleta
completa normal fecha (complete=True) e run complete."""
from types import SimpleNamespace

from job_crawler import cli
from job_crawler.models import JobRecord, ResultadoColeta


def _vaga(i):
    return JobRecord(source="crawler:mock", company="Exemplo",
                     title=f"Dev {i}", url=f"https://exemplo.example/v/{i}",
                     external_id=str(i))


class _CurFake:
    def __init__(self, conn):
        self.conn = conn

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False

    def execute(self, sql, params=None):
        self.conn.sqls.append(sql)

    def fetchall(self):
        return []

    def fetchone(self):
        return {"id": 7, "kind": "mock", "url": "https://exemplo.example/jobs",
                "company_name": "Exemplo"}


class _ConnFake:
    def __init__(self):
        self.sqls = []

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False

    def cursor(self):
        return _CurFake(self)

    def commit(self):
        pass

    def rollback(self):
        pass


class _ClienteFake:
    def close(self):
        pass


def _rodar(monkeypatch, resultado):
    """cmd_run_once com db mockado; retorna chamadas registradas."""
    chamadas = {}
    jobs = [{"id": 1, "source_id": 7}]

    monkeypatch.setattr(cli, "PoliteClient", _ClienteFake)
    monkeypatch.setattr(cli, "ADAPTADORES",
                        {"mock": lambda client, url, nome: resultado})
    monkeypatch.setattr(cli.db, "conectar", lambda: _ConnFake())
    monkeypatch.setattr(cli.db, "enfileirar_coletas",
                        lambda conn, force=False: 1)
    monkeypatch.setattr(cli.db, "pegar_job",
                        lambda conn: jobs.pop(0) if jobs else None)
    monkeypatch.setattr(cli.db, "iniciar_run", lambda conn, sid: 99)
    monkeypatch.setattr(cli.db, "contar_ativas", lambda conn, sid: 61)
    monkeypatch.setattr(
        cli.db, "gravar_vagas",
        lambda conn, vagas, source_id=None, commit=True: (len(vagas), 0, 0, 0))
    monkeypatch.setattr(cli.db, "recuperar_runs_interrompidos",
                        lambda conn: 0)
    monkeypatch.setattr(cli.db, "fonte_ok",
                        lambda conn, sid, status="ok":
                        chamadas.__setitem__("fonte", status))

    def registrar(conn, sid, presentes, complete, commit=True):
        chamadas["complete"] = complete
        chamadas["presentes"] = presentes
        return 0 if not complete else 1

    def finalizar(conn, run_id, status, completeness, commit=True, **kw):
        chamadas["status"] = status
        chamadas["completeness"] = completeness
        chamadas.update(kw)

    monkeypatch.setattr(cli.db, "registrar_ausencias", registrar)
    monkeypatch.setattr(cli.db, "finalizar_run", finalizar)
    monkeypatch.setattr(cli.db, "concluir_job",
                        lambda conn, jid, status, erro=None, commit=True:
                        chamadas.__setitem__("job", status))

    assert cli.cmd_run_once(SimpleNamespace(force=False, max_jobs=20)) == 0
    return chamadas


def test_run_once_parcial_nao_fecha_e_explica(monkeypatch):
    # 60 de 61 vagas (cap): parcial -> registrar_ausencias complete=False.
    resultado = ResultadoColeta(
        [_vaga(i) for i in range(60)], completa=False,
        motivo="coleta parcial: teto atingido sem marcador de fim; "
               "fechamento por ausencia suspenso")
    chamadas = _rodar(monkeypatch, resultado)
    assert chamadas["complete"] is False
    assert chamadas["completeness"] == "partial"
    # Coleta incompleta nao conta como execucao bem-sucedida.
    assert (chamadas["status"], chamadas["job"], chamadas["fonte"]) == (
        "partial", "partial", "partial")
    assert chamadas["pagination_complete"] is False
    assert "parcial" in chamadas["error"]
    assert chamadas["jobs_closed"] == 0
    assert len(chamadas["presentes"]) == 60


def test_run_once_completa_normal(monkeypatch):
    resultado = ResultadoColeta([_vaga(i) for i in range(61)], completa=True)
    chamadas = _rodar(monkeypatch, resultado)
    assert chamadas["complete"] is True
    assert chamadas["completeness"] == "complete"
    assert (chamadas["status"], chamadas["job"], chamadas["fonte"]) == (
        "ok", "done", "ok")
    assert chamadas["pagination_complete"] is True
    assert chamadas["error"] is None


def test_coletar_fonte_normaliza_list_como_completa(monkeypatch):
    # Adaptador de pagina unica retornando list -> coleta completa.
    monkeypatch.setattr(cli, "ADAPTADORES",
                        {"mock": lambda client, url, nome: [_vaga(1)]})
    resultado = cli._coletar_fonte(
        _ClienteFake(), {"kind": "mock", "url": "https://exemplo.example/j",
                         "company_name": "Exemplo"})
    assert isinstance(resultado, ResultadoColeta)
    assert resultado.completa is True and len(resultado.vagas) == 1
