import { z } from 'zod';
import type { JobSearchResult, Seniority } from '@recruit/shared';
import { fetchPublicJson } from '../../safe-fetch';
import { canonicalJobUrl } from '../canonical-url';
import {
  contractTypeFromLabel,
  seniorityFromTitle,
  stackFromText,
  toIsoDate,
} from '../normalize';
import type { DiscoverySource } from '../provider';

/**
 * velrino/jobs — repositório público de vagas em forma de issues.
 *
 * Cada vaga é uma issue aberta, com seções em Markdown (Company, Job title,
 * Eligible location...) e labels de classificação (region:, level:, work:,
 * type:). Como o repositório recebe vagas todo dia, a leitura pega sempre as
 * issues mais novas: não há lista fixa de vagas, só uma janela do topo.
 *
 * LinkedIn: parte das issues copia vagas do LinkedIn (`job-source: linkedin:`).
 * O app não acessa o LinkedIn de forma automatizada (seção 5 do CLAUDE.md),
 * e aqui não é diferente: essas issues ficam de fora enquanto
 * `INCLUDE_LINKEDIN` for falso.
 */
export const INCLUDE_LINKEDIN = false;

const ENDPOINT = 'https://api.github.com/repos/velrino/jobs/issues';
const PER_PAGE = 100;

/**
 * Duas páginas: as 200 issues mais novas com label de Brasil. Sem token, o
 * GitHub deixa 60 consultas por hora, e a busca fica em cache por 15 minutos —
 * dez páginas por rodada esgotariam o limite em poucas buscas.
 */
const PAGES = 2;
const MAX_DESCRIPTION = 4_000;

const issueSchema = z
  .object({
    number: z.number(),
    title: z.string(),
    body: z.string().nullish(),
    created_at: z.string().nullish(),
    labels: z.array(z.object({ name: z.string() })).default([]),
    pull_request: z.unknown().optional(),
  })
  .passthrough();

export class GithubIssuesSource implements DiscoverySource {
  readonly name = 'github-velrino';

  async fetch(): Promise<JobSearchResult[]> {
    const results: JobSearchResult[] = [];

    for (let page = 1; page <= PAGES; page += 1) {
      const url = new URL(ENDPOINT);
      url.searchParams.set('state', 'open');
      url.searchParams.set('labels', 'region:brazil');
      url.searchParams.set('sort', 'created');
      url.searchParams.set('direction', 'desc');
      url.searchParams.set('per_page', String(PER_PAGE));
      url.searchParams.set('page', String(page));

      const payload = await fetchPublicJson(url.toString(), {
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
      });

      if (!Array.isArray(payload)) {
        throw new Error('resposta inesperada da API do GitHub');
      }

      for (const raw of payload) {
        const result = toResult(raw);

        if (result) {
          results.push(result);
        }
      }

      if (payload.length < PER_PAGE) {
        break;
      }
    }

    return results;
  }
}

/** Seções `## Titulo` do corpo, com o texto até a próxima seção. */
export function sectionsOf(body: string): Map<string, string> {
  const sections = new Map<string, string>();
  const parts = body.split(/^## /m).slice(1);

  for (const part of parts) {
    const newline = part.indexOf('\n');
    const heading = (newline === -1 ? part : part.slice(0, newline)).trim();
    const text = newline === -1 ? '' : part.slice(newline + 1).trim();

    sections.set(heading.toLowerCase(), text);
  }

  return sections;
}

/** Rótulos da seção "Classification": `- Work arrangement: remote`. */
function classificationOf(text: string): Map<string, string> {
  const values = new Map<string, string>();

  for (const line of text.split('\n')) {
    const match = /^-\s*([^:]+):\s*(.+)$/.exec(line.trim());

    if (match) {
      values.set(match[1].trim().toLowerCase(), match[2].trim());
    }
  }

  return values;
}

/** Origem declarada no comentário da primeira linha do corpo. */
export function sourceKeyOf(body: string): string | null {
  return /<!--\s*job-source:\s*([^\s>]+)\s*-->/.exec(body)?.[1] ?? null;
}

/** Primeiro link http(s) da seção de candidatura. */
function applyUrlOf(text: string | undefined): string | null {
  const match = /https?:\/\/[^\s)>\]]+/.exec(text ?? '');

  return match ? match[0] : null;
}

function seniorityFromLabel(
  level: string | undefined,
  title: string,
): Seniority | null {
  switch (level) {
    case 'intern':
    case 'entry-level':
    case 'junior':
      return 'junior';
    case 'mid':
      return 'pleno';
    case 'senior':
    case 'staff':
    case 'principal':
    case 'lead':
    case 'manager':
      return 'senior';
    default:
      return seniorityFromTitle(title);
  }
}

function workModelFromLabel(
  arrangement: string | undefined,
): JobSearchResult['workModel'] {
  switch (arrangement?.toLowerCase()) {
    case 'remote':
      return 'remoto';
    case 'hybrid':
      return 'hibrido';
    case 'on-site':
      return 'presencial';
    default:
      return null;
  }
}

export function toResult(raw: unknown): JobSearchResult | null {
  const parsed = issueSchema.safeParse(raw);

  if (!parsed.success || parsed.data.pull_request !== undefined) {
    return null;
  }

  const issue = parsed.data;
  const body = issue.body ?? '';
  const sourceKey = sourceKeyOf(body) ?? '';

  if (!INCLUDE_LINKEDIN && sourceKey.startsWith('linkedin:')) {
    return null;
  }

  const sections = sectionsOf(body);
  const classification = classificationOf(sections.get('classification') ?? '');

  const company = sections.get('company')?.split('\n')[0]?.trim() ?? '';
  const title = sections.get('job title')?.split('\n')[0]?.trim() ?? '';
  const url = canonicalJobUrl(
    applyUrlOf(sections.get('original posting and application')) ?? '',
  );

  if (!company || !title || !url) {
    return null;
  }

  const requirements = sections.get('requirements') ?? '';
  const responsibilities = sections.get('responsibilities') ?? '';
  const description = [responsibilities, requirements]
    .filter((part) => part.length > 0)
    .join('\n\n')
    .slice(0, MAX_DESCRIPTION);

  const location = sections.get('eligible location')?.split('\n')[0]?.trim();

  return {
    company,
    title,
    url,
    source: 'github-velrino',
    description: description || null,
    stack: stackFromText(title, description),
    requirements: [],
    benefits: [],
    seniority: seniorityFromLabel(
      classification.get('seniority') ??
        issue.labels
          .map((label) => label.name)
          .find((name) => name.startsWith('level:'))
          ?.slice('level:'.length),
      title,
    ),
    workModel: workModelFromLabel(classification.get('work arrangement')),
    contractType: contractTypeFromLabel(
      classification.get('employment type') ?? null,
    ),
    location: location || null,
    salaryMin: null,
    salaryMax: null,
    salaryCurrency: null,
    weeklyHours: null,
    postedAt: toIsoDate(issue.created_at ?? null),
  };
}
