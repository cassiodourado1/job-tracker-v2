import { groupSameJob, sameJobKey } from '../grouping';
import {
  abrirLeitura,
  CrawlerSource,
  padroesDeBusca,
  SELECT_LEITURA,
  type CrawlerJobRow,
  type CrawlerScanRunner,
  type CrawlerSql,
} from './crawler';

/**
 * Fixture SINTÉTICA da view `crawler.v1_jobs`: empresa-exemplo, URLs
 * exemplo.example. Nenhum dado real de vaga ou empresa neste arquivo —
 * o repositório é público.
 */

function linha(extra: Partial<CrawlerJobRow> = {}): CrawlerJobRow {
  return {
    source_key: 'solides',
    identity_key: 'id:42',
    external_id: '42',
    canonical_url: 'https://empresa-exemplo.example/vagas?id=42',
    company: 'Empresa Exemplo',
    title: 'Pessoa Desenvolvedora Front-End Pleno',
    description: 'React e TypeScript, trabalho remoto.',
    location: 'Remoto, Brasil',
    work_model: 'remoto',
    contract_type: 'pj',
    seniority: 'pleno',
    salary_min: null,
    salary_max: null,
    salary_currency: null,
    posted_at: new Date('2026-12-16T12:00:00.000Z'),
    status: 'active',
    last_seen_at: new Date('2026-12-17T00:00:00.000Z'),
    ...extra,
  };
}

/**
 * Sessão simulada: `FETCH FORWARD n` devolve o próximo pedaço de `rows`, que já
 * está na ordem do cursor. `execute` só registra o que seria enviado. O
 * comportamento real do cursor no Postgres é coberto por `crawler-pg.spec.ts`.
 */
function sessao(
  rows: CrawlerJobRow[],
  options: { falhaNoFetch?: number } = {},
): {
  scan: CrawlerScanRunner;
  executados: Array<{ sql: string; params: unknown[] }>;
} {
  const executados: Array<{ sql: string; params: unknown[] }> = [];
  let posicao = 0;
  let fetches = 0;

  const sql: CrawlerSql = {
    execute: (text, params = []) => {
      executados.push({ sql: text, params });

      return Promise.resolve(0);
    },
    query: (text) => {
      fetches += 1;
      if (options.falhaNoFetch === fetches) {
        return Promise.reject(new Error('staging indisponível'));
      }

      const n = Number(/FETCH FORWARD (\d+)/.exec(text)?.[1] ?? 0);
      const pagina = rows.slice(posicao, posicao + n);
      posicao += pagina.length;

      return Promise.resolve(pagina);
    },
  };

  return { scan: (work) => work(sql), executados };
}

function fonteCom(rows: CrawlerJobRow[], batchSize?: number): CrawlerSource {
  return new CrawlerSource(sessao(rows).scan, { batchSize });
}

