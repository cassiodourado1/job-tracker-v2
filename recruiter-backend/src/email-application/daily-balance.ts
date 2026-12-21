import type { DailyBalance } from '@recruit/shared';

/** Horário de Brasília. Fixo: o Brasil não tem horário de verão desde 2019. */
const BRASILIA_OFFSET_MS = -3 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * A meia-noite de Brasília do dia de `now`. O teto é "por dia" como você
 * conta os dias; em UTC ele viraria às 21h, no meio da noite de uso.
 */
export function startOfDay(now: Date): Date {
  const local = now.getTime() + BRASILIA_OFFSET_MS;

  return new Date(Math.floor(local / DAY_MS) * DAY_MS - BRASILIA_OFFSET_MS);
}

/** Nunca negativo: baixar o teto depois de usar mais que ele dá saldo zero. */
export function balanceOf(limit: number, used: number): DailyBalance {
  return { limit, used, remaining: Math.max(0, limit - used) };
}
