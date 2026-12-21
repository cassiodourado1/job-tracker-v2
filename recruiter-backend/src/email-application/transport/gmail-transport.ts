import type {
  EmailTransport,
  OutgoingEmail,
  SendOutcome,
} from './email-transport';
import { GmailApi, GmailAuthError } from './gmail-api';
import { buildMime, UnsafeMessageError } from './mime';

/**
 * Envio pelo Gmail. Só existe com a configuração explícita (ver a fábrica).
 *
 * Os três desfechos seguem a regra do transporte:
 * - `recusado`: o Gmail rejeitou, ou a mensagem nem chegou a ser montada.
 *   Nada saiu, e a vaga volta.
 * - `aceito`: o Gmail deu o id da mensagem. Aceite não é entrega.
 * - exceção (rede, timeout, 5xx): o envio pode ter saído. O despacho marca
 *   `incerto` e nunca reenvia.
 */
export class GmailTransport implements EmailTransport {
  readonly registersApplication = true;

  constructor(
    readonly senderAddress: string,
    private readonly api: GmailApi,
  ) {}

  async send(email: OutgoingEmail): Promise<SendOutcome> {
    if (email.from.address !== this.senderAddress) {
      return recusado(
        'O remetente não é a conta configurada. Nada foi enviado.',
      );
    }

    let raw: string;

    try {
      raw = Buffer.from(buildMime(email), 'utf8').toString('base64url');
    } catch (error) {
      if (error instanceof UnsafeMessageError) {
        return recusado('A mensagem tem cabeçalho inválido. Nada foi enviado.');
      }

      throw error;
    }

    let token: string;

    try {
      token = await this.api.accessToken();
    } catch (error) {
      if (error instanceof GmailAuthError) {
        return recusado(
          'Não consegui autenticar na conta Gmail. Nada foi enviado.',
        );
      }

      throw error;
    }

    // Sem `catch` de propósito: exceção aqui é `incerto` no despacho.
    const result = await this.api.send(raw, token);

    if (result.outcome === 'aceito') {
      return { outcome: 'aceito', providerMessageId: result.id };
    }

    return recusado(`O Gmail recusou a mensagem (HTTP ${result.status}).`);
  }
}

function recusado(reason: string): SendOutcome {
  return { outcome: 'recusado', reason };
}
