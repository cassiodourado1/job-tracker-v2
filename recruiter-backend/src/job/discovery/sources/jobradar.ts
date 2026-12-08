import { z } from 'zod';
import type { JobSearchResult } from '@recruit/shared';
import { fetchPublicJson } from '../../safe-fetch';
import { canonicalJobUrl } from '../canonical-url';
import { contractTypeFromLabel, stackFromText, toIsoDate } from '../normalize';
import type { DiscoverySource } from '../provider';

/**
 * JobRadar — API com chave pessoal (`Authorization: Bearer ...`).
 *
 * A API não é pública: o próprio site pede uma chave a cada usuário. A chave
 * vem do `.env` (`JOBRADAR_API_KEY`), e sem ela a fonte fica desligada, como a
 * do Rebase. Nunca se usa a chave de outra pessoa.
 *
 * Forma da resposta, conforme a documentação da própria API:
 * `{ jobs: [...], total }`, com `limit` (máx. 100) e `offset`. Salário vem em
 * centavos.
 */

const ENDPOINT = 'https://api.jobradar.com.br/v1/jobs';
const PAGE_SIZE = 100;
/** Duas páginas: as 200 vagas mais recentes da API, como nas outras fontes. */
const PAGES = 2;
const MAX_DESCRIPTION = 4_000;

const jobSchema = z
  .object({
    id: z.union([z.number(), z.string()]),
    title: z.string().min(1),
    company: z.string().nullish(),
    position: z.string().nullish(),
    seniority: z.string().nullish(),
    city: z.string().nullish(),
    state: z.string().nullish(),
    country: z.string().nullish(),
    contract_type: z.string().nullish(),
    salary_min: z.number().nullish(),
    salary_max: z.number().nullish(),
    salary_currency: z.string().nullish(),
    date: z.string().nullish(),
    url: z.string().min(1),
    description: z.string().nullish(),
  })
  .passthrough();

const responseSchema = z.object({
  jobs: z.array(z.unknown()),
});

export class JobRadarSource implements DiscoverySource {
  readonly name = 'jobradar';

  constructor(private readonly apiKey: string) {}

  async fetch(): Promise<JobSearchResult[]> {
    const results: JobSearchResult[] = [];

    for (let page = 0; page < PAGES; page += 1) {
      const url = new URL(ENDPOINT);
      url.searchParams.set('is_international', '0');
      url.searchParams.set('limit', String(PAGE_SIZE));
      url.searchParams.set('offset', String(page * PAGE_SIZE));

      const payload = await this.request(url);
      const parsed = responseSchema.safeParse(payload);

      if (!parsed.success) {
        throw new Error('resposta inesperada da API JobRadar');
      }

      for (const raw of parsed.data.jobs) {
        const result = toResult(raw);

        if (result) {
          results.push(result);
        }
      }

      if (parsed.data.jobs.length < PAGE_SIZE) {
        break;
      }
    }

    return results;
  }

  /**
   * A chave nunca aparece na mensagem de erro, que vai para o log e para o
   * aviso de fonte que falhou.
   */
  private async request(url: URL): Promise<unknown> {
    try {
      return await fetchPublicJson(url.toString(), {
        Authorization: `Bearer ${this.apiKey}`,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : '';
      const status = /respondeu (\d{3})/.exec(message)?.[1];

      if (status === '401' || status === '403') {
        throw new Error(
          `a API JobRadar recusou a chave (${status}): confira JOBRADAR_API_KEY`,
        );
      }
      if (status === '429') {
        throw new Error('a API JobRadar limitou as consultas (429)');
      }
      throw new Error(`a API JobRadar falhou: ${message || 'erro de rede'}`);
    }
  }
}

function seniorityOf(
  value: string | null | undefined,
): JobSearchResult['seniority'] {
  switch (value?.toLowerCase()) {
    case 'junior':
      return 'junior';
    case 'pleno':
      return 'pleno';
    case 'senior':
      return 'senior';
    default:
      return null;
  }
}

export function toResult(raw: unknown): JobSearchResult | null {
  const parsed = jobSchema.safeParse(raw);

  if (!parsed.success) {
    return null;
  }

  const job = parsed.data;
  const url = canonicalJobUrl(job.url);

  if (!url) {
    return null;
  }

  const description = job.description?.trim()
    ? job.description.slice(0, MAX_DESCRIPTION)
    : null;

  const location =
    [job.city, job.state, job.country]
      .map((part) => part?.trim())
      .filter(Boolean)
      .join(', ') || null;

  // A API manda centavos; o resto do app guarda a moeda inteira.
  const salary = (cents: number | null | undefined): number | null =>
    typeof cents === 'number' && cents > 0 ? Math.round(cents / 100) : null;

  return {
    company: job.company?.trim() || 'Empresa não informada',
    title: job.title,
    url,
    source: 'jobradar',
    description,
    stack: stackFromText(job.title, job.position ?? null, description),
    requirements: [],
    benefits: [],
    seniority: seniorityOf(job.seniority),
    // A API não informa modalidade: o campo fica vazio em vez de chutar.
    workModel: null,
    contractType: contractTypeFromLabel(job.contract_type ?? null),
    location,
    salaryMin: salary(job.salary_min),
    salaryMax: salary(job.salary_max),
    salaryCurrency: job.salary_currency ?? null,
    weeklyHours: null,
    postedAt: toIsoDate(job.date ?? null),
  };
}
