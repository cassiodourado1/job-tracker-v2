/** Só o que a fábrica entrega ao adaptador. Nada disto sai em log. */
export interface GmailCredentials {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
}

/** `fetch` injetável: os testes passam um falso, e nenhuma rede é usada. */
export type FetchLike = (
  input: string,
  init?: RequestInit,
) => Promise<Response>;

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const SEND_URL = 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send';

/** Tempo máximo de cada chamada. Estourar não garante que não saiu. */
const TIMEOUT_MS = 30_000;
/** Renova o token um minuto antes de vencer. */
const TOKEN_MARGIN_MS = 60_000;

/**
 * Resposta do envio quando o Gmail a deu. Qualquer outra coisa (rede, timeout,
 * 5xx, corpo sem id) é exceção, e vira `incerto` no envio.
 */
export type GmailSendResult =
  { outcome: 'aceito'; id: string } | { outcome: 'recusado'; status: number };

/** Falha ao obter o token: nada chegou a ser enviado. */
export class GmailAuthError extends Error {}

/**
 * Chamadas da API do Gmail, e só elas: troca do refresh token por um token de
 * acesso e `users.messages.send`. Escopo mínimo, `gmail.send`.
 */
export class GmailApi {
  private token: { value: string; expiresAt: number } | null = null;

  constructor(
    private readonly credentials: GmailCredentials,
    private readonly fetchFn: FetchLike,
    private readonly now: () => number = Date.now,
  ) {}

  async accessToken(): Promise<string> {
    if (this.token && this.token.expiresAt > this.now()) {
      return this.token.value;
    }

    let response: Response;

    try {
      response = await this.fetchFn(TOKEN_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: this.credentials.clientId,
          client_secret: this.credentials.clientSecret,
          refresh_token: this.credentials.refreshToken,
          grant_type: 'refresh_token',
        }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new GmailAuthError('token indisponível');
    }

    if (!response.ok) {
      throw new GmailAuthError(`token recusado (${response.status})`);
    }

    // Corpo que não é JSON também é falha de token: nada foi enviado ainda.
    const body = (await response.json().catch(() => null)) as {
      access_token?: unknown;
      expires_in?: unknown;
    } | null;

    if (
      !body ||
      typeof body !== 'object' ||
      typeof body.access_token !== 'string' ||
      typeof body.expires_in !== 'number'
    ) {
      throw new GmailAuthError('resposta de token inválida');
    }

    this.token = {
      value: body.access_token,
      expiresAt: this.now() + body.expires_in * 1000 - TOKEN_MARGIN_MS,
    };

    return body.access_token;
  }

  /**
   * Envia um `raw` (RFC 2822 em base64url). Lança quando não há resposta
   * definitiva: o chamador trata isso como resultado incerto.
   */
  async send(raw: string, accessToken: string): Promise<GmailSendResult> {
    const response = await this.fetchFn(SEND_URL, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${accessToken}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ raw }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });

    // 408 e 5xx podem ter enviado. Os outros 4xx são rejeição: nada saiu.
    if (
      response.status === 408 ||
      (response.status >= 500 && response.status <= 599)
    ) {
      throw new Error(`resposta ambígua (${response.status})`);
    }

    if (!response.ok) {
      return { outcome: 'recusado', status: response.status };
    }

    const body = (await response.json()) as { id?: unknown };

    if (typeof body.id !== 'string' || body.id.length === 0) {
      throw new Error('envio sem identificador');
    }

    return { outcome: 'aceito', id: body.id };
  }
}
