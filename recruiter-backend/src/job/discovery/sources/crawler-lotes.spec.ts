import {
  CrawlerSource,
  percorrerLotes,
  type CrawlerJobRow,
  type CrawlerScanRunner,
  type CrawlerSql,
} from './crawler';

/**
 * Varredura em lotes sem banco: a sessão simulada entrega o cursor já ordenado.
 * Cobre escala (501, 2001, 10001), empates de instante, a melhor vaga no fim,
 * falha no meio e orçamento de tempo. O comportamento real do cursor está em
 * `crawler-pg.spec.ts`.
 */

const BASE = Date.parse('2026-12-17T00:00:00.000Z');

/**
 * `n` vagas na ordem do cursor (mais recente primeiro). Instantes repetidos a
 * cada 7 vagas, para forçar empates. A última é a melhor: título "Melhor".
 */
function vagas(n: number): CrawlerJobRow[] {
  const rows: CrawlerJobRow[] = [];

  for (let i = 0; i < n; i += 1) {
    const melhor = i === n - 1;
    rows.push({
      source_key: 'solides',
      identity_key: `id:${i}`,
      external_id: String(i),
      canonical_url: `https://empresa-exemplo.example/vagas?id=${i}`,
      company: 'Empresa Exemplo',
      title: melhor
        ? 'Pessoa Desenvolvedora Front-End Sênior Melhor'
        : `Pessoa Desenvolvedora Front-End ${i}`,
      description: `Descrição sintética ${i}.`,
      location: 'Remoto, Brasil',
      work_model: 'remoto',
      contract_type: 'pj',
      seniority: null,
      salary_min: null,
      salary_max: null,
      salary_currency: null,
      posted_at: null,
      status: 'active',
      last_seen_at: new Date(BASE - Math.floor(i / 7) * 60_000),
    });
  }

  return rows;
}

/** Sessão que serve `rows` na ordem e conta os FETCH. */
function sessao(
  rows: CrawlerJobRow[],
  options: { falhaNoFetch?: number } = {},
) {
  let posicao = 0;
  let fetches = 0;

  const sql: CrawlerSql = {
    execute: () => Promise.resolve(0),
    query: (text) => {
      fetches += 1;
      if (options.falhaNoFetch === fetches) {
        return Promise.reject(new Error(`staging caiu no lote ${fetches}`));
      }

      const n = Number(/FETCH FORWARD (\d+)/.exec(text)?.[1] ?? 0);
      const pagina = rows.slice(posicao, posicao + n);
      posicao += pagina.length;

      return Promise.resolve(pagina);
    },
  };

  const scan: CrawlerScanRunner = (work) => work(sql);

  return { scan, fetches: () => fetches };
}

describe('leitura em lotes por cursor', () => {
  it.each([
    [501, 2],
    [2001, 5],
    [10001, 21],
  ])(
    'acervo de %i vagas, lote de 500: %i FETCH, sem perda nem repetição',
    async (total, fetchesEsperados) => {
      const rows = vagas(total);
      const { scan, fetches } = sessao(rows);

      const jobs = await new CrawlerSource(scan, { batchSize: 500 }).fetch({
        q: 'front-end',
      });

      const urls = jobs.map((job) => job.url);
      expect(urls).toHaveLength(total);
      expect(new Set(urls).size).toBe(total);
      expect(fetches()).toBe(fetchesEsperados);
    },
  );

  it('a melhor vaga, no fim do acervo, entra no resultado e é a última lida', async () => {
    const rows = vagas(10001);
    const { scan } = sessao(rows);

    const jobs = await new CrawlerSource(scan, { batchSize: 500 }).fetch({
      q: 'front-end',
    });

    expect(jobs.at(-1)?.title).toBe(
      'Pessoa Desenvolvedora Front-End Sênior Melhor',
    );
  });

  it('o mesmo resultado com lote de 500 ou de 100000: a ordem do cursor é a mesma', async () => {
    const rows = vagas(2001);

    const lotes = await new CrawlerSource(sessao(rows).scan, {
      batchSize: 500,
    }).fetch({ q: 'x' });
    const unico = await new CrawlerSource(sessao(rows).scan, {
      batchSize: 100_000,
    }).fetch({ q: 'x' });

    expect(lotes.map((job) => job.url)).toEqual(unico.map((job) => job.url));
  });

  it('falha no lote 3 derruba a fonte inteira, sem resultado parcial', async () => {
    const rows = vagas(2001);
    const { scan } = sessao(rows, { falhaNoFetch: 3 });

    await expect(
      new CrawlerSource(scan, { batchSize: 500 }).fetch({ q: 'x' }),
    ).rejects.toThrow('staging caiu no lote 3');
  });

  it('estourar o orçamento da rodada é erro explícito, com o lote onde parou', async () => {
    const rows = vagas(2001);
    const { scan } = sessao(rows);
    let relogio = 0;

    await expect(
      percorrerLotes(() => Promise.resolve(rows.slice(0, 500)), {
        batchSize: 500,
        budgetMs: 2_500,
        now: () => (relogio += 1_000),
        consume: () => undefined,
      }),
    ).rejects.toThrow(
      /prazo de 2500ms estourado na leitura da staging, no lote/,
    );

    // Sem estourar: fecha com a contagem de lotes e linhas.
    const ok = await percorrerLotes(() => Promise.resolve(rows.slice(0, 10)), {
      batchSize: 500,
      budgetMs: 10_000,
      consume: () => undefined,
    });
    expect(ok).toEqual({ batches: 1, rows: 10 });
    expect(scan).toBeDefined();
  });
});
