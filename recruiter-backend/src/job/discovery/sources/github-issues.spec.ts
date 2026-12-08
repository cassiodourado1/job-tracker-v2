import { fetchPublicJson } from '../../safe-fetch';
import { GithubIssuesSource, sourceKeyOf, toResult } from './github-issues';

jest.mock('../../safe-fetch', () => ({ fetchPublicJson: jest.fn() }));

const fetchJson = fetchPublicJson as jest.MockedFunction<
  typeof fetchPublicJson
>;

/**
 * Fixtures SINTÉTICAS, com a forma do corpo das issues do repositório. Empresas
 * e links são inventados.
 */
function issue(
  number: number,
  overrides: { source?: string; body?: string; labels?: string[] } = {},
) {
  const source = overrides.source ?? 'greenhouse:acme:1234';
  const body =
    overrides.body ??
    `<!-- job-source: ${source} -->

## Company

Acme

## Job title

Senior Backend Engineer

## Eligible location

Brazil

## Responsibilities

Build payment services.

## Requirements

Python, PostgreSQL and Docker.

## Compensation

Salary range not disclosed.

## Application and working conditions

Remote within Brazil.

## Original posting and application

https://boards.greenhouse.io/acme/jobs/1234?utm_source=github

## Source key

${source}

## Published on

2026-12-04

## Classification

- Role: engineering

- Specialty: backend

- Seniority: senior

- Work arrangement: remote

- Employment type: full-time

- Eligible region: brazil
`;

  return {
    number,
    title: `[Acme] Senior Backend Engineer — Brazil / Remote`,
    body,
    created_at: '2026-12-04T14:49:34Z',
    labels: (overrides.labels ?? ['region:brazil', 'level:senior']).map(
      (name) => ({ name }),
    ),
  };
}

describe('GithubIssuesSource', () => {
  beforeEach(() => fetchJson.mockReset());

  it('lê as issues abertas de Brasil, das mais novas para as mais antigas', async () => {
    fetchJson.mockResolvedValueOnce([issue(1)]);

    await new GithubIssuesSource().fetch();

    const [url] = fetchJson.mock.calls[0];
    expect(url).toContain('/repos/velrino/jobs/issues');
    expect(url).toContain('state=open');
    expect(url).toContain('labels=region%3Abrazil');
    expect(url).toContain('sort=created');
    expect(url).toContain('direction=desc');
  });

  it('para quando a página vem menor que o tamanho pedido', async () => {
    fetchJson.mockResolvedValueOnce([issue(1), issue(2)]);

    await new GithubIssuesSource().fetch();

    expect(fetchJson).toHaveBeenCalledTimes(1);
  });

  it('busca a segunda página quando a primeira vem cheia', async () => {
    const full = Array.from({ length: 100 }, (_, i) => issue(i + 1));
    fetchJson.mockResolvedValueOnce(full).mockResolvedValueOnce([issue(200)]);

    const results = await new GithubIssuesSource().fetch();

    expect(fetchJson).toHaveBeenCalledTimes(2);
    expect(results).toHaveLength(101);
  });

  it('falha quando a resposta não é uma lista', async () => {
    fetchJson.mockResolvedValueOnce({ message: 'API rate limit exceeded' });

    await expect(new GithubIssuesSource().fetch()).rejects.toThrow(
      'resposta inesperada',
    );
  });
});

describe('toResult', () => {
  it('traduz as seções da issue para o resultado de busca', () => {
    const result = toResult(issue(1));

    expect(result).toMatchObject({
      company: 'Acme',
      title: 'Senior Backend Engineer',
      source: 'github-velrino',
      seniority: 'senior',
      workModel: 'remoto',
      // "full-time" não diz se é CLT ou PJ: fica em branco, sem chutar.
      contractType: null,
      location: 'Brazil',
      postedAt: '2026-12-04T14:49:34.000Z',
    });
  });

  it('usa o link de candidatura, sem o parâmetro de rastreio', () => {
    expect(toResult(issue(1))?.url).toBe(
      'https://boards.greenhouse.io/acme/jobs/1234',
    );
  });

  it('descarta vagas copiadas do LinkedIn', () => {
    const result = toResult(
      issue(1, {
        source: 'linkedin:empresa-exemplo:1000001',
        body: `<!-- job-source: linkedin:empresa-exemplo:1000001 -->

## Company

Akua

## Job title

Data Engineer

## Original posting and application

https://br.linkedin.com/jobs/view/data-engineer-1000001
`,
      }),
    );

    expect(result).toBeNull();
  });

  it('descarta pull requests', () => {
    expect(toResult({ ...issue(1), pull_request: {} })).toBeNull();
  });

  it('descarta vagas sem link de candidatura', () => {
    const body = `## Company\n\nAcme\n\n## Job title\n\nEngenheiro\n`;

    expect(toResult(issue(1, { body }))).toBeNull();
  });

  it('mapeia o nível pelo label quando a classificação não traz a senioridade', () => {
    const body = `## Company\n\nAcme\n\n## Job title\n\nEngenheiro\n\n## Original posting and application\n\nhttps://boards.greenhouse.io/acme/jobs/9\n`;

    expect(toResult(issue(1, { body, labels: ['level:mid'] }))?.seniority).toBe(
      'pleno',
    );
  });

  it('reconhece contrato PJ quando a issue diz contract', () => {
    const body = issue(1).body.replace(
      '- Employment type: full-time',
      '- Employment type: contract',
    );

    expect(toResult(issue(1, { body }))?.contractType).toBe('pj');
  });

  it('mapeia a modalidade híbrida e presencial', () => {
    const hybrid = issue(1).body.replace(
      '- Work arrangement: remote',
      '- Work arrangement: hybrid',
    );
    const onSite = issue(2).body.replace(
      '- Work arrangement: remote',
      '- Work arrangement: on-site',
    );

    expect(toResult(issue(1, { body: hybrid }))?.workModel).toBe('hibrido');
    expect(toResult(issue(2, { body: onSite }))?.workModel).toBe('presencial');
  });
});

describe('sourceKeyOf', () => {
  it('lê a origem do comentário da primeira linha', () => {
    expect(sourceKeyOf('<!-- job-source: lever:acme:abc -->\n')).toBe(
      'lever:acme:abc',
    );
  });

  it('devolve null quando a issue não declara origem', () => {
    expect(sourceKeyOf('sem comentário')).toBeNull();
  });
});
