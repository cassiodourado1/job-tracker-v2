import { Logger } from '@nestjs/common';
import { canonicalJobUrl } from '../job/discovery/canonical-url';
import { crawlerRowsByUrl } from '../job/discovery/sources/crawler';
import type {
  CrawlerJobRow,
  CrawlerScanRunner,
} from '../job/discovery/sources/crawler';
import { EmailAdSource } from './email-ad.source';
import type { EmailAd } from './email-ad.source';
import {
  adFromDescription,
  CONFIRMED_EMAIL_SOURCES,
} from './stored-job-ad.source';

/**
 * Lê o anúncio na staging do crawler, a mesma de onde a descoberta o tirou.
 * Por isso a vaga não precisa estar salva: a tela manda só o link, e o texto
 * continua sendo o que o servidor leu.
 *
 * Quando o crawler conhece a vaga, vale o que ele diz agora, inclusive que
 * fechou. Sem linha nele, `fallback` procura entre as vagas salvas.
 */
export class CrawlerJobEmailAdSource extends EmailAdSource {
  private readonly logger = new Logger(CrawlerJobEmailAdSource.name);

  constructor(
    private readonly scan: CrawlerScanRunner,
    private readonly fallback: EmailAdSource,
    private readonly confirmedSources: readonly string[] = CONFIRMED_EMAIL_SOURCES,
  ) {
    super();
  }

  async find(jobUrl: string): Promise<EmailAd | null> {
    let rows: CrawlerJobRow[];

    try {
      rows = await this.scan((sql) => crawlerRowsByUrl(sql, jobUrl));
    } catch (error) {
      // Não cai no `fallback`: texto antigo no lugar de uma leitura que falhou
      // esconderia vaga encerrada. `null` bloqueia, e dá para tentar de novo.
      this.logger.warn(
        `não deu para ler o anúncio no crawler: ${
          error instanceof Error ? error.message : 'erro desconhecido'
        }`,
      );

      return null;
    }

    const known = rows
      .filter((row) => canonicalJobUrl(row.canonical_url) === jobUrl)
      .sort((a, b) => time(b.last_seen_at) - time(a.last_seen_at));

    if (known.length === 0) {
      return this.fallback.find(jobUrl);
    }

    const active = known.filter((row) => row.status === 'active');

    if (active.length === 0) {
      return {
        company: known[0].company.trim(),
        title: known[0].title.trim(),
        evidence: null,
        blocks: [{ reason: 'vaga_encerrada', detail: null }],
      };
    }

    const row = active.find(({ source_key }) =>
      this.confirmedSources.includes(`crawler-${source_key}`),
    );

    return row?.description?.trim()
      ? adFromDescription({
          company: row.company.trim(),
          title: row.title.trim(),
          description: row.description,
          jobUrl,
          readAt: new Date(row.last_seen_at),
        })
      : null;
  }
}

function time(value: Date | string): number {
  return new Date(value).getTime();
}
