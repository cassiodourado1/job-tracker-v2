/**
 * Os anúncios marcados para candidatura por email. Mora fora do componente de
 * descoberta porque precisa sobreviver a paginar, filtrar e reordenar: a lista
 * da tela troca, mas a marcação é sua e não pode sumir com a página.
 *
 * Chave é a URL do ANÚNCIO, não a da vaga. Um card com três anúncios iguais
 * tem três URLs, e marcar um não marca os outros (o servidor também não).
 */

export interface SelectedAd {
  jobUrl: string;
  company: string;
  title: string;
  source: string;
}

export type AdSelection = ReadonlyMap<string, SelectedAd>;

export function toggleAd(selection: AdSelection, ad: SelectedAd): AdSelection {
  const next = new Map(selection);

  if (next.has(ad.jobUrl)) {
    next.delete(ad.jobUrl);
  } else {
    next.set(ad.jobUrl, ad);
  }

  return next;
}

/** Marca os que ainda não estão marcados; os já marcados ficam como estão. */
export function addAds(
  selection: AdSelection,
  ads: readonly SelectedAd[],
): AdSelection {
  const next = new Map(selection);

  for (const ad of ads) {
    if (!next.has(ad.jobUrl)) {
      next.set(ad.jobUrl, ad);
    }
  }

  return next;
}

export function removeAds(
  selection: AdSelection,
  jobUrls: readonly string[],
): AdSelection {
  const next = new Map(selection);

  for (const url of jobUrls) {
    next.delete(url);
  }

  return next;
}
