import type { JobSearchResult, WorkModel } from '@recruit/shared';
import { htmlToText } from '../../html-to-text';
import { fetchPublicPage } from '../../safe-fetch';
import { canonicalJobUrl } from '../canonical-url';
import { fold, seniorityFromTitle, stackFromText } from '../normalize';
import type { DiscoverySource } from '../provider';

/**
 * Tessa Talent — página pública de vagas de uma consultoria de recrutamento.
 *
 * Cada card traz título, modalidade e link. Não traz o nome da empresa cliente
 * nem a cidade: por isso o resultado sai com a Tessa como empresa, e o local
 * fica em branco em vez de chutar. Uma página por rodada, sem abrir cada vaga.
 */

const LISTING = 'https://www.tessatalent.com/vagas';
const ORIGIN = 'https://www.tessatalent.com';
const COMPANY = 'Tessa Talent';

/** Um `<article>` de vaga, com o link de título dentro dele. */
const ARTICLE = /<article[\s\S]*?<\/article>/g;

function modalityOf(badge: string | undefined): WorkModel | null {
  switch (badge ? fold(badge) : '') {
    case 'remoto':
      return 'remoto';
    case 'hibrido':
      return 'hibrido';
    case 'presencial':
      return 'presencial';
    default:
      return null;
  }
}

export class TessaSource implements DiscoverySource {
  readonly name = 'tessa';

  async fetch(): Promise<JobSearchResult[]> {
    const { html } = await fetchPublicPage(LISTING);

    return parseListing(html);
  }
}

export function parseListing(html: string): JobSearchResult[] {
  const seen = new Set<string>();
  const results: JobSearchResult[] = [];

  for (const article of html.match(ARTICLE) ?? []) {
    const result = toResult(article);

    if (result && !seen.has(result.url)) {
      seen.add(result.url);
      results.push(result);
    }
  }

  return results;
}

function toResult(article: string): JobSearchResult | null {
  const link =
    /<h2[^>]*>\s*<a[^>]*href="(\/vagas\/[^"#?]+)"[^>]*>([\s\S]*?)<\/a>/.exec(
      article,
    );

  if (!link) {
    return null;
  }

  const url = canonicalJobUrl(`${ORIGIN}${link[1]}`);
  const title = htmlToText(link[2], 200);
  const badge = /<p class="cap-badge[^"]*">([\s\S]*?)<\/p>/.exec(article)?.[1];

  if (!url || !title) {
    return null;
  }

  return {
    company: COMPANY,
    title,
    url,
    source: 'tessa',
    description: null,
    stack: stackFromText(title),
    requirements: [],
    benefits: [],
    seniority: seniorityFromTitle(title),
    workModel: modalityOf(badge ? htmlToText(badge, 40) : undefined),
    contractType: null,
    location: null,
    salaryMin: null,
    salaryMax: null,
    salaryCurrency: null,
    weeklyHours: null,
    // A data do card é de atualização, e não de publicação: não se usa.
    postedAt: null,
  };
}
