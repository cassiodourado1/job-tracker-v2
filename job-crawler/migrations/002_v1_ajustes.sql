-- Ajustes v1 aprovados (GPT + Claude, 2026-12-17). Idempotente.
-- Identidade estavel, ciclo de vida, view-contrato crawler.v1_jobs,
-- leitura do tracker (job_tracker) com default privileges.
-- Todos os timestamps: timestamptz (UTC na aplicacao).

-- ---------- staging_jobs: identidade e ciclo de vida ----------
ALTER TABLE crawler.staging_jobs
  ADD COLUMN IF NOT EXISTS source_id       bigint,
  ADD COLUMN IF NOT EXISTS source_key      text,
  ADD COLUMN IF NOT EXISTS identity_key    text,
  ADD COLUMN IF NOT EXISTS original_url    text,
  ADD COLUMN IF NOT EXISTS canonical_url   text,
  ADD COLUMN IF NOT EXISTS seniority       text,
  ADD COLUMN IF NOT EXISTS salary_min      integer,
  ADD COLUMN IF NOT EXISTS salary_max      integer,
  ADD COLUMN IF NOT EXISTS salary_currency text,
  ADD COLUMN IF NOT EXISTS posted_at       timestamptz,
  ADD COLUMN IF NOT EXISTS closed_at       timestamptz,
  ADD COLUMN IF NOT EXISTS miss_count      int NOT NULL DEFAULT 0;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                 WHERE conname = 'staging_jobs_source_fk'
                   AND conrelid = 'crawler.staging_jobs'::regclass) THEN
    ALTER TABLE crawler.staging_jobs
      ADD CONSTRAINT staging_jobs_source_fk
      FOREIGN KEY (source_id) REFERENCES crawler.sources(id) ON DELETE SET NULL;
  END IF;
END $$;

-- Backfill das linhas legadas (nao inventa dado: deriva do que ja existe).
UPDATE crawler.staging_jobs SET
  identity_key  = COALESCE(identity_key,
                    CASE WHEN external_id IS NOT NULL AND external_id <> ''
                         THEN 'id:' || external_id
                         ELSE 'url:' || normalized_url END),
  original_url  = COALESCE(original_url, url),
  canonical_url = COALESCE(canonical_url, normalized_url),
  source_key    = COALESCE(source_key, regexp_replace(source, '^crawler:', '')),
  posted_at     = COALESCE(posted_at, published_at),
  miss_count    = GREATEST(miss_count, absent_runs),
  closed_at     = CASE WHEN state = 'closed' THEN COALESCE(closed_at, last_seen_at)
                       ELSE closed_at END;

-- source_id legado: casa empresa -> fonte somente quando ha exatamente uma.
UPDATE crawler.staging_jobs j SET source_id = m.source_id
FROM (
  SELECT c.name AS company_name, min(s.id) AS source_id
  FROM crawler.companies c JOIN crawler.sources s ON s.company_id = c.id
  GROUP BY c.name HAVING count(*) = 1
) m
WHERE j.source_id IS NULL AND j.company = m.company_name;

-- Dedupe antes da unicidade: mantem a observacao mais antiga.
DELETE FROM crawler.staging_jobs a
USING crawler.staging_jobs b
WHERE a.source_id IS NOT NULL AND a.source_id = b.source_id
  AND a.identity_key = b.identity_key
  AND (a.first_seen_at, a.idempotency_key) > (b.first_seen_at, b.idempotency_key);

-- UNIQUE (source_id, identity_key). Parcial: linhas legadas sem fonte
-- (source_id NULL) nao colidem; coleta nova sempre grava source_id.
CREATE UNIQUE INDEX IF NOT EXISTS staging_jobs_source_identity_uidx
  ON crawler.staging_jobs (source_id, identity_key)
  WHERE source_id IS NOT NULL AND identity_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS staging_jobs_state_seen_idx
  ON crawler.staging_jobs (state, last_seen_at DESC);
