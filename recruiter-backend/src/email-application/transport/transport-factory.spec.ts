import {
  createEmailTransportFactory,
  EmailTransportUnavailableError,
} from './transport-factory';
import type { GmailTransportConfig } from './transport-factory';
import { GmailTransport } from './gmail-transport';
import { SimulatedTransport } from './simulated-transport';
import type { FetchLike } from './gmail-api';

const SENDER = 'pessoa@remetente.example';
const COMPLETE: GmailTransportConfig = {
  enabled: true,
  account: SENDER,
  clientId: 'cliente-sintetico',
  clientSecret: 'segredo-sintetico',
  refreshToken: 'refresh-sintetico',
};

/** Qualquer chamada de rede nesta suíte é erro. */
const noNetwork: FetchLike = () => {
  throw new Error('rede proibida nos testes');
};

describe('fábrica do transporte de candidatura por email', () => {
  it('desligada (o padrão): entrega só o simulador, que não registra candidatura', () => {
    const factory = createEmailTransportFactory({ enabled: false }, noNetwork);

    const transport = factory(SENDER);

    expect(transport).toBeInstanceOf(SimulatedTransport);
    expect(transport.registersApplication).toBe(false);
    expect(transport.senderAddress).toBe(SENDER);
  });

  it('desligada, mesmo com credenciais preenchidas, continua no simulador', () => {
    const factory = createEmailTransportFactory(
      { ...COMPLETE, enabled: false },
      noNetwork,
    );

    expect(factory(SENDER)).toBeInstanceOf(SimulatedTransport);
  });

  it('ligada sem uma credencial: falha fechada, sem cair no simulador', () => {
    const factory = createEmailTransportFactory(
      { ...COMPLETE, refreshToken: undefined },
      noNetwork,
    );

    expect(() => factory(SENDER)).toThrow(EmailTransportUnavailableError);
    expect(() => factory(SENDER)).toThrow('GMAIL_REFRESH_TOKEN');
  });

  it('ligada sem nenhuma configuração: lista tudo que falta, sem valor', () => {
    const factory = createEmailTransportFactory({ enabled: true }, noNetwork);

    let message = '';
    try {
      factory(SENDER);
    } catch (error) {
      message = (error as Error).message;
    }

    expect(message).toContain('CANDIDATURA_GMAIL_ACCOUNT');
    expect(message).toContain('GMAIL_CLIENT_ID');
    expect(message).toContain('GMAIL_CLIENT_SECRET');
    expect(message).toContain('GMAIL_REFRESH_TOKEN');
    expect(message).not.toContain('segredo');
  });

  it('ligada com a conta de outro remetente: recusa, e não envia', () => {
    const factory = createEmailTransportFactory(COMPLETE, noNetwork);

    expect(() => factory('outra@remetente.example')).toThrow(
      EmailTransportUnavailableError,
    );
  });

  it('ligada e completa: entrega o Gmail, que registra candidatura', () => {
    const factory = createEmailTransportFactory(COMPLETE, noNetwork);

    const transport = factory(SENDER);

    expect(transport).toBeInstanceOf(GmailTransport);
    expect(transport.registersApplication).toBe(true);
  });
});
