import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../../../generated/prisma/client';
import { CrawlerSource, crawlerRowsByUrl, prismaCrawlerScan } from './crawler';
import {
  criarBancoDeTeste,
  VOLUME_MAX,
  type BancoDeTeste,
} from './crawler-pg-fixtures';

/**
 * A mesma leitura, pelo caminho de produção: `PrismaClient` com o adapter
 * `pg`, dentro de `$transaction` REPEATABLE READ. É aqui que o cursor
 * (`DECLARE`/`FETCH`) e as tabelas temporárias precisam funcionar pelo Prisma.
 *
 * Mesmo banco descartável e mesmo volume do `crawler-pg.spec.ts`. Sem
 * `CRAWLER_TEST_DATABASE_URL`, pula no dev local; na CI é obrigatória.
 */
const adminUrl = process.env.CRAWLER_TEST_DATABASE_URL;

if (!adminUrl && process.env.CI) {
  throw new Error(
    'CRAWLER_TEST_DATABASE_URL ausente na CI: o contrato Prisma x crawler tem de rodar.',
  );
}

const describePg = adminUrl ? describe : describe.skip;

describePg('CrawlerSource via Prisma (Postgres real)', () => {
  let banco: BancoDeTeste;
  let prisma: PrismaClient;

  beforeAll(async () => {
    banco = await criarBancoDeTeste(adminUrl as string);
    prisma = new PrismaClient({
      adapter: new PrismaPg({ connectionString: banco.url }),
    });
  }, 120_000);

  afterAll(async () => {
    await prisma?.$disconnect();
    await banco?.drop();
  }, 30_000);

  it(`lê ${VOLUME_MAX} vagas pelo cursor do Prisma, lote de 500, sem repetição`, async () => {
    const source = new CrawlerSource(prismaCrawlerScan(prisma), {
      batchSize: 500,
    });

    const started = Date.now();
    const jobs = await source.fetch({ q: 'volume' });
    const elapsed = Date.now() - started;

    const urls = jobs.map((job) => job.url);
    expect(urls).toHaveLength(VOLUME_MAX);
    expect(new Set(urls).size).toBe(VOLUME_MAX);
    expect(elapsed).toBeLessThan(30_000);
  }, 120_000);

  it('linhas legadas entram pelo Prisma: fonte repetida e fonte nula', async () => {
    const source = new CrawlerSource(prismaCrawlerScan(prisma), {
      batchSize: 1,
    });

    const jobs = await source.fetch({ q: 'legado' });

    expect(jobs.map((job) => job.url).sort()).toEqual([
      'https://legado.example/vaga?id=a',
      'https://legado.example/vaga?id=b',
      'https://legado.example/vaga?id=c',
      'https://legado.example/vaga?id=d',
    ]);
  }, 60_000);

  it('acha uma vaga só pelo link, e link hostil não executa nada', async () => {
    const find = (url: string) =>
      prismaCrawlerScan(prisma)((sql) => crawlerRowsByUrl(sql, url));

    const rows = await find('https://legado.example/vaga?id=a');
    // A busca é pelo endereço sem a query; quem chama compara o exato.
    expect(rows.map((row) => row.canonical_url).sort()).toEqual(
      ['a', 'b', 'c', 'd'].map((id) => `https://legado.example/vaga?id=${id}`),
    );
    expect(rows[0]).toHaveProperty('description');
    expect(await find('https://legado.example/%')).toEqual([]);
    expect(
      await find("https://x.example/'); DROP TABLE crawler.staging_jobs; --"),
    ).toEqual([]);
  }, 60_000);

  it('termos com aspas e curingas viajam como parâmetro: nada é executado', async () => {
    const source = new CrawlerSource(prismaCrawlerScan(prisma), {
      batchSize: 500,
    });

    const jobs = await source.fetch({
      q: "x'; DROP TABLE crawler.staging_jobs; --",
    });

    expect(jobs).toEqual([]);
    const { rows } = await banco.client.query(
      `SELECT count(*)::int AS n FROM crawler.staging_jobs`,
    );
    expect((rows[0] as { n: number }).n).toBeGreaterThan(VOLUME_MAX);
  }, 60_000);
});
