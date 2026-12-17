-- Schema crawler no Postgres central (banco central). Idempotente.
-- O crawler grava SO aqui; o job-tracker importa de staging_jobs.
CREATE SCHEMA IF NOT EXISTS crawler;

CREATE TABLE IF NOT EXISTS crawler.companies (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name        text NOT NULL,
  domain      text NOT NULL UNIQUE,
  careers_url text,
  platform    text,
  covered_by_tracker boolean NOT NULL DEFAULT false,
  status      text NOT NULL DEFAULT 'discovered',
  last_checked_at timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS crawler.sources (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id  bigint REFERENCES crawler.companies(id) ON DELETE CASCADE,
  kind        text NOT NULL,              -- json-ld|html|rss|solides|recruitee|...
  url         text NOT NULL UNIQUE,
  enabled     boolean NOT NULL DEFAULT true,
  interval_minutes int NOT NULL DEFAULT 720,
  last_run_at timestamptz,
  last_status text,
  etag        text,
  last_modified text,
  content_hash text,
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- Fila de coleta: FOR UPDATE SKIP LOCKED, heartbeat, tentativas com backoff.
CREATE TABLE IF NOT EXISTS crawler.crawl_jobs (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  source_id   bigint REFERENCES crawler.sources(id) ON DELETE CASCADE,
  kind        text NOT NULL DEFAULT 'collect',  -- discover|collect
  payload     jsonb NOT NULL DEFAULT '{}'::jsonb,
  status      text NOT NULL DEFAULT 'pending',  -- pending|running|done|failed|blocked
  attempts    int NOT NULL DEFAULT 0,
  max_attempts int NOT NULL DEFAULT 3,
  run_after   timestamptz NOT NULL DEFAULT now(),
  heartbeat_at timestamptz,
  last_error  text,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS crawl_jobs_pending_idx
  ON crawler.crawl_jobs (status, run_after) WHERE status = 'pending';

-- Staging de importacao: contrato v1, chave de idempotencia unica.
CREATE TABLE IF NOT EXISTS crawler.staging_jobs (
  idempotency_key text PRIMARY KEY,
  contract_version text NOT NULL DEFAULT '1',
  source      text NOT NULL,
  company     text NOT NULL,
  title       text NOT NULL,
  url         text NOT NULL,
  normalized_url text NOT NULL,
  external_id text,
  description text,
  location    text,
  work_model  text,
  contract_type text,
  salary_text text,
  published_at timestamptz,
  content_hash text NOT NULL,
  state       text NOT NULL DEFAULT 'active',  -- active|possibly-closed|closed
  absent_runs int NOT NULL DEFAULT 0,
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at  timestamptz NOT NULL DEFAULT now(),
  imported_at   timestamptz,                   -- preenchido pelo tracker ao importar
  payload     jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS staging_jobs_url_idx ON crawler.staging_jobs (normalized_url);
CREATE INDEX IF NOT EXISTS staging_jobs_pending_idx
  ON crawler.staging_jobs (imported_at) WHERE imported_at IS NULL;

CREATE TABLE IF NOT EXISTS crawler.runs (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  source_id   bigint REFERENCES crawler.sources(id) ON DELETE SET NULL,
  started_at  timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  status      text,
  jobs_found  int NOT NULL DEFAULT 0,
  jobs_new    int NOT NULL DEFAULT 0,
  error       text
);
