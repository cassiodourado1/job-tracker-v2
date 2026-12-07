import { z } from 'zod';
import type { JobSearchResult, Seniority, WorkModel } from '@recruit/shared';
import { fetchPublicPage } from '../../safe-fetch';
import { canonicalJobUrl } from '../canonical-url';
import {
  contractTypeFromLabel,
  fold,
  seniorityFromTitle,
  stackFromText,
  toIsoDate,
} from '../normalize';
import type { DiscoverySource } from '../provider';

/**
 * Vibe Coders (vagas.comunidadevibecoders.com.br) — site em Next.js.
 *
 * A página da listagem não traz HTML de vaga: traz os dados em JSON, dentro
 * do payload de renderização (`self.__next_f.push`). Cada vaga é um objeto que
 * começa em `{"codigo":"..."`. Lê-se a listagem geral e as de nível júnior e
 * sênior, que trazem as vagas mais recentes de cada faixa.
 *
 * O link da vaga é `/vagas/<nivel>/<codigo>.md`, o mesmo que o sitemap publica.
 * Não se usa a query (`?v=`): `canonicalJobUrl` a descarta, e todas as vagas
 * virariam uma só.
 *
 * Vagas com `gringa: true` são de empresas de fora e ficam de fora, como nas
 * outras fontes de Brasil.
 */

const ORIGIN = 'https://vagas.comunidadevibecoders.com.br';
const LISTINGS = [
  `${ORIGIN}/vagas/index.md`,
  `${ORIGIN}/vagas/index.md?nivel=junior`,
  `${ORIGIN}/vagas/index.md?nivel=senior`,
];
const MAX_DESCRIPTION = 4_000;

const vagaSchema = z
  .object({
    codigo: z.string().min(1),
    cargo: z.string().min(1),
    empresa: z.string().nullish(),
    nivel: z.string().nullish(),
    modalidade: z.string().nullish(),
    local: z.string().nullish(),
    requisitos: z.string().nullish(),
    desejaveis: z.string().nullish(),
    criada_em: z.string().nullish(),
    gringa: z.boolean().nullish(),
    ativa: z.boolean().nullish(),
  })
  .passthrough();

export class VibeCodersSource implements DiscoverySource {
  readonly name = 'vibecoders';

  /**
   * Cada listagem leva de um a quatro segundos, e as três somadas estouravam o
   * prazo padrão de 15 segundos. Com as três em paralelo, o prazo maior cobre
   * a mais lenta.
   */
  readonly deadlineMs = 30_000;

  async fetch(): Promise<JobSearchResult[]> {
    const pages = await Promise.allSettled(
      LISTINGS.map((listing) => fetchPublicPage(listing)),
    );
    const byCode = new Map<string, JobSearchResult>();
    let lastError: unknown = null;

    for (const page of pages) {
      if (page.status === 'rejected') {
        lastError = page.reason;
        continue;
      }

      for (const raw of readVagas(page.value.html)) {
        const result = toResult(raw);

        if (result && !byCode.has(raw.codigo)) {
          byCode.set(raw.codigo, result);
        }
      }
    }

    // Só falha se nenhuma listagem respondeu: uma página fora do ar não apaga
    // as vagas das outras.
    if (byCode.size === 0 && lastError) {
      throw lastError instanceof Error
        ? lastError
        : new Error('nenhuma listagem respondeu');
    }

    return [...byCode.values()];
  }
}

/**
 * Extrai os objetos de vaga do payload de renderização. Devolve só os que
 * passam pelo schema; o resto é ignorado sem derrubar a leitura.
 */
