-- Cursor de paginacao progressiva das fontes centrais. Idempotente.
-- Proxima pagina a ler alem da 1a (a 1a e lida em toda rodada, para
-- achar vagas novas). 2 = comecar do inicio; valor salvo so muda
-- depois que a pagina foi gravada, na mesma transacao das vagas.
ALTER TABLE crawler.sources
  ADD COLUMN IF NOT EXISTS pagina_cursor int NOT NULL DEFAULT 2;
