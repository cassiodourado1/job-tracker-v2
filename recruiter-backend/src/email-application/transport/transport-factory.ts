import type { EmailTransportFactory } from './email-transport';
import { GmailApi } from './gmail-api';
import type { FetchLike, GmailCredentials } from './gmail-api';
import { GmailTransport } from './gmail-transport';
import { SimulatedTransport } from './simulated-transport';

export interface GmailTransportConfig {
  /** `CANDIDATURA_GMAIL_ENABLED`. Desligado por padrão. */
  enabled: boolean;
  /** `CANDIDATURA_GMAIL_ACCOUNT`: a única conta que o envio aceita. */
  account?: string;
  clientId?: string;
  clientSecret?: string;
  refreshToken?: string;
}

/**
 * O envio com a configuração do Gmail ausente, ou com outra conta. Não cai
 * no simulador: a vaga fica na fila, com a reserva, até a configuração ser
 * corrigida. O simulador marcaria como enviado o que não saiu.
 */
export class EmailTransportUnavailableError extends Error {}

/**
 * Escolhe o transporte de cada remetente.
 *
 * - Flag desligada (o padrão): só o simulador, que não registra candidatura.
 *   Nenhuma credencial é lida.
 * - Flag ligada: o Gmail, com TODAS as credenciais e a conta igual ao
 *   remetente do perfil. Falta qualquer uma: a fábrica lança.
 *
 * `fetchFn` existe para os testes. Em produção é o `fetch` global.
 */
export function createEmailTransportFactory(
  config: GmailTransportConfig,
  fetchFn: FetchLike = (input, init) => fetch(input, init),
): EmailTransportFactory {
  if (!config.enabled) {
    return (senderAddress) =>
      new SimulatedTransport(senderAddress, { registersApplication: false });
  }

  const missing = [
    !config.account && 'CANDIDATURA_GMAIL_ACCOUNT',
    !config.clientId && 'GMAIL_CLIENT_ID',
    !config.clientSecret && 'GMAIL_CLIENT_SECRET',
    !config.refreshToken && 'GMAIL_REFRESH_TOKEN',
  ].filter((name): name is string => typeof name === 'string');

  if (missing.length > 0) {
    return () => {
      throw new EmailTransportUnavailableError(
        `Envio pelo Gmail ligado, mas falta configurar: ${missing.join(', ')}`,
      );
    };
  }

  const credentials: GmailCredentials = {
    clientId: config.clientId as string,
    clientSecret: config.clientSecret as string,
    refreshToken: config.refreshToken as string,
  };
  // Um cliente só: o token de acesso é reaproveitado entre envios.
  const api = new GmailApi(credentials, fetchFn);

  return (senderAddress) => {
    if (senderAddress !== config.account) {
      throw new EmailTransportUnavailableError(
        'O remetente do perfil não é a conta Gmail configurada',
      );
    }

    return new GmailTransport(senderAddress, api);
  };
}
