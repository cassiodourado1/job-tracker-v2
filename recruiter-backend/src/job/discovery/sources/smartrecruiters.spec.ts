import { fetchPublicJson } from '../../safe-fetch';
import { SmartRecruitersSource, toResult } from './smartrecruiters';

jest.mock('../../safe-fetch', () => ({ fetchPublicJson: jest.fn() }));

const fetchJson = fetchPublicJson as jest.MockedFunction<
  typeof fetchPublicJson
>;

/** Forma medida na API da SmartRecruiters, com dados sintéticos. */
function posting(id: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    name: 'Analista de Logística Júnior',
    company: { identifier: 'empresa-exemplo', name: 'Empresa Exemplo' },
    releasedDate: '2026-12-04T13:19:21.344Z',
    location: {
      city: 'Campinas',
      region: 'SP',
      country: 'br',
      remote: false,
      hybrid: false,
    },
    experienceLevel: { id: 'entry_level', label: 'Entry Level' },
    typeOfEmployment: { id: 'permanent', label: 'Full-time' },
    function: { id: 'other', label: 'Other' },
    ...extra,
  };
}

describe('SmartRecruitersSource', () => {
  beforeEach(() => fetchJson.mockReset());

  it('pede as vagas do Brasil da empresa configurada', async () => {
    fetchJson.mockResolvedValueOnce({ totalFound: 1, content: [posting('1')] });

    await new SmartRecruitersSource(['empresa-exemplo']).fetch();

    const [url] = fetchJson.mock.calls[0];
    expect(url).toContain('/v1/companies/empresa-exemplo/postings');
    expect(url).toContain('country=br');
    expect(url).toContain('limit=100');
  });

  it('busca as próximas páginas enquanto houver vagas', async () => {
    const full = Array.from({ length: 100 }, (_, i) => posting(String(i)));
    fetchJson
      .mockResolvedValueOnce({ totalFound: 150, content: full })
      .mockResolvedValueOnce({ totalFound: 150, content: [posting('x')] });

    const results = await new SmartRecruitersSource([
      'empresa-exemplo',
    ]).fetch();

    expect(fetchJson).toHaveBeenCalledTimes(2);
    expect(String(fetchJson.mock.calls[1][0])).toContain('offset=100');
    expect(results).toHaveLength(101);
  });

  it('não derruba os outros boards quando um falha', async () => {
    fetchJson
      .mockRejectedValueOnce(new Error('A API respondeu 404'))
      .mockResolvedValueOnce({ totalFound: 1, content: [posting('ok')] });

    const results = await new SmartRecruitersSource([
      'empresa-fora',
      'empresa-exemplo',
    ]).fetch();

    expect(results).toHaveLength(1);
  });

  it('usa as empresas que o perfil acompanha nesta plataforma', async () => {
    fetchJson.mockResolvedValueOnce({ totalFound: 0, content: [] });

    await new SmartRecruitersSource([]).fetch({
      companies: [{ platform: 'smartrecruiters', slug: 'OutraEmpresa' }],
    });

    expect(String(fetchJson.mock.calls[0][0])).toContain(
      '/companies/OutraEmpresa/',
    );
  });
});

describe('toResult', () => {
  it('monta a vaga com o link público e a cidade', () => {
    expect(toResult(posting('744'), 'empresa-exemplo')).toMatchObject({
      company: 'Empresa Exemplo',
      title: 'Analista de Logística Júnior',
      url: 'https://jobs.smartrecruiters.com/empresa-exemplo/744',
      source: 'smartrecruiters',
      location: 'Campinas, SP, BR',
      seniority: 'junior',
      // "Full-time" não diz se é CLT ou PJ: fica em branco.
      contractType: null,
      workModel: null,
      postedAt: '2026-12-04T13:19:21.344Z',
    });
  });

  it('marca como remota quando a API diz que é', () => {
    expect(
      toResult(
        posting('1', {
          location: { city: null, region: null, country: 'br', remote: true },
        }),
        'empresa-exemplo',
      )?.workModel,
    ).toBe('remoto');
  });

  it('descarta vaga sem nome', () => {
    expect(toResult(posting('1', { name: '' }), 'empresa-exemplo')).toBeNull();
  });
});
