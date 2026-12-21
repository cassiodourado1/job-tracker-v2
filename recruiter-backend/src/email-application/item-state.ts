import { EMAIL_ITEM_TRANSITIONS } from '@recruit/shared';
import type { EmailItemState } from '@recruit/shared';

/**
 * De quais estados se chega a `to`.
 *
 * Vai no `where` de cada mudança: a transição inválida não acha a linha, em
 * vez de depender de alguém ter lido o estado antes. Entre ler e gravar, o
 * envio pode ter começado.
 */
export function statesBefore(to: EmailItemState): EmailItemState[] {
  return (Object.keys(EMAIL_ITEM_TRANSITIONS) as EmailItemState[]).filter(
    (from) => EMAIL_ITEM_TRANSITIONS[from].includes(to),
  );
}
