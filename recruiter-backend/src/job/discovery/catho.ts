import { z } from 'zod';
import type { JobSearchResult } from '@recruit/shared';
import {
  seniorityFromTitle,
  stackFromText,
  workModelFromText,
} from './normalize';

/**
 * Vagas da Catho: parsing puro, sem banco nem rede.
 *
 * A Catho não tem API pública e o §5 proíbe acesso automatizado ao site, então
 * a fonte só lê o que já chegou por outro caminho: emails verificados e um
 * arquivo JSON local que você alimenta. Aqui fica a parte que não depende de
 * onde veio o dado: validar o link e reconhecer a vaga pelo id.
 */

export const CATHO_SOURCE = 'catho';

/** Quando o email não traz empresa, o campo não pode ficar vazio nem virar "Catho". */
export const CATHO_NO_COMPANY = 'Empresa não informada';

/**
 * Só o host oficial. Um subdomínio qualquer de catho.com.br não é, por si, a
 * vaga: a lista é explícita para que um host novo seja uma decisão, não uma
 * brecha.
 */
const CATHO_HOSTS = new Set(['catho.com.br', 'www.catho.com.br']);

/** `/vagas/<slug>/<id>`, com barra final opcional. O id é o que identifica. */
const JOB_PATH = /^\/vagas\/([a-z0-9-]+)\/(\d+)\/?$/i;

/** Link inteiro dentro de um texto (corpo de email). O lookahead impede casar um id cortado. */
const LINK_IN_TEXT =
  /https?:\/\/(?:www\.)?catho\.com\.br\/vagas\/[a-z0-9-]+\/\d+(?![\w-])/gi;

export interface CathoJobRef {
  /** Id numérico da Catho: a identidade para dedupe. */
  id: string;
  /** Link canônico: https, `www`, sem query nem fragmento de rastreio. */
  url: string;
  slug: string;
}

/**
 * Reconhece um link individual de vaga da Catho. Devolve `null` para qualquer
 * coisa fora do formato: outro host, outro protocolo, credencial embutida,
 * porta, ou caminho que não seja `/vagas/<slug>/<id>`.
 */
export function cathoJobRef(raw: string): CathoJobRef | null {
  let url: URL;

  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }

  if (url.protocol !== 'https:') {
    return null;
  }

  if (!CATHO_HOSTS.has(url.hostname.toLowerCase())) {
    return null;
  }

  // Credencial ou porta no link não aparecem em um anúncio legítimo. Recusar é
  // mais barato que reescrever e torcer para o resultado ser o certo.
  if (url.username || url.password || url.port) {
    return null;
  }

  const match = JOB_PATH.exec(url.pathname);

  if (!match) {
    return null;
  }

  const slug = match[1].toLowerCase();
  const id = match[2];

  return {
    id,
    slug,
    url: `https://www.catho.com.br/vagas/${slug}/${id}`,
  };
}

/** Todos os links de vaga da Catho dentro de um texto livre, já validados. */
export function cathoRefsInText(text: string): CathoJobRef[] {
  const refs: CathoJobRef[] = [];

  for (const match of text.matchAll(LINK_IN_TEXT)) {
    const ref = cathoJobRef(match[0]);

    if (ref) {
      refs.push(ref);
    }
  }

  return refs;
}

/**
 * Título a partir do slug, para o caso do email, que traz só o link.
 *
 * É uma aproximação e fica declarada como tal na documentação: o slug é o
 * título escrito com hífens, e não o título exato do anúncio. Sem isso o card
 * não teria nome nenhum.
 */
export function titleFromSlug(slug: string): string {
  const words = slug.split('-').filter(Boolean).join(' ');

  return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * Um item do arquivo JSON. Tudo que vem de fora é validado aqui, campo a
 * campo: o arquivo é uma pesquisa de terceiros, não um contrato nosso.
 */
const fileItemSchema = z.object({
  title: z.string().trim().min(1).max(200),
  company: z.string().trim().min(1).max(200),
  url: z.string().max(2000),
  location: z.string().trim().max(200).nullish(),
  description: z.string().max(20_000).nullish(),
  postedAt: z.iso.datetime().nullish(),
});

export type CathoFileItem = z.infer<typeof fileItemSchema>;

/**
 * Lê o conteúdo do arquivo. Item inválido é descartado e contado, nunca derruba
 * a lista: é a mesma regra de `parseEach` nas outras fontes.
 */
export function parseCathoFile(data: unknown): {
  items: { item: CathoFileItem; ref: CathoJobRef }[];
  dropped: number;
} {
  if (!Array.isArray(data)) {
    return { items: [], dropped: 0 };
  }

  const items: { item: CathoFileItem; ref: CathoJobRef }[] = [];
  let dropped = 0;

  for (const raw of data) {
    const parsed = fileItemSchema.safeParse(raw);
    const ref = parsed.success
      ? cathoJobRef((raw as { url: string }).url)
      : null;

    if (!parsed.success || !ref) {
      dropped += 1;
      continue;
    }

    items.push({ item: parsed.data, ref });
  }

  return { items, dropped };
}

/** Do item do arquivo para o contrato de busca. Nenhum campo é inventado. */
export function resultFromFile(
  item: CathoFileItem,
  ref: CathoJobRef,
): JobSearchResult {
  return {
    company: item.company,
    title: item.title,
    url: ref.url,
    source: CATHO_SOURCE,
    description: item.description ?? null,
    // Vocabulário fechado: a tecnologia não é escolhida por quem publica.
    stack: stackFromText(item.title, item.description ?? null),
    requirements: [],
    benefits: [],
    seniority: seniorityFromTitle(item.title),
    // Só o local, pelo mesmo motivo do LinkedIn: um `presencial` falso
    // eliminaria a vaga em `matches()`.
    workModel: workModelFromText(item.location ?? null),
    contractType: null,
    location: item.location ?? null,
    salaryMin: null,
    salaryMax: null,
    salaryCurrency: null,
    weeklyHours: null,
    postedAt: item.postedAt ?? null,
  };
}

/**
 * Do link num email para o contrato de busca. Só o link e o slug são
 * conhecidos: empresa, local e descrição ficam vazios, e a data é a do
 * primeiro email que citou a vaga, o teto honesto do que sabemos.
 */
export function resultFromEmail(
  ref: CathoJobRef,
  firstSeen: Date,
): JobSearchResult {
  const title = titleFromSlug(ref.slug);

  return {
    company: CATHO_NO_COMPANY,
    title,
    url: ref.url,
    source: CATHO_SOURCE,
    description: null,
    stack: stackFromText(title),
    requirements: [],
    benefits: [],
    seniority: seniorityFromTitle(title),
    workModel: null,
    contractType: null,
    location: null,
    salaryMin: null,
    salaryMax: null,
    salaryCurrency: null,
    weeklyHours: null,
    postedAt: firstSeen.toISOString(),
  };
}
