import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PrismaService } from '../../../prisma/prisma.service';
import { CathoSource } from './catho';

/**
 * A fonte com o banco dublado e um arquivo temporário. Dados sintéticos: os
 * ids, empresas e títulos abaixo são inventados para o teste.
 */

function linkDe(id: number, slug = `vaga-exemplo-${id}`): string {
  return `https://www.catho.com.br/vagas/${slug}/${id}`;
}

function itemDoArquivo(id: number) {
  return {
    title: `Vaga Exemplo ${id}`,
    company: `Empresa Exemplo ${id}`,
    url: linkDe(id),
  };
}

function prismaCom(
  linhas: { fromAddress: string; receivedAt: Date; bodyText: string | null }[],
): { prisma: PrismaService; findMany: jest.Mock<Promise<unknown>, [unknown]> } {
  const findMany = jest.fn((_args: unknown) => {
    void _args;
    return Promise.resolve(linhas);
  });
  const prisma = {
    emailMessage: { findMany },
  } as unknown as PrismaService;

  return { prisma, findMany };
}

const SEM_EMAIL = prismaCom([]).prisma;

describe('CathoSource', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'catho-spec-'));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  async function arquivo(conteudo: string): Promise<string> {
    const caminho = join(dir, 'catho.json');

    await writeFile(caminho, conteudo, 'utf8');

    return caminho;
  }

  it('importa todas as entradas válidas, sem teto de quantidade (501 itens)', async () => {
    const itens = Array.from({ length: 501 }, (_, i) =>
      itemDoArquivo(900000000 + i),
    );
    const caminho = await arquivo(JSON.stringify(itens));

    const result = await new CathoSource(SEM_EMAIL, caminho).fetch();

    expect(result).toHaveLength(501);
    expect(new Set(result.map((r) => r.url)).size).toBe(501);
  });

  it('estourar o limite de bytes falha explicitamente, sem devolver parte da lista', async () => {
    const caminho = await arquivo(
      JSON.stringify([itemDoArquivo(900000001)]) + ' '.repeat(2 * 1024 * 1024),
    );

    await expect(new CathoSource(SEM_EMAIL, caminho).fetch()).rejects.toThrow(
      /acima do limite de 2097152 bytes/,
    );
  });

  it('dedupe por id: o arquivo vence o email, que só traz o link', async () => {
    const caminho = await arquivo(
      JSON.stringify([
        {
          title: 'Dev Exemplo Arquivo',
          company: 'Empresa Exemplo',
          url: `${linkDe(900000010, 'dev-exemplo-arquivo')}/?utm=x`,
        },
      ]),
    );

    const { prisma } = prismaCom([
      {
        fromAddress: 'alertas@catho.com.br',
        receivedAt: new Date('2026-12-01T00:00:00.000Z'),
        bodyText: `Veja ${linkDe(900000010, 'dev-exemplo-email')} e ${linkDe(900000011)}`,
      },
    ]);

    const result = await new CathoSource(prisma, caminho).fetch();

    expect(result.map((r) => r.url)).toEqual([
      linkDe(900000010, 'dev-exemplo-arquivo'),
      linkDe(900000011),
    ]);
    expect(result[0].title).toBe('Dev Exemplo Arquivo');
    expect(result[1].company).toBe('Empresa não informada');
  });

  it('só lê remetente verificado da Catho e pede o filtro de verificação ao banco', async () => {
    const { prisma, findMany } = prismaCom([
      {
        fromAddress: 'alertas@evilcatho.com.br',
        receivedAt: new Date(),
        bodyText: linkDe(900000020),
      },
      {
        fromAddress: 'alertas@mail.catho.com.br',
        receivedAt: new Date(),
        bodyText: linkDe(900000021),
      },
    ]);

    const result = await new CathoSource(prisma, null).fetch();

    const chamada = findMany.mock.calls[0]?.[0] as {
      where?: { senderVerified?: boolean };
    };

    expect(chamada.where?.senderVerified).toBe(true);
    expect(result.map((r) => r.url)).toEqual([linkDe(900000021)]);
  });

  it('sem arquivo configurado, a fonte devolve só o que veio de email', async () => {
    const result = await new CathoSource(SEM_EMAIL, null).fetch();

    expect(result).toEqual([]);
  });
});
