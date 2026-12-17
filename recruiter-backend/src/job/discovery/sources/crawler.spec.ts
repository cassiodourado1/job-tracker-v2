import { groupSameJob, sameJobKey } from '../grouping';
import {
  buildCrawlerQuery,
  CrawlerSource,
  type CrawlerJobRow,
} from './crawler';

/**
 * Fixture SINTÉTICA da view `crawler.v1_jobs`: empresa-exemplo, URLs
 * exemplo.example. Nenhum dado real de vaga ou empresa neste arquivo —
 * o repositório é público.
 */

function linha(extra: Partial<CrawlerJobRow> = {}): CrawlerJobRow {
  return {
    source_key: 'solides',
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

function fonteCom(rows: CrawlerJobRow[]): CrawlerSource {
  return new CrawlerSource(() => Promise.resolve(rows));
}

describe('CrawlerSource', () => {
  it('linha falsa da staging aparece como vaga, com origem crawler-<fonte>', async () => {
    const source = fonteCom([linha()]);

    const jobs = await source.fetch({ q: 'front-end' });

    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({
      company: 'Empresa Exemplo',
      title: 'Pessoa Desenvolvedora Front-End Pleno',
      // O ?id= é a identidade no site próprio: preservado, não apagado.
      url: 'https://empresa-exemplo.example/vagas?id=42',
      source: 'crawler-solides',
      workModel: 'remoto',
      contractType: 'pj',
      postedAt: '2026-12-16T12:00:00.000Z',
    });
    expect(jobs[0].stack).toEqual(
      expect.arrayContaining(['React', 'TypeScript']),
    );
  });

  it('URLs que só diferem pelo ?id= continuam vagas distintas', async () => {
    const source = fonteCom([
      linha({
        external_id: '1',
        canonical_url:
          'https://empresa-exemplo.example/vagas?id=1&utm_source=x',
      }),
      linha({
        external_id: '2',
        canonical_url: 'https://empresa-exemplo.example/vagas?id=2',
      }),
    ]);

    const jobs = await source.fetch({ q: 'front-end' });

    expect(jobs.map((job) => job.url)).toEqual([
      'https://empresa-exemplo.example/vagas?id=1',
      'https://empresa-exemplo.example/vagas?id=2',
    ]);
  });

  it('mesma empresa e título, ids e cidades diferentes: duas vagas, um card agrupado', async () => {
    const source = fonteCom([
      linha({
        external_id: '1',
        canonical_url: 'https://empresa-exemplo.example/vagas?id=1',
        location: 'Salvador, BA',
        work_model: 'hibrido',
      }),
      linha({
        external_id: '2',
        canonical_url: 'https://empresa-exemplo.example/vagas?id=2',
        location: 'São Paulo, SP',
        work_model: 'hibrido',
      }),
    ]);

    const jobs = await source.fetch({ q: 'front-end' });

    // Identidade é a URL: nenhuma das duas some na coleta.
    expect(jobs).toHaveLength(2);
    expect(new Set(jobs.map((job) => job.url)).size).toBe(2);

    // Na tela, empresa+título agrupa num card e a segunda vira variante —
    // comportamento existente do tracker, registrado aqui porque descartar
    // o card esconde as duas (chave empresa+título em resolved()).
    expect(sameJobKey(jobs[0])).toBe(sameJobKey(jobs[1]));

    const grouped = groupSameJob(jobs.map((job) => ({ job, key: job.url })));

    expect(grouped).toHaveLength(1);
    expect(grouped[0].job.others).toHaveLength(1);
    expect(grouped[0].job.others[0].location).toBe('São Paulo, SP');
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
    const source = new CrawlerSource(() =>
      Promise.reject(new Error('staging indisponível')),
    );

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
});

describe('buildCrawlerQuery', () => {
  it('filtra no SQL: ativa, janela de 30 dias, termo ILIKE, ordem e limite', () => {
    const { sql, params } = buildCrawlerQuery(['react', 'vue'], 30, 500);

    expect(sql).toContain('FROM crawler.v1_jobs');
    expect(sql).toContain("status = 'active'");
    expect(sql).toContain('last_seen_at >=');
    expect(sql).toContain('ILIKE');
    expect(sql).toContain('ORDER BY last_seen_at DESC, canonical_url ASC');
    expect(sql).toContain('LIMIT $4');
    expect(params).toEqual([30, '%react%', '%vue%', 500]);
  });

  it('termo do usuário nunca entra na string do SQL', () => {
    const malicioso = "'; DROP TABLE crawler.v1_jobs; --";
    const { sql, params } = buildCrawlerQuery([malicioso], 30, 10);

    expect(sql).not.toContain('DROP TABLE');
    // Vai como parâmetro (com o `_` escapado para o ILIKE), nunca na string.
    expect(params[1]).toContain('DROP TABLE');
  });

  it('curinga digitado na busca é texto, não padrão', () => {
    const { params } = buildCrawlerQuery(['100%_remoto'], 30, 10);

    expect(params[1]).toBe('%100\\%\\_remoto%');
  });
});
