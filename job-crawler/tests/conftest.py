"""Fixture de Postgres real para os testes de integracao do banco.

Roda so com CRAWLER_TEST_DATABASE_URL (URL de um usuario que pode criar
banco, ex. o Postgres do docker compose ou o service da CI). Cada teste
ganha um banco novo, com as migrations aplicadas, apagado no fim. Sem a
variavel, os testes marcados com `pg` sao pulados e o resto roda igual.
"""
import os
import uuid
from pathlib import Path
from urllib.parse import urlsplit, urlunsplit

import pytest

URL_ADMIN = os.environ.get("CRAWLER_TEST_DATABASE_URL")
MIGRATIONS = Path(__file__).resolve().parents[1] / "migrations"


@pytest.fixture
def pg_url():
    if not URL_ADMIN:
        pytest.skip("CRAWLER_TEST_DATABASE_URL nao definida")
    import psycopg

    from job_crawler import db

    nome = f"crawler_teste_{uuid.uuid4().hex[:10]}"
    partes = urlsplit(URL_ADMIN)
    url = urlunsplit(partes._replace(path=f"/{nome}"))
    with psycopg.connect(URL_ADMIN, autocommit=True) as admin:
        admin.execute(f'CREATE DATABASE "{nome}"')
    try:
        with psycopg.connect(url) as conn:
            for arq in sorted(MIGRATIONS.glob("*.sql")):
                db.migrar(conn, arq.read_text(encoding="utf-8"))
        yield url
    finally:
        with psycopg.connect(URL_ADMIN, autocommit=True) as admin:
            admin.execute(f'DROP DATABASE IF EXISTS "{nome}" WITH (FORCE)')


@pytest.fixture
def pg(pg_url, monkeypatch):
    """Conexao do mesmo jeito que o cli abre (dict_row), no banco novo."""
    from job_crawler import db

    monkeypatch.setenv("DATABASE_URL", pg_url)
    conn = db.conectar()
    yield conn
    conn.close()
