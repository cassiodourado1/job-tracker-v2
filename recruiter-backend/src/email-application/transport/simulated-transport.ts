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

export interface SimulatedOptions {
  behaviorFor?: (email: OutgoingEmail) => SimulatedBehavior;
  /**
   * Nos testes: `true`, para exercitar o registro de candidatura como o Gmail
   * faria. No app: `false` (ver `EmailTransport.registersApplication`).
   */
  registersApplication?: boolean;
}

/**
 * Transporte que não fala com rede nenhuma: guarda as mensagens em memória.
 *
 * No app, a fábrica só o entrega sem configuração explícita do Gmail, e com
 * `registersApplication: false`: o item fica `aceito` com id simulado, mas
 * nenhuma candidatura é registrada.
 */
export class SimulatedTransport implements EmailTransport {
  readonly sent: OutgoingEmail[] = [];
  readonly registersApplication: boolean;
  private readonly behaviorFor: (email: OutgoingEmail) => SimulatedBehavior;

  constructor(
    readonly senderAddress: string,
    options: SimulatedOptions = {},
  ) {
    this.behaviorFor = options.behaviorFor ?? (() => 'aceita');
    this.registersApplication = options.registersApplication ?? true;
  }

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
