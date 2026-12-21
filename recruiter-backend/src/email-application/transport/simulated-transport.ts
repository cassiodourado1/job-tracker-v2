import { randomUUID } from 'node:crypto';
import type {
  EmailTransport,
  OutgoingEmail,
  SendOutcome,
} from './email-transport';

/**
 * - `aceita`: o caso normal.
 * - `recusa`: o provedor respondeu que não.
 * - `perde_resposta`: a mensagem SAIU, e a conexão caiu antes da resposta. É
 *   o caso que justifica o estado `incerto`.
 */
export type SimulatedBehavior = 'aceita' | 'recusa' | 'perde_resposta';

/**
 * Transporte que não fala com rede nenhuma: guarda as mensagens em memória.
 *
 * Não está registrado no módulo do Nest de propósito. Ligado no app de
 * verdade, ele marcaria como aceita uma candidatura que nunca saiu.
 */
export class SimulatedTransport implements EmailTransport {
  readonly sent: OutgoingEmail[] = [];

  constructor(
    readonly senderAddress: string,
    private readonly behaviorFor: (
      email: OutgoingEmail,
    ) => SimulatedBehavior = () => 'aceita',
  ) {}

  send(email: OutgoingEmail): Promise<SendOutcome> {
    const behavior = this.behaviorFor(email);

    if (behavior === 'recusa') {
      return Promise.resolve({
        outcome: 'recusado',
        reason: 'Recusado pelo provedor simulado',
      });
    }

    this.sent.push(email);

    if (behavior === 'perde_resposta') {
      return Promise.reject(new Error('Conexão simulada interrompida'));
    }

    return Promise.resolve({
      outcome: 'aceito',
      providerMessageId: `simulado-${randomUUID()}`,
    });
  }
}
