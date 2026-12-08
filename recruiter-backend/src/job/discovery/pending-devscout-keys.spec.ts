import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sameJobKey } from './grouping';
import { pendingDevScoutKeys } from './pending-devscout-keys';

/**
 * A proteção intradia: a busca exclui a vaga desde que o Sol escreve o
 * arquivo, antes da importação. Tudo sintético: nenhuma empresa, pessoa ou
 * URL real.
 */

async function dirWith(files: Record<string, string>) {
  const dir = await mkdtemp(join(tmpdir(), 'devscout-pendentes-'));

  for (const [name, content] of Object.entries(files)) {
    await writeFile(join(dir, name), content);
  }

  return dir;
}

describe('pendingDevScoutKeys', () => {
  it('devolve as chaves dos arquivos pendentes, normalizadas', async () => {
    const dir = await dirWith({
      'devscout-aplicadas-2026-12-08.json': JSON.stringify({
        date: '2026-12-08',
        entries: [
          {
            company: 'Empresa Exemplo',
            title: 'Desenvolvedor Full Stack',
            appliedAt: '2026-12-08T11:05:00-03:00',
          },
          {
            company: 'EMPRESA EXEMPLO',
            title: 'desenvolvedor full stack',
            appliedAt: '2026-12-08T11:06:00-03:00',
          },
        ],
      }),
    });

    try {
      const keys = await pendingDevScoutKeys(dir);

      expect(keys).toEqual(
        new Set([
          sameJobKey({
            company: 'Empresa Exemplo',
            title: 'Desenvolvedor Full Stack',
          }),
        ]),
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('diretório ausente volta vazio, sem lançar', async () => {
    await expect(
      pendingDevScoutKeys(join(tmpdir(), 'nao-existe-devscout-pendentes')),
    ).resolves.toEqual(new Set());
  });

  it('arquivo inválido é ignorado e os demais seguem', async () => {
    const dir = await dirWith({
      'devscout-aplicadas-2026-12-07.json': '{ não é json',
      'devscout-aplicadas-2026-12-08.json': JSON.stringify({
        date: '2026-12-08',
        entries: [
          {
            company: 'Empresa Exemplo',
            title: 'Desenvolvedor Full Stack',
          },
        ],
      }),
      'sol-analises-2026-12-08.json': JSON.stringify({
        entries: [
          { company: 'Outra Empresa', title: 'Outro Cargo' },
        ],
      }),
    });

    try {
      const keys = await pendingDevScoutKeys(dir);

      expect(keys).toEqual(
        new Set([
          sameJobKey({
            company: 'Empresa Exemplo',
            title: 'Desenvolvedor Full Stack',
          }),
        ]),
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('entradas sem empresa ou cargo e arquivo sem entries são ignoradas', async () => {
    const dir = await dirWith({
      'devscout-aplicadas-2026-12-08.json': JSON.stringify({
        date: '2026-12-08',
        entries: [
          { company: '', title: 'Desenvolvedor Full Stack' },
          { company: 'Empresa Exemplo' },
          { title: 'Desenvolvedor Full Stack' },
        ],
      }),
      'devscout-aplicadas-2026-12-09.json': JSON.stringify({
        date: '2026-12-09',
      }),
    });

    try {
      await expect(pendingDevScoutKeys(dir)).resolves.toEqual(new Set());
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('lê também um diretório vazio', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'devscout-vazio-'));

    try {
      await expect(pendingDevScoutKeys(dir)).resolves.toEqual(new Set());
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