describe('CrawlerSource', () => {
  it('linha falsa da staging aparece como vaga, com origem crawler-<fonte>', async () => {
    const source = fonteCom([linha()]);

    const jobs = await source.fetch({ q: 'front-end' });

    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({
      company: 'Empresa Exemplo',
      title: 'Pessoa Desenvolvedora Front-End Pleno',
      source: 'crawler-solides',
    });
  });

  it('URLs que só diferem pelo ?id= continuam vagas distintas', async () => {
    const source = fonteCom([
      linha({ canonical_url: 'https://empresa-exemplo.example/vagas?id=1' }),
      linha({ canonical_url: 'https://empresa-exemplo.example/vagas?id=2' }),
    ]);

    const jobs = await source.fetch({ q: 'front-end' });

    expect(jobs.map((job) => job.url)).toEqual([
      'https://empresa-exemplo.example/vagas?id=1',
      'https://empresa-exemplo.example/vagas?id=2',
    ]);
  });

  it('mesma empresa e título, ids e cidades diferentes: duas vagas, um card agrupado', async () => {
    const jobs = await fonteCom([
      linha({
        canonical_url: 'https://empresa-exemplo.example/vagas?id=1',
        location: 'Recife',
      }),
      linha({
        canonical_url: 'https://empresa-exemplo.example/vagas?id=2',
        location: 'Curitiba',
      }),
    ]).fetch({ q: 'front-end' });

    expect(jobs).toHaveLength(2);
    const grupos = groupSameJob(
      jobs.map((job) => ({ job, key: sameJobKey(job) })),
    );
    expect(grupos).toHaveLength(1);
  });

  it('linha fora do contrato cai sozinha, sem derrubar as outras', async () => {
    const source = fonteCom([
      linha({ canonical_url: 'javascript:alert(1)' }),
      linha({ company: '  ' }),
      linha({
        external_id: '9',
        canonical_url: 'https://empresa-exemplo.example/vagas?id=9',
      }),
    ]);

    const jobs = await source.fetch({ q: 'front-end' });

    expect(jobs).toHaveLength(1);
    expect(jobs[0].url).toBe('https://empresa-exemplo.example/vagas?id=9');
  });

  it('falha de leitura sobe para virar failedSources, não lista vazia', async () => {
    const source = new CrawlerSource(sessao([], { falhaNoFetch: 1 }).scan);

    await expect(source.fetch({ q: 'front-end' })).rejects.toThrow(
      'staging indisponível',
    );
    expect(source.name).toBe('crawler');
  });

  it('enum desconhecido e data ausente viram null, sem inventar', async () => {
    const source = fonteCom([
      linha({
        work_model: 'híbrido-flexível',
        contract_type: 'coop',
        posted_at: null,
      }),
    ]);

    const [job] = await source.fetch({ q: 'front-end' });

    expect(job.workModel).toBeNull();
    expect(job.contractType).toBeNull();
    expect(job.postedAt).toBeNull();
  });

  it('descrição chega inteira: nada é cortado para caber na memória', async () => {
    const longa = 'React. '.repeat(1000).trim();
    const [job] = await fonteCom([linha({ description: longa })]).fetch({
      q: 'front-end',
    });

    expect(job.description).toBe(longa);
  });
});

describe('abrirLeitura e SELECT_LEITURA', () => {
  it('declara o cursor com corte e padrões como parâmetros, sem tabela temporária', async () => {
    const { scan, executados } = sessao([]);

    await scan((sql) =>
      abrirLeitura(sql, ['react', 'vue'], new Date('2026-12-01T00:00:00.000Z')),
    );

    expect(executados).toHaveLength(1);
    expect(executados[0].sql).toMatch(
      /^DECLARE crawler_leitura NO SCROLL CURSOR FOR/,
    );
    expect(executados[0].sql).not.toMatch(/TEMP|CREATE|INSERT/);
    expect(executados[0].params).toEqual([
      '2026-12-01T00:00:00.000Z',
      JSON.stringify(['%react%', '%vue%']),
    ]);
  });

  it('termo do usuário nunca entra na string do comando', async () => {
    const malicioso = "'; DROP TABLE crawler.staging_jobs; --";
    const { scan, executados } = sessao([]);

    await scan((sql) => abrirLeitura(sql, [malicioso], new Date()));

    expect(executados[0].sql).not.toContain('DROP TABLE');
    expect(executados[0].params[1]).toContain('DROP TABLE');
  });

  it('curinga digitado na busca é texto, não padrão', () => {
    expect(padroesDeBusca(['100%_remoto'])).toEqual(['%100\\%\\_remoto%']);
  });

  it('a leitura é um cursor ordenado uma vez: sem OFFSET, sem keyset, sem md5', () => {
    // Recencia e pela publicacao real: vaga antiga ainda no ar (vista
    // ontem) fica fora; vaga sem data entra na busca geral, no fim.
    expect(SELECT_LEITURA).toContain(
      '(v.posted_at >= $1::timestamptz OR v.posted_at IS NULL)',
    );
    expect(SELECT_LEITURA).toContain('ORDER BY v.posted_at DESC NULLS LAST');
    expect(SELECT_LEITURA).not.toContain('v.last_seen_at >=');
    expect(SELECT_LEITURA).toContain("v.status = 'active'");
    expect(SELECT_LEITURA).not.toMatch(/OFFSET|md5|cursor_|LIMIT/i);
  });
});
