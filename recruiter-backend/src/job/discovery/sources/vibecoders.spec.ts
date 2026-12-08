import { balancedObject, readVagas, toResult } from './vibecoders';

/**
 * Fixtures SINTÉTICAS, com a forma do payload de renderização da listagem.
 * Empresas, títulos e códigos são inventados.
 */
function vaga(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    codigo: 'abc12',
    cargo: 'Desenvolvedor front-end pleno',
    empresa: 'Empresa Exemplo',
    nivel: 'pleno',
    modalidade: 'Remoto',
    local: 'Curitiba',
    requisitos: 'React e TypeScript.',
    desejaveis: 'Next.js e testes automatizados.',
    criada_em: '2026-12-04',
    gringa: false,
    ativa: true,
    ...overrides,
  };
}

/** Embrulha objetos no formato do `self.__next_f.push`, com aspas escapadas. */
function page(objects: Record<string, unknown>[]): string {
  const text = objects.map((obj) => JSON.stringify(obj)).join(',');
  const escaped = JSON.stringify(
    `5:["$","div",null,{"itens":[${text}]}]`,
  ).slice(1, -1);

  return `<html><script>self.__next_f.push([1,"${escaped}"])</script></html>`;
}

describe('readVagas', () => {
  it('lê os objetos de vaga do payload', () => {
    const vagas = readVagas(
      page([vaga({ codigo: 'x1' }), vaga({ codigo: 'x2' })]),
    );

    expect(vagas.map((v) => v.codigo)).toEqual(['x1', 'x2']);
  });

  it('não repete a mesma vaga', () => {
    const vagas = readVagas(
      page([vaga({ codigo: 'x1' }), vaga({ codigo: 'x1' })]),
    );

    expect(vagas).toHaveLength(1);
  });

  it('ignora trecho que não é vaga', () => {
    expect(readVagas('<html>sem payload</html>')).toEqual([]);
  });
});

describe('balancedObject', () => {
  it('respeita chaves dentro de strings', () => {
    const text = '{"a":"}{","b":{"c":1}} resto';

    expect(balancedObject(text, 0)).toBe('{"a":"}{","b":{"c":1}}');
  });

  it('devolve null quando o objeto não fecha', () => {
    expect(balancedObject('{"a":1', 0)).toBeNull();
  });
});

describe('toResult', () => {
  it('monta o resultado com o link pelo nível e pelo código', () => {
    const result = toResult(
      vaga({
        codigo: 'vaga-exemplo',
        nivel: 'senior',
        cargo: 'Dev Sênior Java',
      }) as never,
    );

    expect(result).toMatchObject({
      company: 'Empresa Exemplo',
      title: 'Dev Sênior Java',
      url: 'https://vagas.comunidadevibecoders.com.br/vagas/senior/vaga-exemplo.md',
      source: 'vibecoders',
      location: 'Curitiba',
      workModel: 'remoto',
      postedAt: '2026-12-04T00:00:00.000Z',
    });
  });

  it('prioriza o título sobre o campo de nível', () => {
    const result = toResult(
      vaga({ nivel: 'junior', cargo: 'Desenvolvedor pleno' }) as never,
    );

    expect(result?.seniority).toBe('pleno');
  });

  it('usa o nível quando o título não diz a senioridade', () => {
    const result = toResult(
      vaga({ nivel: 'junior', cargo: 'Analista de suporte' }) as never,
    );

    expect(result?.seniority).toBe('junior');
  });

  it('descarta vaga de empresa de fora e vaga fechada', () => {
    expect(toResult(vaga({ gringa: true }) as never)).toBeNull();
    expect(toResult(vaga({ ativa: false }) as never)).toBeNull();
  });

  it('mapeia híbrido e presencial', () => {
    expect(toResult(vaga({ modalidade: 'Híbrido' }) as never)?.workModel).toBe(
      'hibrido',
    );
    expect(
      toResult(vaga({ modalidade: 'Presencial' }) as never)?.workModel,
    ).toBe('presencial');
  });

  it('extrai tecnologias do texto, com vocabulário fechado', () => {
    const result = toResult(
      vaga({
        cargo: 'Dev React',
        requisitos: 'Experiência com TypeScript',
        desejaveis: null,
      }) as never,
    );

    expect(result?.stack).toEqual(
      expect.arrayContaining(['React', 'TypeScript']),
    );
  });
});
