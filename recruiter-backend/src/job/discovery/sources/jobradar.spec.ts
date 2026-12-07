import { fetchPublicJson } from '../../safe-fetch';
import { JobRadarSource, toResult } from './jobradar';

jest.mock('../../safe-fetch', () => ({ fetchPublicJson: jest.fn() }));

const fetchJson = fetchPublicJson as jest.MockedFunction<
  typeof fetchPublicJson
>;

/** Forma documentada pela própria API, com dados sintéticos. */
function vaga(id: number, extra: Record<string, unknown> = {}) {
  return {
    id,
    title: 'Senior Frontend Engineer',
    company: 'Acme Digital',
    source: 'gupy',
    position: 'Frontend',
    seniority: 'senior',
    city: 'São Paulo',
    state: 'SP',
    country: 'Brasil',
    contract_type: 'clt',
    salary_min: 1200000,
    salary_max: 1800000,
    salary_currency: 'BRL',
    is_international: 0,
    date: '2026-02-19',
    url: `https://example.com/vaga/${id}`,
    ...extra,
  };
}

describe('JobRadarSource', () => {
  beforeEach(() => fetchJson.mockReset());

  it('envia a chave como Bearer e pede só vagas do Brasil', async () => {
    fetchJson.mockResolvedValueOnce({ jobs: [vaga(1)], total: 1 });

    await new JobRadarSource('chave-de-teste').fetch();

    const [url, headers] = fetchJson.mock.calls[0];
    expect(url).toContain('https://api.jobradar.com.br/v1/jobs');
    expect(url).toContain('is_international=0');
    expect(url).toContain('limit=100');
    expect(url).toContain('offset=0');
    expect(headers).toEqual({ Authorization: 'Bearer chave-de-teste' });
  });

  it('avança o offset enquanto a página vier cheia', async () => {
    const full = Array.from({ length: 100 }, (_, i) => vaga(i + 1));
    fetchJson
      .mockResolvedValueOnce({ jobs: full, total: 150 })
      .mockResolvedValueOnce({ jobs: [vaga(500)], total: 150 });

    const results = await new JobRadarSource('chave').fetch();

    expect(fetchJson).toHaveBeenCalledTimes(2);
    expect(String(fetchJson.mock.calls[1][0])).toContain('offset=100');
    expect(results).toHaveLength(101);
  });

  it('explica a chave recusada sem mostrar a chave', async () => {
    fetchJson.mockRejectedValueOnce(
      new Error('A API respondeu 401 para a URL'),
    );

    const error = await new JobRadarSource('chave-secreta')
      .fetch()
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain('confira JOBRADAR_API_KEY');
    expect((error as Error).message).not.toContain('chave-secreta');
  });

  it('falha quando a resposta não traz a lista de vagas', async () => {
    fetchJson.mockResolvedValueOnce({ error: 'API key required' });

    await expect(new JobRadarSource('chave').fetch()).rejects.toThrow(
      'resposta inesperada',
    );
  });
});

describe('toResult', () => {
  it('traduz a vaga da API para o resultado de busca', () => {
    expect(toResult(vaga(1))).toMatchObject({
      company: 'Acme Digital',
      title: 'Senior Frontend Engineer',
      url: 'https://example.com/vaga/1',
      source: 'jobradar',
      seniority: 'senior',
      contractType: 'clt',
      location: 'São Paulo, SP, Brasil',
      salaryMin: 12000,
      salaryMax: 18000,
      salaryCurrency: 'BRL',
      postedAt: '2026-02-19T00:00:00.000Z',
    });
  });

  it('deixa a modalidade em branco, porque a API não a informa', () => {
    expect(toResult(vaga(1))?.workModel).toBeNull();
  });

  it('descarta vagas sem link', () => {
    expect(toResult(vaga(1, { url: '' }))).toBeNull();
  });
});
