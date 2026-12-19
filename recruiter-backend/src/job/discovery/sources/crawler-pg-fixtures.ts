import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from 'pg';
import type { CrawlerSql } from './crawler';

/**
 * Banco descartável para os testes de contrato crawler x Postgres. Só o
 * `crawler-pg.spec.ts` e o `crawler-prisma.spec.ts` usam este arquivo.
 *
 * Dados SINTÉTICOS: `exemplo.example`, empresa-exemplo, nada real. Sobem as
 * migrations reais do job-crawler, na ordem, então o schema é o de produção.
 */

/** Vagas "Volume" criadas pelo contrato. */
export const VOLUME_MAX = 10_001;
/** Linhas legadas: duas com fonte e chave repetidas, duas sem fonte nem chave. */
export const LEGACY_ROWS = 4;

const VOLUME_SQL = `
  INSERT INTO crawler.staging_jobs (
    idempotency_key, source, source_key, identity_key, external_id,
    company, title, description, location, work_model, contract_type,
    seniority, salary_min, salary_max, salary_currency,
    url, normalized_url, original_url, canonical_url,
    content_hash, state, posted_at, last_seen_at
  )
  SELECT
    'volume-' || i, 'solides', 'solides', 'id:' || i, i::text,
    'Empresa Exemplo', 'Vaga Volume ' || i || ' Pessoa Desenvolvedora',
    'Descrição sintética ' || i, 'Remoto, Brasil', 'remoto', 'pj',
    'pleno', 9000, 11000, 'brl',
    'https://volume.example/vaga?id=' || i,
    'https://volume.example/vaga?id=' || i,
    'https://volume.example/vaga?id=' || i,
    'https://volume.example/vaga?id=' || i,
    'hash-volume-' || i, 'active', now(),
    now() - ((i % 7) * interval '1 minute')
  FROM generate_series(1, $1::int) AS i`;

const LEGACY_SQL = `
  INSERT INTO crawler.staging_jobs (
    idempotency_key, source, source_key, identity_key, external_id,
    company, title, description, location, work_model, contract_type,
    seniority, salary_min, salary_max, salary_currency,
    url, normalized_url, original_url, canonical_url,
    content_hash, state, posted_at, last_seen_at
  )
  SELECT
    'legado-' || k.nome, 'legado', k.source_key, k.identity_key, NULL,
    'Empresa Exemplo', 'Vaga Legado ' || k.nome, 'Sintética', 'Remoto, Brasil',
    'remoto', 'pj', 'pleno', NULL, NULL, NULL,
    k.url, k.url, k.url, k.url,
    'hash-legado-' || k.nome, 'active', now(),
    timestamptz '2026-12-10 12:00:00.123456+00'
  FROM (VALUES
    ('a', 'legado', 'url:legado', 'https://legado.example/vaga?id=a'),
    ('b', 'legado', 'url:legado', 'https://legado.example/vaga?id=b'),
    ('c', NULL, NULL, 'https://legado.example/vaga?id=c'),
    ('d', NULL, NULL, 'https://legado.example/vaga?id=d')
  ) AS k(nome, source_key, identity_key, url)`;

export interface BancoDeTeste {
  /** URL do banco descartável, pronta para `pg` ou Prisma. */
  url: string;
  client: Client;
  /** Segunda conexão: atualiza a staging enquanto a rodada lê. */
  writer: Client;
  drop(): Promise<void>;
}

/** Cria o banco, aplica as migrations reais e semeia volume e legado. */
export async function criarBancoDeTeste(
  adminUrl: string,
  options: { volume?: boolean } = {},
): Promise<BancoDeTeste> {
  const dbName = `crawler_contrato_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
  const admin = new Client({ connectionString: adminUrl });

  await admin.connect();
  await admin.query(`CREATE DATABASE "${dbName}"`);

  const url = new URL(adminUrl);
  url.pathname = `/${dbName}`;

  const client = new Client({ connectionString: url.toString() });
  const writer = new Client({ connectionString: url.toString() });
  await client.connect();
  await writer.connect();

  const migrationsDir = join(
    __dirname,
    '../../../../../job-crawler/migrations',
  );
  const files = readdirSync(migrationsDir)
    .filter((name) => name.endsWith('.sql'))
    .sort();

  for (const file of files) {
    await client.query(readFileSync(join(migrationsDir, file), 'utf8'));
  }

  if (options.volume !== false) {
    await client.query(VOLUME_SQL, [VOLUME_MAX]);
    await client.query(LEGACY_SQL);
  }

  return {
    url: url.toString(),
    client,
    writer,
    async drop() {
      await writer.end();
      await client.end();
      await admin.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
      await admin.end();
    },
  };
}

/** Os comandos de `CrawlerSql` executados numa conexão `pg`. */
export function sqlDoPg(
  client: Client,
  onQuery?: (sql: string) => Promise<void> | void,
): CrawlerSql {
  return {
    async execute(sql, params = []) {
      const result = await client.query(sql, params);

      return result.rowCount;
    },
    async query(sql, params = []) {
      await onQuery?.(sql);

      return (await client.query(sql, params)).rows as unknown[];
    },
  };
}
