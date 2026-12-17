from pathlib import Path

from job_crawler.discovery import detectar_plataforma, tem_jsonld_vaga
from job_crawler.extractors import extrair_html, extrair_jsonld, extrair_rss
from job_crawler.models import JobRecord, normalize_url

FIX = Path(__file__).parent / "fixtures"


def test_normalize_url_remove_tracking_preserva_id():
    assert normalize_url("https://Exemplo.com/vaga/1?utm_source=x&id=9") == \
        "https://exemplo.com/vaga/1?id=9"


def test_idempotencia():
    a = JobRecord(source="crawler:solides", company="X", title="Dev",
                  url="https://exemplo.example/vaga/1?utm_medium=y")
    b = JobRecord(source="crawler:solides", company="X", title="Dev",
                  url="https://exemplo.example/vaga/1")
    assert a.idempotency_key == b.idempotency_key
    c = JobRecord(source="crawler:solides", company="X", title="Dev",
                  url="https://exemplo.example/vaga/2", external_id="2")
    assert c.idempotency_key == "crawler:solides:2"


def test_detectar_plataforma():
    assert detectar_plataforma("https://empresa.gupy.io") == ("gupy", True)
    assert detectar_plataforma("https://empresa.vagas.solides.com.br") == ("solides", False)
    assert detectar_plataforma("https://justdigitalbr.recruitee.com") == ("recruitee", False)
    assert detectar_plataforma("https://exemplo.com.br") == (None, False)


def test_jsonld():
    html = (FIX / "jsonld.html").read_text()
    assert tem_jsonld_vaga(html)
    vagas = extrair_jsonld(html, "https://exemplo.example/carreiras", "Fallback")
    assert len(vagas) == 1
    v = vagas[0]
    assert v.title == "Desenvolvedor Drupal Pleno"
    assert v.company == "Agencia Exemplo"
    assert v.work_model == "remoto"
    assert v.external_id == "123"
    assert "utm_source" not in v.normalized_url


def test_html_listagem():
    vagas = extrair_html((FIX / "listagem.html").read_text(),
                         "https://exemplo.example/carreiras", "Exemplo")
    assert len(vagas) == 2
    assert vagas[0].title == "Desenvolvedor WordPress Remoto"


def test_rss():
    vagas = extrair_rss((FIX / "feed.xml").read_text(), "Exemplo")
    assert len(vagas) == 1 and vagas[0].external_id == "9"


# ---------- ajustes v1 (GPT + Claude) ----------
from datetime import datetime, timezone

from job_crawler import db as dbmod


def test_identity_key_id_e_url():
    com_id = JobRecord(source="crawler:solides", source_id=7, company="X",
                       title="Dev", url="https://exemplo.example/v?id=9",
                       external_id="9")
    assert com_id.identity_key == "id:9"
    assert com_id.canonical_url == "https://exemplo.example/v?id=9"
    assert com_id.original_url == "https://exemplo.example/v?id=9"
    assert com_id.source_key == "solides"
    sem_id = JobRecord(source="crawler:site-proprio", company="X",
                       title="Dev", url="https://exemplo.example/vaga/1?utm_source=a")
    assert sem_id.identity_key == "url:https://exemplo.example/vaga/1"


def test_mesmo_external_id_boards_distintos_nao_colidem():
    a = JobRecord(source="crawler:solides", source_id=1, company="A",
                  title="Dev", url="https://a.example/v/1", external_id="1")
    b = JobRecord(source="crawler:solides", source_id=2, company="B",
                  title="Dev", url="https://b.example/v/1", external_id="1")
    assert a.identity_key == b.identity_key == "id:1"
    assert a.idempotency_key != b.idempotency_key


def test_published_at_naive_vira_utc():
    v = JobRecord(source="crawler:rss", company="X", title="Dev",
                  url="https://exemplo.example/v/1",
                  published_at=datetime(2026, 12, 1, 10, 0))
    assert v.published_at.tzinfo == timezone.utc
    assert v.published_at.hour == 10


def test_queda_anormal():
    assert dbmod.queda_anormal(14, 0)
    assert dbmod.queda_anormal(20, 5)
    assert not dbmod.queda_anormal(20, 15)
    assert not dbmod.queda_anormal(0, 0)
    assert not dbmod.queda_anormal(3, 2)


class _CurFake:
    def __init__(self, conn):
        self.conn = conn

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False

    def execute(self, sql, params=None):
        self.conn.sqls.append((sql, params))

    def fetchone(self):
        return {"n": 3}

    def fetchall(self):
        return []


class _ConnFake:
    def __init__(self):
        self.sqls = []
        self.commits = 0

    def cursor(self):
        return _CurFake(self)

    def commit(self):
        self.commits += 1


def test_ausencia_coleta_parcial_nao_fecha():
    conn = _ConnFake()
    assert dbmod.registrar_ausencias(conn, 1, ["id:1"], complete=False) == 0
    assert conn.sqls == []  # nem incrementa miss_count


def test_retencao_dry_run_nao_apaga():
    conn = _ConnFake()
    assert dbmod.retencao_fechadas(conn, dias=90, apply=False) == 3
    assert "DELETE" not in conn.sqls[0][0]
    assert conn.commits == 0


def test_jsonld_valid_through_passado_fecha():
    html = """<script type="application/ld+json">
    {"@type":"JobPosting","title":"Dev","url":"https://exemplo.example/v/1",
     "validThrough":"2020-01-01T00:00:00Z"}</script>"""
    vagas = extrair_jsonld(html, "https://exemplo.example/carreiras", "X")
    assert vagas[0].explicit_closed is True


def test_migration_002_contrato():
    sql = (Path(__file__).parent.parent / "migrations"
           / "002_v1_ajustes.sql").read_text()
    for trecho in ["identity_key", "original_url", "closed_at", "miss_count",
                   "crawler.v1_jobs", "ALTER DEFAULT PRIVILEGES",
                   "staging_jobs_source_identity_uidx", "completeness",
                   "timestamptz"]:
        assert trecho in sql, trecho
