import { readFile, stat } from 'node:fs/promises';
import { Logger } from '@nestjs/common';
import { jobSearchResultSchema, type JobSearchResult } from '@recruit/shared';
import type { PrismaService } from '../../../prisma/prisma.service';
import {
  CATHO_SOURCE,
  cathoRefsInText,
  parseCathoFile,
  resultFromEmail,
  resultFromFile,
  type CathoJobRef,
} from '../catho';
import type { DiscoverySource } from '../provider';
import { parseEach } from '../provider';

/**
 * Vagas da Catho que já chegaram até você, por dois caminhos locais.
 *
 * 1. Emails verificados de `catho.com.br` que citam vagas. Mesma leitura local
 *    do alerta do LinkedIn: nada sai da máquina e o site não é acessado.
 * 2. Um arquivo JSON apontado por `CATHO_JOBS_FILE`, com
 *    `[{title, company, url, location?, description?, postedAt?}]`. Serve para
 *    uma lista montada à mão ou por uma pesquisa sua em anúncios públicos.
 *
 * Quando o mesmo id aparece nos dois, vence o arquivo: ele traz título e
 * empresa de verdade, e o email só traz o link.
 */

/** Igual à janela do alerta do LinkedIn. Além disso a vaga já foi. */
const WINDOW_DAYS = 45;

/**
 * Teto defensivo em bytes. Não há teto de itens: a quantidade de vagas é do
 * arquivo, e cortar em silêncio daria uma lista que parece completa e não é.
 */
const MAX_FILE_BYTES = 2 * 1024 * 1024;

/** Mesmos domínios do remetente, por suffix exato: `evilcatho.com.br` não entra. */
function isCathoSender(address: string): boolean {
  const at = address.lastIndexOf('@');
  const host = (at < 0 ? address : address.slice(at + 1)).trim().toLowerCase();

  return host === 'catho.com.br' || host.endsWith('.catho.com.br');
}

export class CathoSource implements DiscoverySource {
  readonly name = CATHO_SOURCE;

  /** Leitura local, como a do LinkedIn: 5 s já é uma falha. */
  readonly deadlineMs = 5_000;

  private readonly logger = new Logger(CathoSource.name);

  constructor(
    private readonly prisma: PrismaService,
    /** Caminho absoluto do JSON. `null`: o canal de arquivo fica desligado. */
    private readonly filePath: string | null,
  ) {}

  async fetch(): Promise<JobSearchResult[]> {
    const fromFile = await this.readJsonFile();
    const fromEmail = await this.readEmails();

    // Dedupe por id, arquivo primeiro: é a versão com título e empresa.
    const byId = new Map<string, JobSearchResult>();

    for (const result of fromFile) {
      const id = idOf(result.url);

      if (id && !byId.has(id)) {
        byId.set(id, result);
      }
    }

    for (const result of fromEmail) {
      const id = idOf(result.url);

      if (id && !byId.has(id)) {
        byId.set(id, result);
      }
    }

    return parseEach([...byId.values()], (item) =>
      jobSearchResultSchema.safeParse(item).success
        ? (item as JobSearchResult)
        : null,
    ).ok;
  }

  private async readJsonFile(): Promise<JobSearchResult[]> {
    if (!this.filePath) {
      return [];
    }

    // Tamanho estourado é erro explícito, não corte: um arquivo grande demais
    // pode ser exportação errada, e a rodada registra a falha da fonte em vez
    // de mostrar um subconjunto que parece completo.
    const info = await stat(this.filePath).catch(
      (error: NodeJS.ErrnoException) => {
        this.logger.warn(
          `catho: não foi possível ler CATHO_JOBS_FILE (${error.code ?? 'erro'}).`,
        );

        return null;
      },
    );

    if (!info) {
      return [];
    }

    if (info.size > MAX_FILE_BYTES) {
      throw new Error(
        `catho: CATHO_JOBS_FILE tem ${info.size} bytes, acima do limite de ${MAX_FILE_BYTES} bytes`,
      );
    }

    let data: unknown;

    try {
      data = JSON.parse(await readFile(this.filePath, 'utf8'));
    } catch {
      this.logger.warn('catho: CATHO_JOBS_FILE não é um JSON válido.');

      return [];
    }

    if (!Array.isArray(data)) {
      this.logger.warn('catho: o arquivo não é uma lista JSON.');

      return [];
    }

    const { items, dropped } = parseCathoFile(data);

    this.logger.log(
      `catho: arquivo com ${items.length} vagas válidas, ${dropped} descartadas`,
    );

    return items.map(({ item, ref }) => resultFromFile(item, ref));
  }

  private async readEmails(): Promise<JobSearchResult[]> {
    const rows = await this.prisma.emailMessage.findMany({
      where: {
        fromAddress: { endsWith: 'catho.com.br', mode: 'insensitive' },
        // §5: só email com remetente verificado é lido pelo sistema.
        senderVerified: true,
        receivedAt: { gte: daysAgo(WINDOW_DAYS) },
        bodyText: { not: null },
      },
      select: { fromAddress: true, receivedAt: true, bodyText: true },
      // Mais antigo primeiro: o primeiro email que cita a vaga define a data.
      orderBy: { receivedAt: 'asc' },
    });

    const firstSeen = new Map<string, { ref: CathoJobRef; at: Date }>();

    for (const row of rows) {
      if (!isCathoSender(row.fromAddress)) {
        continue;
      }

      for (const ref of cathoRefsInText(row.bodyText ?? '')) {
        if (!firstSeen.has(ref.id)) {
          firstSeen.set(ref.id, { ref, at: row.receivedAt });
        }
      }
    }

    this.logger.log(
      `catho: ${rows.length} emails na janela, ${firstSeen.size} vagas citadas`,
    );

    return [...firstSeen.values()].map(({ ref, at }) =>
      resultFromEmail(ref, at),
    );
  }
}

function idOf(url: string): string | null {
  const match = /\/(\d+)$/.exec(url);

  return match ? match[1] : null;
}

function daysAgo(days: number): Date {
  return new Date(Date.now() - days * 24 * 60 * 60 * 1000);
}
