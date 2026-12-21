import { Client } from 'pg';
import { CrawlerSource, type CrawlerScanRunner } from './crawler';
import {
  criarBancoDeTeste,
  sqlDoPg,
  VOLUME_MAX,
  type BancoDeTeste,
} from './crawler-pg-fixtures';

/**
 * Contrato backend x job-crawler contra Postgres de verdade, pelo mesmo SQL
 * de produção (cursor + temporárias), com sessão REPEATABLE READ igual à do
 * tracker. O teste de unidade usa linhas falsas; este mostra que a consulta
 * real pagina sem perda nem repetição.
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
  let banco: BancoDeTeste;
  let client: Client;

  beforeAll(async () => {
    banco = await criarBancoDeTeste(adminUrl as string);
    client = banco.client;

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
        $7, $8, CASE WHEN $9 = 'sem-data' THEN NULL ELSE now() - $9::interval END, now() - interval '1 hour'
      )`;
    const rows: Array<[string, string, string, string, string, string]> = [
      // Ativa e recente: a única que a busca por front-end deve entregar.
      [
        'ativa',
        'Pessoa Desenvolvedora Front-End Pleno',
        'React e TypeScript, 100% remoto.',
        'https://empresa-exemplo.example/vagas?id=1',
        'active',
        '1 day',
      ],
      // Fechada: fora pelo status, mesmo batendo o termo.
      [
        'fechada',
        'Pessoa Desenvolvedora Front-End Sênior',
        'React.',
        'https://empresa-exemplo.example/vagas?id=2',
        'closed',
        '1 day',
      ],
      // Publicada ha 60 dias mas vista na ultima coleta: fora pela
      // data de publicacao, nao entra como recente por last_seen_at.
      [
        'velha',
        'Pessoa Desenvolvedora Front-End Júnior',
        'React.',
        'https://empresa-exemplo.example/vagas?id=3',
        'active',
        '60 days',
      ],
      // Sem data de publicacao: entra na busca geral, sem data inventada
      // (nem last_seen_at, que aqui e de 1 hora atras), depois das datadas.
      [
        'sem-data',
        'Pessoa Desenvolvedora Front-End Estagio',
        'React.',
        'https://empresa-exemplo.example/vagas?id=5',
        'active',
        'sem-data',
      ],
      // Ativa e recente, outro termo: fora pelo filtro de texto no banco.
      [
        'outro-termo',
        'Pessoa Desenvolvedora Back-End Pleno',
        'Python e Django.',
        'https://empresa-exemplo.example/vagas?id=4',
        'active',
        '1 day',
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
  }, 120_000);

  afterAll(async () => {
    await banco?.drop();
  }, 30_000);

  /** Sessão igual à de produção: uma transação REPEATABLE READ por rodada. */
  function scanner(
    onQuery?: (sql: string) => Promise<void> | void,
  ): CrawlerScanRunner {
    return async (work) => {
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
      try {
        const result = await work(sqlDoPg(client, onQuery));
        await client.query('COMMIT');
        return result;
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      }
    };
  }

  function source(
    batchSize?: number,
    onQuery?: (sql: string) => Promise<void> | void,
  ) {
    return new CrawlerSource(scanner(onQuery), { batchSize });
  }

  it('lê a view real e entrega só ativa, recente ou sem data, e do termo buscado', async () => {
    const jobs = await source().fetch({ q: 'front-end' });

    // Fechada e publicada há 60 dias ficam fora; a sem data entra no fim.
    expect(jobs.map((job) => job.url)).toEqual([
      'https://empresa-exemplo.example/vagas?id=1',
      'https://empresa-exemplo.example/vagas?id=5',
    ]);
    expect(jobs[1].postedAt).toBeNull();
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
    // Descrição inteira: nada cortado na leitura.
    expect(jobs[0].description).toBe('React e TypeScript, 100% remoto.');
  });

  it('% digitado na busca é texto literal, não curinga do ILIKE', async () => {
    const jobs = await source().fetch({ q: '%' });

    expect(jobs.map((job) => job.url)).toEqual([
      'https://empresa-exemplo.example/vagas?id=1',
    ]);
  });

  it('percorre o acervo em lotes de 501 e 2001 sem perda nem repetição', async () => {
    for (const batchSize of [501, 2001]) {
      const jobs = await source(batchSize).fetch({ q: 'volume' });
      const urls = jobs.map((job) => job.url);

      expect(urls).toHaveLength(VOLUME_MAX);
      expect(new Set(urls).size).toBe(VOLUME_MAX);
    }
  }, 120_000);

  it('10001 vagas com lote de 500 entregam o mesmo conjunto que um lote único', async () => {
    const batched = await source(500).fetch({ q: 'volume' });
    const single = await source(100_000).fetch({ q: 'volume' });
    const key = (job: { url: string; title: string }) =>
      `${job.url}|${job.title}`;

    expect(batched).toHaveLength(VOLUME_MAX);
    expect(batched.map(key).sort()).toEqual(single.map(key).sort());
  }, 120_000);

  it('linhas legadas com mesma fonte, chave e instante: as quatro entram', async () => {
    const jobs = await source(1).fetch({ q: 'legado' });

    expect(jobs.map((job) => job.url).sort()).toEqual([
      'https://legado.example/vaga?id=a',
      'https://legado.example/vaga?id=b',
      'https://legado.example/vaga?id=c',
      'https://legado.example/vaga?id=d',
    ]);
  });

  it('vaga atualizada por outra conexão entre lotes: lida uma vez, na posição do snapshot', async () => {
    // Antes do 2º FETCH, outra conexão move para o topo uma vaga ainda não lida.
    // Com REPEATABLE READ o cursor continua vendo o acervo como estava na abertura.
    const alvo = 'https://volume.example/vaga?id=1';
    let fetches = 0;

    const jobs = await source(500, async (sql) => {
      if (sql.startsWith('FETCH')) {
        fetches += 1;
        if (fetches === 2) {
          await banco.writer.query(
            `UPDATE crawler.staging_jobs SET last_seen_at = now()
             WHERE canonical_url = $1`,
            [alvo],
          );
        }
      }
    }).fetch({ q: 'volume' });

    const urls = jobs.map((job) => job.url);
    expect(urls.filter((url) => url === alvo)).toHaveLength(1);
    expect(urls).toHaveLength(VOLUME_MAX);
    expect(fetches).toBeGreaterThan(2);
  }, 120_000);

  it('falha em um lote sobe para a fonte inteira, sem resultado parcial', async () => {
    let fetches = 0;

    await expect(
      source(500, () => {
        fetches += 1;
        if (fetches === 3) {
          throw new Error('staging caiu no lote 3');
        }
      }).fetch({ q: 'volume' }),
    ).rejects.toThrow('staging caiu no lote 3');
  }, 120_000);
});
