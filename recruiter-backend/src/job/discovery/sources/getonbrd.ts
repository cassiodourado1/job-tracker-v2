import type { JobSearchResult, Seniority } from '@recruit/shared';
import { htmlToText } from '../../html-to-text';
import { fetchPublicFeed } from '../../safe-fetch';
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
 * Get on Board (getonbrd.com): quadro de vagas de tecnologia da América Latina.
 *
 * Lê o feed público de vagas, o caminho que a documentação do próprio site
 * indica. A API v0 não documenta o formato da listagem pública, então não é
 * usada. O feed traz todas as vagas publicadas de uma vez: uma requisição por
 * busca, e o cache da descoberta cobre o limite de 20 requisições a cada 5 s
 * por IP.
 *
 * Termos de uso: mostrar "Get on Board" como fonte e levar cada candidato à
 * página da vaga (o `url` do feed). A candidatura acontece lá, não aqui.
 */

const FEED = 'https://www.getonbrd.com/jobs/feed.xml';
const MAX_DESCRIPTION = 4_000;

export interface FeedJob {
  title: string | null;
  date: string | null;
  url: string | null;
  company: string | null;
  country: string | null;
  city: string | null;
  region: string | null;
  description: string | null;
  jobtype: string | null;
  experience: string | null;
}

/**
 * Lê os blocos `<job>` do feed. Os campos vêm em CDATA; um campo ausente ou
 * vazio fica `null`, sem derrubar a leitura do resto.
 */
export function parseFeed(xml: string): FeedJob[] {
  return [...xml.matchAll(/<job>([\s\S]*?)<\/job>/g)].map((match) => ({
    title: tagOf(match[1], 'title'),
    date: tagOf(match[1], 'date'),
    url: tagOf(match[1], 'url'),
    company: tagOf(match[1], 'company'),
    country: tagOf(match[1], 'country'),
    city: tagOf(match[1], 'city'),
    region: tagOf(match[1], 'region'),
    description: tagOf(match[1], 'description'),
    jobtype: tagOf(match[1], 'jobtype'),
    experience: tagOf(match[1], 'experience'),
  }));
}

function tagOf(block: string, tag: string): string | null {
  const match = block.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`));

  if (!match) {
    return null;
  }

  const inner = match[1].trim();
  const cdata = inner.match(/^<!\[CDATA\[([\s\S]*)\]\]>$/);
  const value = (cdata ? cdata[1] : inner).trim();

  return value === '' ? null : value;
}

/**
 * O feed mistura vagas de vários países. Ficam as que servem a quem procura
 * no Brasil: as que citam o Brasil (inclusive as de lista latino-americana) e
 * as remotas sem país fixo. Vaga só do Chile, do México etc. fica de fora.
 */
export function atendeBrasil(country: string): boolean {
  const folded = fold(country);

  return (
    folded.includes('brazil') ||
    folded.includes('brasil') ||
    folded.trim() === 'remote'
  );
}

/**
 * Converte uma vaga do feed no formato comum. Devolve `null` quando falta
 * título, empresa ou link válido, ou quando a vaga não atende ao Brasil.
 */
export function toResult(raw: FeedJob): JobSearchResult | null {
  if (!raw.title || !raw.company || !raw.url || !raw.country) {
    return null;
  }

  if (!atendeBrasil(raw.country)) {
    return null;
  }

  const url = canonicalJobUrl(raw.url);

  if (!url) {
    return null;
  }

  const description = raw.description
    ? htmlToText(raw.description, MAX_DESCRIPTION) || null
    : null;
  const remote = fold(raw.country).trim() === 'remote';

  return {
    company: raw.company,
    title: raw.title,
    url,
    source: 'getonbrd',
    description,
    stack: stackFromText(raw.title, description),
    requirements: [],
    benefits: [],
    seniority: seniorityOf(raw),
    workModel: remote ? 'remoto' : null,
    contractType: contractTypeFromLabel(raw.jobtype),
    location: locationOf(raw),
    // O feed publica o salário por mês e em moeda estrangeira, e o contrato
    // não guarda o período: deixar vazio é melhor que misturar com salário anual.
    salaryMin: null,
    salaryMax: null,
    salaryCurrency: null,
    weeklyHours: null,
    postedAt: raw.date ? toIsoDate(raw.date) : null,
  };
}

/**
 * O campo `experience` do feed é mais confiável que o título. Só os níveis
 * que têm correspondência clara entram; o resto cai no título, como nas outras
 * fontes. "Expert" e "No experience required" não têm equivalente exato, então
 * não chutam nada.
 */
const EXPERIENCE_LEVEL: Record<string, Seniority> = {
  junior: 'junior',
  'semi senior': 'pleno',
  senior: 'senior',
};

function seniorityOf(raw: FeedJob): Seniority | null {
  const level = raw.experience
    ? EXPERIENCE_LEVEL[fold(raw.experience)]
    : undefined;

  return level ?? seniorityFromTitle(raw.title ?? '');
}

/** Cidade e região quando existem; o país só se for um nome só. */
function locationOf(raw: FeedJob): string | null {
  const parts = [raw.city, raw.region];

  if (raw.country && !raw.country.includes(',')) {
    parts.push(raw.country);
  }

  const location = parts
    .filter((part): part is string => Boolean(part))
    .join(', ');

  return location === '' ? null : location;
}

export class GetOnBoardSource implements DiscoverySource {
  readonly name = 'getonbrd';

  async fetch(): Promise<JobSearchResult[]> {
    const xml = await fetchPublicFeed(FEED);
    const results: JobSearchResult[] = [];

    for (const raw of parseFeed(xml)) {
      const result = toResult(raw);

      if (result) {
        results.push(result);
      }
    }

    return results;
  }
}
