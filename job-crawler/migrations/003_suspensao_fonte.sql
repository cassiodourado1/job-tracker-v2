-- Suspensao e reagendamento de fonte (bloqueio explicito ou falha
-- temporaria). Idempotente. A politica (prazos, backoff, Retry-After)
-- fica em src/job_crawler/politica.py; aqui so o estado persistido.
-- Antes disto a fonte bloqueada voltava a fila na rodada seguinte e o
-- site era acessado de novo, o oposto de "suspender sem contornar".
ALTER TABLE crawler.sources
  ADD COLUMN IF NOT EXISTS suspended_until      timestamptz,
  -- http_403|captcha|robots|ssrf (explicito) ou
  -- http_429|http_503|dns|rede|robots_indisponivel (temporario)
  ADD COLUMN IF NOT EXISTS suspension_reason    text,
  ADD COLUMN IF NOT EXISTS suspension_detail    text,
  -- bloqueios/falhas seguidas; zera na primeira coleta ok
  ADD COLUMN IF NOT EXISTS consecutive_failures int NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS sources_suspended_idx
  ON crawler.sources (suspended_until) WHERE suspended_until IS NOT NULL;
