-- Cache da data de publicacao lida no detalhe da vaga (site proprio).
-- Idempotente. Evita baixar a pagina de cada vaga sem data a cada rodada:
-- data conhecida nao e buscada de novo; detalhe lido sem data (posted_at
-- NULL) so e relido depois do prazo de rechecagem (checked_at).
-- checked_at e quando o DETALHE foi lido, nunca a data de publicacao.
CREATE TABLE IF NOT EXISTS crawler.datas_detalhe (
  source_id     int         NOT NULL
                REFERENCES crawler.sources(id) ON DELETE CASCADE,
  canonical_url text        NOT NULL,
  posted_at     timestamptz,
  checked_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (source_id, canonical_url)
);
