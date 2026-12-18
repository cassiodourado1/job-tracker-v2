import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from 'pg';
import { CrawlerSource } from './crawler';

/**
 * Contrato backend x job-crawler contra Postgres de verdade.
 *
 * O teste de unidade (`crawler.spec.ts`) usa linhas falsas: se a view
 * `crawler.v1_jobs` mudar de coluna/tipo, ou a query daqui driftar dela,
 * ele continua verde e quem quebra é a rodada de descoberta. Aqui as
 * migrations reais do `job-crawler/` sobem num banco descartável, linhas
 * SINTÉTICAS (empresa-exemplo, exemplo.example — o repositório é público)
 * entram na staging e a leitura roda pelo mesmo SQL de produção.
 *
 * Roda só com `CRAWLER_TEST_DATABASE_URL` (usuário que pode criar banco:
 * o service da CI ou um Postgres local descartável — nunca produção).
 * Sem a variável, pula no dev local; na CI ela é obrigatória, para o
 * teste de contrato nunca sumir em silêncio se o service cair do workflow.
 */
const adminUrl = process.env.CRAWLER_TEST_DATABASE_URL;

if (!adminUrl && process.env.CI) {
  throw new Error(
    'CRAWLER_TEST_DATABASE_URL ausente na CI: o contrato crawler x backend ' +
      'tem de rodar contra o Postgres efêmero do ci.yml, não pular.',
  );
}

const describePg = adminUrl ? describe : describe.skip;

describePg('CrawlerSource x crawler.v1_jobs (Postgres real)', () => {
  let admin: Client;
  let client: Client;
  let dbName: string;

  beforeAll(async () => {
    dbName = `crawler_contrato_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
    admin = new Client({ connectionString: adminUrl });
    await admin.connect();
    await admin.query(`CREATE DATABASE "${dbName}"`);

    const url = new URL(adminUrl as string);
    url.pathname = `/${dbName}`;
    client = new Client({ connectionString: url.toString() });
    await client.connect();

    // Migrations reais do crawler, na ordem — é o schema que a produção
    // aplica na VM, não uma cópia mantida à mão neste teste.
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

    const insert = `
      INSERT INTO crawler.staging_jobs (
        idempotency_key, source, source_key, identity_key, external_id,
        company, title, description, location, work_model, contract_type,
        seniority, salary_min, salary_max, salary_currency,
        url, normalized_url, original_url, canonical_url,
        content_hash, state, posted_at, last_seen_at
      ) VALUES (
        $1, 'solides', 'solides', $2, $3,
        'Empresa Exemplo', $4, $5, 'Remoto, Brasil', 'remoto', 'pj',
        'pleno', 9000, 11000, 'brl',
        $6, $6, $6, $6,
        $7, $8, now() - interval '1 day', now() - $9::interval
      )`;
    const rows: Array<[string, string, string, string, string, string]> = [
      // Ativa e recente: a única que a busca por front-end deve entregar.
      [
        'ativa',
        'Pessoa Desenvolvedora Front-End Pleno',
        'React e TypeScript, 100% remoto.',
        'https://empresa-exemplo.example/vagas?id=1',
        'active',
        '1 hour',
      ],
      // Fechada: fora pelo status, mesmo batendo o termo.
      [
        'fechada',
        'Pessoa Desenvolvedora Front-End Sênior',
        'React.',
        'https://empresa-exemplo.example/vagas?id=2',
        'closed',
        '1 hour',
      ],
      // Ativa mas fora da janela de frescor (30 dias): fora.
      [
        'velha',
        'Pessoa Desenvolvedora Front-End Júnior',
        'React.',
        'https://empresa-exemplo.example/vagas?id=3',
        'active',
        '60 days',
      ],
      // Ativa e recente, outro termo: fora pelo filtro de texto no banco.
      [
        'outro-termo',
        'Pessoa Desenvolvedora Back-End Pleno',
        'Python e Django.',
        'https://empresa-exemplo.example/vagas?id=4',
        'active',
        '1 hour',
      ],
    ];
    for (const [key, title, description, url, state, age] of rows) {
      await client.query(insert, [
        `teste-${key}`,
        `id:${key}`,
        key,
        title,
        description,
        url,
        `hash-${key}`,
        state,
        age,
      ]);
    }
  }, 30_000);

  afterAll(async () => {
    await client?.end();
    if (admin) {
      await admin.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
      await admin.end();
    }
  }, 30_000);

  function source(): CrawlerSource {
    return new CrawlerSource(async (sql, params) => {
      const result = await client.query(sql, params);
      return result.rows as unknown[];
    });
  }

  it('lê a view real e entrega só ativa, recente e do termo buscado', async () => {
    const jobs = await source().fetch({ q: 'front-end' });

    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({
      company: 'Empresa Exemplo',
      title: 'Pessoa Desenvolvedora Front-End Pleno',
      url: 'https://empresa-exemplo.example/vagas?id=1',
      source: 'crawler-solides',
      workModel: 'remoto',
      contractType: 'pj',
      salaryMin: 9000,
      salaryMax: 11000,
      salaryCurrency: 'BRL',
    });
    expect(jobs[0].postedAt).not.toBeNull();
  });

  it('% digitado na busca é texto literal, não curinga do ILIKE', async () => {
    const jobs = await source().fetch({ q: '%' });

    expect(jobs.map((job) => job.url)).toEqual([
      'https://empresa-exemplo.example/vagas?id=1',
    ]);
  });
});
