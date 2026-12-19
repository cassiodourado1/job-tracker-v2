import {
  CATHO_NO_COMPANY,
  cathoJobRef,
  cathoRefsInText,
  parseCathoFile,
  resultFromEmail,
  resultFromFile,
  titleFromSlug,
} from './catho';

/** Dados sintéticos: nenhum anúncio, empresa ou id real aparece aqui. */
const URL_OK = 'https://www.catho.com.br/vagas/dev-exemplo-senior/900000001';

describe('cathoJobRef', () => {
  it('aceita o link individual e devolve o id e o link canônico', () => {
    expect(cathoJobRef(URL_OK)).toEqual({
      id: '900000001',
      slug: 'dev-exemplo-senior',
      url: URL_OK,
    });
  });

  it('aceita barra final, host sem www e query de rastreio, e canonicaliza', () => {
    expect(
      cathoJobRef(
        'https://catho.com.br/vagas/dev-exemplo-senior/900000001/?utm=x',
      ),
    ).toEqual({ id: '900000001', slug: 'dev-exemplo-senior', url: URL_OK });
  });

  it('recusa outro host, mesmo que termine em catho.com.br', () => {
    expect(
      cathoJobRef('https://catho.com.br.evil.example/vagas/dev/900000001'),
    ).toBeNull();
    expect(
      cathoJobRef('https://evilcatho.com.br/vagas/dev/900000001'),
    ).toBeNull();
  });

  it('recusa protocolo que não é https', () => {
    expect(
      cathoJobRef('http://www.catho.com.br/vagas/dev/900000001'),
    ).toBeNull();
    expect(
      cathoJobRef('javascript://www.catho.com.br/vagas/dev/900000001'),
    ).toBeNull();
  });

  it('recusa credencial, porta e caminho fora de /vagas/<slug>/<id>', () => {
    expect(
      cathoJobRef('https://user@www.catho.com.br/vagas/dev/900000001'),
    ).toBeNull();
    expect(
      cathoJobRef('https://www.catho.com.br:8443/vagas/dev/900000001'),
    ).toBeNull();
    expect(cathoJobRef('https://www.catho.com.br/vagas/900000001')).toBeNull();
    expect(
      cathoJobRef('https://www.catho.com.br/empresas/dev/900000001'),
    ).toBeNull();
    expect(cathoJobRef('não é url')).toBeNull();
  });
});

describe('cathoRefsInText', () => {
  it('acha só os links válidos no corpo do email', () => {
    const body = [
      `Vaga: ${URL_OK}?ref=1`,
      'Outra: https://www.catho.com.br/vagas/outra-vaga/900000002.',
      'Falso: https://catho.com.br.evil.example/vagas/x/900000003',
      'Id cortado: https://www.catho.com.br/vagas/x/900000004abc',
    ].join('\n');

    expect(cathoRefsInText(body).map((ref) => ref.id)).toEqual([
      '900000001',
      '900000002',
    ]);
  });
});

describe('titleFromSlug', () => {
  it('troca hífens por espaços e capitaliza a primeira letra', () => {
    expect(titleFromSlug('dev-exemplo-senior')).toBe('Dev exemplo senior');
  });
});

describe('parseCathoFile', () => {
  it('valida item a item: conta o inválido e mantém o resto', () => {
    const { items, dropped } = parseCathoFile([
      { title: 'Dev Exemplo', company: 'Empresa Exemplo', url: URL_OK },
      { title: '', company: 'Empresa Exemplo', url: URL_OK },
      {
        title: 'Dev Exemplo 2',
        company: 'Empresa Exemplo',
        url: 'https://anuncio.example/vagas/x/900000005',
      },
      { title: 'Sem empresa', url: URL_OK },
    ]);

    expect(items).toHaveLength(1);
    expect(items[0].ref.id).toBe('900000001');
    expect(dropped).toBe(3);
  });

  it('um JSON que não é lista não gera nenhuma vaga', () => {
    expect(parseCathoFile({ vagas: [] })).toEqual({ items: [], dropped: 0 });
  });

  it('a data inválida é descartada no item, não a vaga inteira', () => {
    const { items, dropped } = parseCathoFile([
      {
        title: 'Dev Exemplo',
        company: 'Empresa Exemplo',
        url: URL_OK,
        postedAt: 'ontem',
      },
    ]);

    expect(items).toHaveLength(0);
    expect(dropped).toBe(1);
  });
});

describe('resultFromFile e resultFromEmail', () => {
  it('do arquivo, usa o que veio e não inventa campo', () => {
    const ref = cathoJobRef(URL_OK)!;
    const result = resultFromFile(
      {
        title: 'Dev React Sênior',
        company: 'Empresa Exemplo',
        url: URL_OK,
        location: 'Remoto',
        description: null,
        postedAt: '2026-12-01T00:00:00.000Z',
      },
      ref,
    );

    expect(result).toMatchObject({
      source: 'catho',
      company: 'Empresa Exemplo',
      title: 'Dev React Sênior',
      url: URL_OK,
      location: 'Remoto',
      salaryMin: null,
      postedAt: '2026-12-01T00:00:00.000Z',
    });
    expect(result.stack).toContain('React');
  });

  it('do email, a empresa é o aviso honesto, nunca o nome do portal', () => {
    const result = resultFromEmail(
      cathoJobRef(URL_OK)!,
      new Date('2026-12-01T00:00:00.000Z'),
    );

    expect(result.company).toBe(CATHO_NO_COMPANY);
    expect(result.company).not.toMatch(/catho/i);
    expect(result.description).toBeNull();
    expect(result.location).toBeNull();
    expect(result.postedAt).toBe('2026-12-01T00:00:00.000Z');
  });
});
