import type { PrismaService } from '../prisma/prisma.service';
import {
  CONFIRMED_EMAIL_SOURCES,
  StoredJobEmailAdSource,
} from './stored-job-ad.source';

const URL_VAGA = 'https://vagas.example/1';
const LIDA_EM = new Date('2026-12-20T12:00:00.000Z');

interface Row {
  company: string;
  title: string;
  source: string | null;
  description: string | null;
  extractedAt: Date | null;
}

const linha = (overrides: Partial<Row> = {}): Row => ({
  company: 'Empresa Exemplo',
  title: 'Pessoa Desenvolvedora',
  source: 'fonte-confirmada',
  description: 'Envie seu currículo para vagas@empresa.example.',
  extractedAt: LIDA_EM,
  ...overrides,
});

/** Só o que a fonte usa: uma leitura de `job` pela URL. Sem banco. */
function prismaCom(row: Row | null): PrismaService {
  return {
    job: { findUnique: jest.fn(() => Promise.resolve(row)) },
  } as unknown as PrismaService;
}

describe('fonte de anúncio pela vaga salva', () => {
  it('vaga que não está salva não tem anúncio', async () => {
    const source = new StoredJobEmailAdSource(prismaCom(null), [
      'fonte-confirmada',
    ]);

    expect(await source.find(URL_VAGA)).toBeNull();
  });

  it('fonte fora da lista confirmada não tem anúncio', async () => {
    const source = new StoredJobEmailAdSource(
      prismaCom(linha({ source: 'outra-fonte' })),
      ['fonte-confirmada'],
    );

    expect(await source.find(URL_VAGA)).toBeNull();
  });

  it('com a lista padrão, fonte desconhecida fica sem anúncio', async () => {
    const source = new StoredJobEmailAdSource(prismaCom(linha()));

    expect(await source.find(URL_VAGA)).toBeNull();
  });

  it('a lista padrão traz só as fontes auditadas na M1, com o source gravado', () => {
    expect(CONFIRMED_EMAIL_SOURCES).toEqual([
      'crawler-github-vagas',
      'crawler-solides',
    ]);
  });

  it('sem descrição guardada não há texto para ler, então não há anúncio', async () => {
    const source = new StoredJobEmailAdSource(
      prismaCom(linha({ description: '   ' })),
      ['fonte-confirmada'],
    );

    expect(await source.find(URL_VAGA)).toBeNull();
  });

  it('sem data de leitura não há como provar a evidência', async () => {
    const source = new StoredJobEmailAdSource(
      prismaCom(linha({ extractedAt: null })),
      ['fonte-confirmada'],
    );

    expect(await source.find(URL_VAGA)).toBeNull();
  });

  it('instrução clara vira evidência com URL e data da leitura', async () => {
    const source = new StoredJobEmailAdSource(prismaCom(linha()), [
      'fonte-confirmada',
    ]);

    expect(await source.find(URL_VAGA)).toEqual({
      company: 'Empresa Exemplo',
      title: 'Pessoa Desenvolvedora',
      evidence: {
        address: 'vagas@empresa.example',
        excerpt: 'Envie seu currículo para vagas@empresa.example.',
        sourceUrl: URL_VAGA,
        requiredSubject: null,
        checkedAt: LIDA_EM.toISOString(),
      },
      blocks: [],
    });
  });

  it('anúncio sem instrução devolve sem evidência e sem bloqueio extra', async () => {
    const source = new StoredJobEmailAdSource(
      prismaCom(linha({ description: 'Vaga remota. Benefícios variados.' })),
      ['fonte-confirmada'],
    );

    expect(await source.find(URL_VAGA)).toEqual({
      company: 'Empresa Exemplo',
      title: 'Pessoa Desenvolvedora',
      evidence: null,
      blocks: [],
    });
  });
});