CREATE INDEX IF NOT EXISTS staging_jobs_source_state_idx
  ON crawler.staging_jobs (source_id, state);
CREATE INDEX IF NOT EXISTS staging_jobs_closed_idx
  ON crawler.staging_jobs (closed_at) WHERE state = 'closed';

-- Filtro de texto do tracker (fetch limitado): tsvector + trigram se der.
CREATE INDEX IF NOT EXISTS staging_jobs_search_idx
  ON crawler.staging_jobs USING gin (
    to_tsvector('portuguese',
      coalesce(title,'') || ' ' || coalesce(company,'') || ' ' ||
      coalesce(description,'')));
DO $$ BEGIN
  BEGIN
    CREATE EXTENSION IF NOT EXISTS pg_trgm;
  EXCEPTION WHEN OTHERS THEN
    RAISE NOTICE 'pg_trgm indisponivel, seguindo sem trigram: %', SQLERRM;
  END;
END $$;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_trgm') THEN
    EXECUTE 'CREATE INDEX IF NOT EXISTS staging_jobs_title_trgm_idx
             ON crawler.staging_jobs USING gin (title gin_trgm_ops)';
    EXECUTE 'CREATE INDEX IF NOT EXISTS staging_jobs_company_trgm_idx
             ON crawler.staging_jobs USING gin (company gin_trgm_ops)';
  END IF;
END $$;

-- ---------- runs: completude da coleta ----------
ALTER TABLE crawler.runs
  ADD COLUMN IF NOT EXISTS completeness        text NOT NULL DEFAULT 'unknown',
  ADD COLUMN IF NOT EXISTS pagination_complete boolean,
  ADD COLUMN IF NOT EXISTS jobs_closed         int NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS jobs_reactivated    int NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS http_status         int;

UPDATE crawler.runs SET completeness = CASE
    WHEN status = 'ok' THEN 'complete'
    WHEN status = 'blocked' THEN 'blocked'
    WHEN status IS NULL THEN 'unknown'
    ELSE 'failed' END
WHERE completeness = 'unknown';

-- ---------- contrato de leitura: view versionada ----------
-- O tracker le SOMENTE esta view (com filtro de termo/status/frescor e LIMIT
-- no lado dele). A tabela staging pode mudar; a view e o contrato v1.
CREATE OR REPLACE VIEW crawler.v1_jobs AS
SELECT
  j.source_id,
  j.source_key,
  'crawler-' || j.source_key AS source,
  j.identity_key,
  j.external_id,
  j.original_url,
  j.canonical_url,
  j.canonical_url AS url,
  j.company,
  j.title,
  j.description,
  j.location,
  j.work_model,
  j.contract_type,
  j.seniority,
  j.salary_min,
  j.salary_max,
  j.salary_currency,
  j.salary_text,
  j.posted_at,
  j.first_seen_at,
  j.last_seen_at,
  j.closed_at,
  j.miss_count,
  j.state AS status,
  j.content_hash,
  j.contract_version,
  to_tsvector('portuguese',
    coalesce(j.title,'') || ' ' || coalesce(j.company,'') || ' ' ||
    coalesce(j.description,'')) AS search_vector
FROM crawler.staging_jobs j;

-- ---------- permissoes: tracker so le, inclusive tabelas futuras ----------
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'job_tracker') THEN
    EXECUTE 'GRANT USAGE ON SCHEMA crawler TO job_tracker';
    EXECUTE 'GRANT SELECT ON ALL TABLES IN SCHEMA crawler TO job_tracker';
    -- Tabelas/views futuras criadas pelo crawler ja nascem legiveis.
    EXECUTE 'ALTER DEFAULT PRIVILEGES FOR ROLE crawler IN SCHEMA crawler
             GRANT SELECT ON TABLES TO job_tracker';
  ELSE
    RAISE NOTICE 'role job_tracker ausente; grants pulados';
  END IF;
END $$;