export function readVagas(html: string): z.infer<typeof vagaSchema>[] {
  const payload = flightPayload(html);
  const found: z.infer<typeof vagaSchema>[] = [];
  const seen = new Set<string>();

  for (const match of payload.matchAll(/\{"codigo":"/g)) {
    const json = balancedObject(payload, match.index ?? 0);

    if (!json) {
      continue;
    }

    let raw: unknown;

    try {
      raw = JSON.parse(json);
    } catch {
      continue;
    }

    const parsed = vagaSchema.safeParse(raw);

    if (parsed.success && !seen.has(parsed.data.codigo)) {
      seen.add(parsed.data.codigo);
      found.push(parsed.data);
    }
  }

  return found;
}

/** Concatena os trechos `self.__next_f.push([1,"..."])` já decodificados. */
function flightPayload(html: string): string {
  const chunks = [
    ...html.matchAll(/self\.__next_f\.push\(\[1,"((?:[^"\\]|\\.)*)"\]\)/g),
  ];

  return chunks
    .map((match) => {
      try {
        return JSON.parse(`"${match[1]}"`) as string;
      } catch {
        return '';
      }
    })
    .join('');
}

/**
 * Recorta o objeto JSON que começa em `start`, respeitando aspas e chaves
 * aninhadas. Devolve null se o objeto não fecha dentro do payload.
 */
export function balancedObject(text: string, start: number): string | null {
  let depth = 0;
  let inString = false;

  for (let i = start; i < text.length; i += 1) {
    const char = text[i];

    if (inString) {
      if (char === '\\') {
        i += 1;
      } else if (char === '"') {
        inString = false;
      }
      continue;
    }

    if (char === '"') {
      inString = true;
    } else if (char === '{') {
      depth += 1;
    } else if (char === '}') {
      depth -= 1;
      if (depth === 0) {
        return text.slice(start, i + 1);
      }
    }
  }

  return null;
}

function modalityOf(value: string | null | undefined): WorkModel | null {
  const folded = value ? fold(value) : '';

  if (folded.includes('remoto')) {
    return 'remoto';
  }
  if (folded.includes('hibrido')) {
    return 'hibrido';
  }
  if (folded.includes('presencial')) {
    return 'presencial';
  }

  return null;
}

/**
 * O título vem antes do campo `nivel`: o site às vezes marca "junior" numa vaga
 * cujo título diz "pleno". O campo entra só quando o título não diz nada.
 */
function seniorityOf(
  nivel: string | null | undefined,
  title: string,
): Seniority | null {
  const fromTitle = seniorityFromTitle(title);

  if (fromTitle) {
    return fromTitle;
  }

  switch (nivel ? fold(nivel) : '') {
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

export function toResult(
  raw: z.infer<typeof vagaSchema>,
): JobSearchResult | null {
  // Vaga fechada ou de empresa de fora não entra.
  if (raw.ativa === false || raw.gringa === true) {
    return null;
  }

  const nivel = raw.nivel ? fold(raw.nivel) : 'vagas';
  const url = canonicalJobUrl(`${ORIGIN}/vagas/${nivel}/${raw.codigo}.md`);

  if (!url) {
    return null;
  }

  const description = [raw.requisitos, raw.desejaveis]
    .filter((part): part is string => Boolean(part?.trim()))
    .join('\n\n')
    .slice(0, MAX_DESCRIPTION);

  return {
    company: raw.empresa?.trim() || 'Empresa não informada',
    title: raw.cargo,
    url,
    source: 'vibecoders',
    description: description || null,
    // Vocabulário fechado: as tecnologias saem do texto, não da lista que o
    // anunciante preenche (seção 5 do CLAUDE.md).
    stack: stackFromText(raw.cargo, description),
    requirements: [],
    benefits: [],
    seniority: seniorityOf(raw.nivel, raw.cargo),
    workModel: modalityOf(raw.modalidade),
    contractType: contractTypeFromLabel(raw.modalidade ?? null),
    location: raw.local?.trim() || null,
    salaryMin: null,
    salaryMax: null,
    salaryCurrency: null,
    weeklyHours: null,
    postedAt: toIsoDate(raw.criada_em ?? null),
  };
}
