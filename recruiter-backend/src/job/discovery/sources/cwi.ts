import type { JobSearchResult, WorkModel } from '@recruit/shared';
import { htmlToText } from '../../html-to-text';
import { fetchPublicPage } from '../../safe-fetch';
import { canonicalJobUrl } from '../canonical-url';
import { fold, seniorityFromTitle, stackFromText } from '../normalize';
import type { DiscoverySource } from '../provider';

/**
 * CWI — página de oportunidades da própria empresa.
 *
 * A listagem já traz cada vaga num card, com título, modalidade e cidade. Por
 * isso a fonte lê só essa página, em uma requisição: abrir cada vaga custaria
 * uma requisição a mais por vaga para ganhar a descrição.
 *
 * A mesma vaga aparece em mais de uma aba (desenvolvimento, qualidade...), com
 * o mesmo `data-opportunity-id`. Deduplicado por esse id.
 */

const LISTING = 'https://cwi.com.br/talentos/oportunidades/';
const COMPANY = 'CWI';

/** Um `<li class="opportunity-card">` inteiro. */
const CARD = /<li\s+class="opportunity-card[\s\S]*?<\/li>/g;

function modalityOf(pill: string | undefined): WorkModel | null {
  switch (pill ? fold(pill) : '') {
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

export class CwiSource implements DiscoverySource {
  readonly name = 'cwi';

  async fetch(): Promise<JobSearchResult[]> {
    const { html } = await fetchPublicPage(LISTING);

    return parseListing(html);
  }
}

/** Devolve as vagas da listagem, sem repetir a mesma vaga de outra aba. */
export function parseListing(html: string): JobSearchResult[] {
  const seen = new Set<string>();
  const results: JobSearchResult[] = [];

  for (const card of html.match(CARD) ?? []) {
    const id = /data-opportunity-id="(\d+)"/.exec(card)?.[1];

    if (!id || seen.has(id)) {
      continue;
    }

    const result = toResult(card);

    if (result) {
      seen.add(id);
      results.push(result);
    }
  }

  return results;
}

function toResult(card: string): JobSearchResult | null {
  const href = /<a href="([^"]+)"/.exec(card)?.[1];
  const titleHtml =
    /<span class="opportunity-card__text">([\s\S]*?)<\/span>/.exec(card)?.[1];
  const pills = [
    ...card.matchAll(/<span class="pills__pill">([\s\S]*?)<\/span>/g),
  ].map((match) => htmlToText(match[1], 200));

  const url = href ? canonicalJobUrl(href) : null;
  const title = titleHtml ? htmlToText(titleHtml, 200) : '';

  if (!url || !title) {
    return null;
  }

  // A primeira pílula é a modalidade; a cidade vem depois, quando existe.
  const [modality, ...places] = pills;
  const location = places.join(', ') || null;

  return {
    company: COMPANY,
    title,
    url,
    source: 'cwi',
    description: null,
    stack: stackFromText(title),
    requirements: [],
    benefits: [],
    seniority: seniorityFromTitle(title),
    workModel: modalityOf(modality),
    contractType: null,
    location,
    salaryMin: null,
    salaryMax: null,
    salaryCurrency: null,
    weeklyHours: null,
    postedAt: null,
  };
}
