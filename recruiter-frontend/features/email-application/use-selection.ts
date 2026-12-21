"use client";

import { useCallback, useSyncExternalStore } from "react";
import { z } from "zod";
import type { AdSelection } from "@/features/email-application/selection";

/**
 * As vagas marcadas, guardadas na sessão da aba.
 *
 * "Filtrar" e os atalhos do painel recarregam a página, e em memória a
 * marcação sumia sem aviso. `sessionStorage`, e não `localStorage`: fechar a
 * aba encerra a triagem, e marcação de ontem não reaparece pronta para enviar.
 *
 * Guarda um perfil por vez: marcar em outro perfil descarta a do anterior.
 */
const KEY = "email-application:selection";
const EMPTY: AdSelection = new Map();

const storedSchema = z.object({
  profileId: z.string(),
  ads: z.array(
    z.object({
      jobUrl: z.string(),
      company: z.string(),
      title: z.string(),
      source: z.string(),
    }),
  ),
});

const listeners = new Set<() => void>();
/** A última leitura: o React exige o mesmo objeto enquanto nada mudou. */
let cached: { raw: string; profileId: string; ads: AdSelection } | null = null;

function read(profileId: string): AdSelection {
  let raw: string | null = null;

  try {
    raw = window.sessionStorage.getItem(KEY);
  } catch {
    // Armazenamento bloqueado: vale o que está em memória, como antes.
    return cached?.profileId === profileId ? cached.ads : EMPTY;
  }

  if (raw === null) {
    return EMPTY;
  }

  if (cached?.raw !== raw) {
    cached = parse(raw);
  }

  return cached?.profileId === profileId ? cached.ads : EMPTY;
}

function parse(raw: string): typeof cached {
  try {
    const { profileId, ads } = storedSchema.parse(JSON.parse(raw));

    return { raw, profileId, ads: new Map(ads.map((ad) => [ad.jobUrl, ad])) };
  } catch {
    return { raw, profileId: "", ads: EMPTY };
  }
}

function write(profileId: string, ads: AdSelection) {
  const raw = JSON.stringify({ profileId, ads: [...ads.values()] });

  cached = { raw, profileId, ads };

  try {
    window.sessionStorage.setItem(KEY, raw);
  } catch {
    // Sem armazenamento a marcação só não sobrevive a recarregar.
  }

  listeners.forEach((notify) => notify());
}

function subscribe(notify: () => void) {
  listeners.add(notify);

  return () => {
    listeners.delete(notify);
  };
}

export function useAdSelection(profileId: string) {
  const selection = useSyncExternalStore(
    subscribe,
    () => read(profileId),
    () => EMPTY,
  );
  const update = useCallback(
    (change: (current: AdSelection) => AdSelection) =>
      write(profileId, change(read(profileId))),
    [profileId],
  );

  return [selection, update] as const;
}
