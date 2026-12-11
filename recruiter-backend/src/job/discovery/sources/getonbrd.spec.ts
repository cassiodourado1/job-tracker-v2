import { fetchPublicFeed } from '../../safe-fetch';
import {
  GetOnBoardSource,
  atendeBrasil,
  parseFeed,
  toResult,
} from './getonbrd';

jest.mock('../../safe-fetch', () => ({ fetchPublicFeed: jest.fn() }));

const fetchFeed = fetchPublicFeed as jest.MockedFunction<
  typeof fetchPublicFeed
>;

/**
 * Bloco `<job>` com a forma do feed público. Dados sintéticos: empresa e
 * vaga inventadas, link no domínio do feed com slug de exemplo.
 */
function vaga(id: number, extra: Record<string, string> = {}): string {
  const campos: Record<string, string> = {
    title: `Desenvolvedor Backend ${id}`,
    date: '2026-12-09 12:18:46 UTC',
    referencenumber: `vaga-exemplo-${id}`,
    url: `https://www.getonbrd.com/jobs/programming/vaga-exemplo-${id}`,
    company: 'Empresa Exemplo',
    company_url: 'https://www.getonbrd.com/companies/empresa-exemplo',
    country: 'Brazil',
    description:
      '<ul><li>Experiência com <strong>Node.js</strong> e PostgreSQL.</li></ul>',
    jobtype: 'Full time',
    experience: 'Senior',
    salary: '2300 - 2500 USD/month',
    city: 'Curitiba',
    region: 'Paraná',
    ...extra,
  };
  const linhas = Object.entries(campos).map(([tag, valor]) =>
    tag === 'company_url'
      ? `<${tag}>${valor}</${tag}>`
      : `<${tag}><![CDATA[${valor}]]></${tag}>`,
  );

  return `<job>\n${linhas.join('\n')}\n</job>`;
}

function feed(...jobs: string[]): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<source version="2.0">
  <publisher>Get on Board</publisher>
  ${jobs.join('\n')}
</source>`;
}

describe('parseFeed', () => {
  it('lê os campos de cada bloco <job>, inclusive os que vêm sem CDATA', () => {
    const [job] = parseFeed(feed(vaga(1)));

    expect(job).toEqual(
      expect.objectContaining({
        title: 'Desenvolvedor Backend 1',
        company: 'Empresa Exemplo',
        url: 'https://www.getonbrd.com/jobs/programming/vaga-exemplo-1',
        country: 'Brazil',
        city: 'Curitiba',
        region: 'Paraná',
        jobtype: 'Full time',
      }),
    );
    expect(job.description).toContain('<strong>Node.js</strong>');
  });

  it('deixa null o campo ausente ou vazio, sem derrubar o resto', () => {
    const [job] = parseFeed(
      feed(
        '<job><title><![CDATA[   ]]></title><url><![CDATA[https://www.getonbrd.com/jobs/programming/vaga-exemplo-2]]></url></job>',
      ),
    );

    expect(job.title).toBeNull();
    expect(job.company).toBeNull();
    expect(job.url).toBe(
      'https://www.getonbrd.com/jobs/programming/vaga-exemplo-2',
    );
  });
});

describe('atendeBrasil', () => {
  it('aceita vaga do Brasil, de lista latino-americana que cita o Brasil e remota', () => {
    expect(atendeBrasil('Brazil')).toBe(true);
    expect(atendeBrasil('Brasil')).toBe(true);
    expect(atendeBrasil('Colombia, Argentina, Brazil, Peru')).toBe(true);
    expect(atendeBrasil('Remote')).toBe(true);
  });

  it('usa o campo de experiência do feed, e o título quando ele não basta', () => {
    const [pleno, sem, titulo] = parseFeed(
      feed(
        vaga(12, {
          experience: 'Semi Senior',
          title: 'Desenvolvedor Backend 12',
        }),
        vaga(13, {
          experience: 'No experience required',
          title: 'Analista Senior 13',
        }),
        vaga(14, { experience: 'Junior', title: 'Desenvolvedor Backend 14' }),
      ),
    ).map((raw) => toResult(raw));

    expect(pleno?.seniority).toBe('pleno');
    expect(sem?.seniority).toBe('senior');
    expect(titulo?.seniority).toBe('junior');
  });

  it('recusa vaga só de outro país', () => {
    expect(atendeBrasil('Chile')).toBe(false);
    expect(atendeBrasil('Chile , Mexico')).toBe(false);
    expect(atendeBrasil('United States')).toBe(false);
  });
});

describe('toResult', () => {
  it('mapeia uma vaga do Brasil para o formato comum', () => {
    const [job] = parseFeed(feed(vaga(3)));

    expect(toResult(job)).toEqual({
      company: 'Empresa Exemplo',
      title: 'Desenvolvedor Backend 3',
      url: 'https://www.getonbrd.com/jobs/programming/vaga-exemplo-3',
      source: 'getonbrd',
      description: 'Experiência com Node.js e PostgreSQL.',
      stack: ['JavaScript', 'Node.js', 'PostgreSQL'],
      requirements: [],
      benefits: [],
      seniority: 'senior',
      workModel: null,
      contractType: null,
      location: 'Curitiba, Paraná, Brazil',
      salaryMin: null,
      salaryMax: null,
      salaryCurrency: null,
      weeklyHours: null,
      postedAt: '2026-12-09T12:18:46.000Z',
    });
  });

  it('marca como remoto a vaga sem país fixo e não repete o país na lista longa', () => {
    const [remota, latino] = parseFeed(
      feed(
        vaga(4, { country: 'Remote', city: '', region: '' }),
        vaga(5, {
          country: 'Colombia, Argentina, Brazil, Peru',
          city: '',
          region: '',
        }),
      ),
    ).map((raw) => toResult(raw));

    expect(remota?.workModel).toBe('remoto');
    expect(remota?.location).toBe('Remote');
    expect(latino?.location).toBeNull();
  });

  it('descarta vaga de outro país, sem link válido ou sem título', () => {
    const [chile, semLink, semTitulo] = parseFeed(
      feed(
        vaga(6, { country: 'Chile' }),
        vaga(7, { url: 'javascript:alert(1)' }),
        vaga(8, { title: '' }),
      ),
    );

    expect(toResult(chile)).toBeNull();
    expect(toResult(semLink)).toBeNull();
    expect(toResult(semTitulo)).toBeNull();
  });
});

describe('GetOnBoardSource', () => {
  beforeEach(() => fetchFeed.mockReset());

  it('busca o feed uma vez e devolve só as vagas que atendem ao Brasil', async () => {
    fetchFeed.mockResolvedValueOnce(
      feed(
        vaga(9),
        vaga(10, { country: 'Chile' }),
        vaga(11, { country: 'Remote' }),
      ),
    );

    const results = await new GetOnBoardSource().fetch();

    expect(fetchFeed).toHaveBeenCalledTimes(1);
    expect(results.map((r) => r.title)).toEqual([
      'Desenvolvedor Backend 9',
      'Desenvolvedor Backend 11',
    ]);
    expect(results.every((r) => r.source === 'getonbrd')).toBe(true);
  });

  it('deixa a falha de rede subir, para a descoberta registrar a fonte como falha', async () => {
    fetchFeed.mockRejectedValueOnce(new Error('timeout'));

    await expect(new GetOnBoardSource().fetch()).rejects.toThrow('timeout');
  });
});
