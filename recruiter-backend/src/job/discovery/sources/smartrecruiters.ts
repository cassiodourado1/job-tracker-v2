import { z } from 'zod';
import type { JobSearchResult, Seniority, WorkModel } from '@recruit/shared';
import { fetchPublicJson } from '../../safe-fetch';
import { canonicalJobUrl } from '../canonical-url';
import {
  contractTypeFromLabel,
  fold,
  seniorityFromTitle,
  stackFromText,
  toIsoDate,
} from '../normalize';
import type { DiscoveryQuery, DiscoverySource } from '../provider';
import { boardsFor, parseEach } from '../provider';

/**
 * SmartRecruiters — board público por empresa.
 *
 * A API lista as vagas com `country=br`, 100 por página. A listagem não traz a
 * descrição: abrir cada vaga custaria uma requisição a mais por vaga, e por
 * isso a descrição fica em branco. O título, a cidade, a modalidade (remoto) e
 * o nível já vêm na listagem.
 *
 * A empresa é o slug do endereço: `careers.smartrecruiters.com/<slug>`.
 */

const PAGE_SIZE = 100;
/** Três páginas: 300 vagas do Brasil por empresa, o suficiente para o board. */
const MAX_PAGES = 3;

const postingSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().min(1),
    releasedDate: z.string().nullish(),
    location: z
      .object({
        city: z.string().nullish(),
        region: z.string().nullish(),
        country: z.string().nullish(),
        remote: z.boolean().nullish(),
      })
      .nullish(),
    company: z.object({ name: z.string().nullish() }).nullish(),
    experienceLevel: z.object({ label: z.string().nullish() }).nullish(),
    typeOfEmployment: z.object({ label: z.string().nullish() }).nullish(),
    function: z.object({ label: z.string().nullish() }).nullish(),
  })
  .passthrough();

const pageSchema = z.object({
  totalFound: z.number().int().nonnegative(),
  content: z.array(z.unknown()),
});

export class SmartRecruitersSource implements DiscoverySource {
  readonly name = 'smartrecruiters';

  constructor(private readonly boards: readonly string[]) {}

  async fetch(query: DiscoveryQuery = {}): Promise<JobSearchResult[]> {
    const boards = await Promise.allSettled(
      boardsFor(query, 'smartrecruiters', this.boards).map((slug) =>
        readBoard(slug),
      ),
    );

    // allSettled: um board fora do ar não derruba os outros.
    return boards.flatMap((board) =>
      board.status === 'fulfilled' ? board.value : [],
    );
  }
}

async function readBoard(slug: string): Promise<JobSearchResult[]> {
  const results: JobSearchResult[] = [];

  for (let page = 0; page < MAX_PAGES; page += 1) {
    const url = new URL(
      `https://api.smartrecruiters.com/v1/companies/${encodeURIComponent(slug)}/postings`,
    );
    url.searchParams.set('country', 'br');
    url.searchParams.set('limit', String(PAGE_SIZE));
    url.searchParams.set('offset', String(page * PAGE_SIZE));

    const payload = pageSchema.safeParse(await fetchPublicJson(url.toString()));

    if (!payload.success) {
      throw new Error(`resposta inesperada do board SmartRecruiters "${slug}"`);
    }

    results.push(
      ...parseEach(payload.data.content, (raw) => toResult(raw, slug)).ok,
    );

    if ((page + 1) * PAGE_SIZE >= payload.data.totalFound) {
      break;
    }
  }

  return results;
}

function modalityOf(remote: boolean | null | undefined): WorkModel | null {
  // A API só diz se a vaga é remota. Híbrido ou presencial não aparecem aqui,
  // então o campo fica vazio em vez de chutar.
  return remote === true ? 'remoto' : null;
}

function seniorityOf(
  label: string | null | undefined,
  title: string,
): Seniority | null {
  const fromTitle = seniorityFromTitle(title);

  if (fromTitle) {
    return fromTitle;
  }

  const value = label ? fold(label) : '';

  if (/entry|intern|junior|associate|estagi/.test(value)) {
    return 'junior';
  }
  if (/mid|pleno|intermed/.test(value)) {
    return 'pleno';
  }
  if (/senior|executive|director|lead|manager|especialista/.test(value)) {
    return 'senior';
  }

  return null;
}

export function toResult(raw: unknown, slug: string): JobSearchResult | null {
  const parsed = postingSchema.safeParse(raw);

  if (!parsed.success) {
    return null;
  }

  const job = parsed.data;
  const url = canonicalJobUrl(
    `https://jobs.smartrecruiters.com/${encodeURIComponent(slug)}/${encodeURIComponent(job.id)}`,
  );

  if (!url) {
    return null;
  }

  const place = job.location ?? {};
  const location =
    [place.city, place.region, place.country?.toUpperCase()]
      .map((part) => part?.trim())
      .filter(Boolean)
      .join(', ') || null;

  return {
    // O nome vem da própria vaga; o slug é só o identificador do endereço.
    company: job.company?.name?.trim() || titleCase(slug),
    title: job.name,
    url,
    source: 'smartrecruiters',
    description: null,
    stack: stackFromText(job.name, job.function?.label ?? null),
    requirements: [],
    benefits: [],
    seniority: seniorityOf(job.experienceLevel?.label, job.name),
    workModel: modalityOf(place.remote),
    contractType: contractTypeFromLabel(job.typeOfEmployment?.label ?? null),
    location,
    salaryMin: null,
    salaryMax: null,
    salaryCurrency: null,
    weeklyHours: null,
    postedAt: toIsoDate(job.releasedDate ?? null),
  };
}

function titleCase(slug: string): string {
  return slug
    .split(/[-_]/)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}
