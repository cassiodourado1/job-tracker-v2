import type { OutgoingEmail } from './email-transport';
import { GmailApi } from './gmail-api';
import type { FetchLike } from './gmail-api';
import { GmailTransport } from './gmail-transport';
import { buildMime, encodeHeader } from './mime';

/**
 * Adaptador do Gmail com `fetch` FALSO. Nenhuma credencial real, nenhuma
 * conta, nenhuma rede: o `fetch` global é trocado por uma função que falha, e
 * o adaptador recebe o falso explicitamente.
 */

const SENDER = 'pessoa@remetente.example';
const CREDENTIALS = {
  clientId: 'cliente-sintetico',
  clientSecret: 'segredo-sintetico',
  refreshToken: 'refresh-sintetico',
};
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const SEND_URL = 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send';

type Reply = { status: number; json?: unknown } | { fail: string };

interface Call {
  url: string;
  init?: RequestInit;
}

function fakeFetch(route: (url: string, call: number) => Reply) {
  const calls: Call[] = [];
  const fn: FetchLike = (url, init) => {
    calls.push({ url, init });
    const reply = route(url, calls.length);

    if ('fail' in reply) {
      return Promise.reject(new Error(reply.fail));
    }

    return Promise.resolve(
      new Response(JSON.stringify(reply.json ?? {}), {
        status: reply.status,
        headers: { 'content-type': 'application/json' },
      }),
    );
  };

  return { fn, calls };
}

const OK_TOKEN: Reply = {
  status: 200,
  json: { access_token: 'token-sintetico', expires_in: 3600 },
};

function transportWith(
  send: (call: number) => Reply,
  options: { token?: Reply; now?: () => number } = {},
) {
  const { fn, calls } = fakeFetch((url, call) =>
    url === TOKEN_URL ? (options.token ?? OK_TOKEN) : send(call),
  );
  const api = new GmailApi(CREDENTIALS, fn, options.now);

  return { transport: new GmailTransport(SENDER, api), calls };
}

function emailOf(overrides: Partial<OutgoingEmail> = {}): OutgoingEmail {
  return {
    from: { name: 'Pessoa Exemplo', address: SENDER },
    to: 'vagas@empresa.example',
    subject: 'Candidatura para Pessoa Desenvolvedora',
    text: 'Olá, Empresa Exemplo.',
    attachment: {
      fileName: 'curriculo.pdf',
      content: Buffer.from('%PDF-1.4 sintético\n%%EOF'),
    },
    attemptId: 'tentativa-1',
    ...overrides,
  };
}

/** Decodifica o `raw` que foi enviado: cabeçalhos e partes. */
function decodeRaw(call: Call): {
  headers: string;
  text: string;
  pdf: Buffer;
  message: string;
} {
  const sentBody = call.init?.body;
  const body = JSON.parse(typeof sentBody === 'string' ? sentBody : '') as {
    raw: string;
  };
  const message = Buffer.from(body.raw, 'base64url').toString('utf8');
  const cut = message.indexOf('\r\n\r\n');
  const headers = message.slice(0, cut);
  const rest = message.slice(cut + 4);
  const boundary = /boundary="([^"]+)"/.exec(headers)?.[1] as string;
  const parts = rest
    .split(`--${boundary}`)
    .map((part) => part.replace(/^\r\n/, ''))
    .filter((part) => part.includes('Content-Transfer-Encoding'));
  const payloadOf = (part: string) =>
    part.slice(part.indexOf('\r\n\r\n') + 4).replace(/\r\n/g, '');

  return {
    headers,
    text: Buffer.from(payloadOf(parts[0]), 'base64').toString('utf8'),
    pdf: Buffer.from(payloadOf(parts[1]), 'base64'),
    message,
  };
}

describe('GmailTransport (fetch falso, sem rede)', () => {
  let realFetch: typeof fetch;

  beforeAll(() => {
    realFetch = globalThis.fetch;
    // Se algum caminho tentar a rede de verdade, o teste falha.
    globalThis.fetch = () => {
      throw new Error('rede proibida nos testes');
    };
  });

  afterAll(() => {
    globalThis.fetch = realFetch;
  });

  it('envia uma mensagem com um destinatário, sem CC nem CCO, e o PDF anexado', async () => {
    const { transport, calls } = transportWith(() => ({
      status: 200,
      json: { id: 'gmail-1' },
    }));

    const outcome = await transport.send(emailOf());

    expect(outcome).toEqual({
      outcome: 'aceito',
      providerMessageId: 'gmail-1',
    });
    const sent = calls.find((call) => call.url === SEND_URL) as Call;
    expect(sent.init?.method).toBe('POST');
    expect(sent.init?.headers).toMatchObject({
      authorization: 'Bearer token-sintetico',
    });

    const decoded = decodeRaw(sent);
    expect(decoded.headers).toContain('To: vagas@empresa.example');
    expect(decoded.headers.match(/^To:/gm)).toHaveLength(1);
    expect(decoded.headers).not.toMatch(/^(Cc|Bcc):/im);
    expect(decoded.headers).toContain(`From: "Pessoa Exemplo" <${SENDER}>`);
    expect(decoded.text).toBe('Olá, Empresa Exemplo.');
    expect(decoded.pdf.toString('utf8')).toBe('%PDF-1.4 sintético\n%%EOF');
    expect(decoded.message).toContain(
      'Content-Disposition: attachment; filename="curriculo.pdf"',
    );
  });

  it('usa a rede só pelo fetch injetado (nada passa pelo fetch global)', async () => {
    const { transport, calls } = transportWith(() => ({
      status: 200,
      json: { id: 'gmail-2' },
    }));

    await transport.send(emailOf());

    expect(calls.map((call) => call.url)).toEqual([TOKEN_URL, SEND_URL]);
  });

  it('reaproveita o token de acesso até perto de vencer', async () => {
    let now = 1_000_000;
    const { transport, calls } = transportWith(
      () => ({ status: 200, json: { id: `gmail-${now}` } }),
      { now: () => now },
    );

    await transport.send(emailOf());
    await transport.send(emailOf());
    now += 3600 * 1000; // vencido: renova
    await transport.send(emailOf());

    expect(calls.filter((call) => call.url === TOKEN_URL)).toHaveLength(2);
  });

  it('o token recusado é recusado antes do envio, e nada é enviado', async () => {
    const { transport, calls } = transportWith(
      () => ({ status: 200, json: { id: 'x' } }),
      {
        token: { status: 400, json: { error: 'invalid_grant' } },
      },
    );

    const outcome = await transport.send(emailOf());

    expect(outcome).toMatchObject({ outcome: 'recusado' });
    expect(calls.map((call) => call.url)).toEqual([TOKEN_URL]);
  });

  it('token com corpo que não é JSON também é recusado, sem envio', async () => {
    const calls: string[] = [];
    const fn: FetchLike = (url) => {
      calls.push(url);
      return Promise.resolve(
        new Response('<html>página de erro</html>', { status: 200 }),
      );
    };
    const transport = new GmailTransport(SENDER, new GmailApi(CREDENTIALS, fn));

    const outcome = await transport.send(emailOf());

    expect(outcome).toMatchObject({ outcome: 'recusado' });
    expect(calls).toEqual([TOKEN_URL]);
  });

  it('rede caída na troca do token é recusado: não houve envio', async () => {
    const { transport, calls } = transportWith(
      () => ({ status: 200, json: { id: 'x' } }),
      {
        token: { fail: 'ECONNRESET' },
      },
    );

    const outcome = await transport.send(emailOf());

    expect(outcome).toMatchObject({ outcome: 'recusado' });
    expect(calls.map((call) => call.url)).toEqual([TOKEN_URL]);
  });

  it('rejeição 4xx do Gmail é recusado, e libera a vaga', async () => {
    const { transport } = transportWith(() => ({ status: 400 }));

    const outcome = await transport.send(emailOf());

    expect(outcome).toEqual({
      outcome: 'recusado',
      reason: 'O Gmail recusou a mensagem (HTTP 400).',
    });
  });

  it('429 é rejeição, sem envio: também recusado', async () => {
    const { transport } = transportWith(() => ({ status: 429 }));

    await expect(transport.send(emailOf())).resolves.toMatchObject({
      outcome: 'recusado',
    });
  });

  it('5xx e 408 podem ter enviado: viram exceção, que o despacho trata como incerto', async () => {
    for (const status of [500, 503, 408]) {
      const { transport } = transportWith(() => ({ status }));

      await expect(transport.send(emailOf())).rejects.toThrow('ambígua');
    }
  });

  it('queda de rede ou timeout no envio viram exceção, sem o endereço no erro', async () => {
    const { transport } = transportWith(() => ({ fail: 'socket hang up' }));

    await expect(transport.send(emailOf())).rejects.toThrow('socket hang up');
  });

  it('resposta 2xx sem id é incerto, e não aceite inventado', async () => {
    const { transport } = transportWith(() => ({ status: 200, json: {} }));

    await expect(transport.send(emailOf())).rejects.toThrow(
      'envio sem identificador',
    );
  });

  it('o motivo da recusa não traz segredos nem conteúdo do email', async () => {
    const { transport } = transportWith(() => ({
      status: 403,
      json: { error: 'vazado' },
    }));

    const outcome = await transport.send(emailOf());

    const text = JSON.stringify(outcome);
    expect(text).not.toContain(CREDENTIALS.clientSecret);
    expect(text).not.toContain(CREDENTIALS.refreshToken);
    expect(text).not.toContain('vagas@empresa.example');
    expect(text).not.toContain('vazado');
  });

  it('não envia para outro remetente que não o configurado', async () => {
    const { transport, calls } = transportWith(() => ({
      status: 200,
      json: { id: 'x' },
    }));

    const outcome = await transport.send(
      emailOf({ from: { name: 'Outra', address: 'outra@remetente.example' } }),
    );

    expect(outcome).toMatchObject({ outcome: 'recusado' });
    expect(calls).toHaveLength(0);
  });

  it('cabeçalho com quebra de linha é recusado antes de qualquer rede', async () => {
    const { transport, calls } = transportWith(() => ({
      status: 200,
      json: { id: 'x' },
    }));

    const outcome = await transport.send(
      emailOf({ subject: 'Oi\r\nBcc: alguem@empresa.example' }),
    );

    expect(outcome).toMatchObject({ outcome: 'recusado' });
    expect(calls).toHaveLength(0);
  });

  it('destinatário com dois endereços é recusado antes de qualquer rede', async () => {
    const { transport, calls } = transportWith(() => ({
      status: 200,
      json: { id: 'x' },
    }));

    const outcome = await transport.send(
      emailOf({ to: 'a@empresa.example, b@empresa.example' }),
    );

    expect(outcome).toMatchObject({ outcome: 'recusado' });
    expect(calls).toHaveLength(0);
  });
});

describe('buildMime', () => {
  it('codifica nome e assunto com acento e devolve o texto original', () => {
    const subject = 'Candidatura para Desenvolvedora Sênior — São Paulo';
    const mime = buildMime(
      emailOf({
        from: { name: 'José Coração', address: SENDER },
        subject,
      }),
    );
    const subjectLine = /^Subject: (.*(?:\r\n .*)*)/m.exec(mime)?.[0] ?? '';
    const words = [
      ...subjectLine.matchAll(/=\?UTF-8\?B\?([A-Za-z0-9+/=]+)\?=/g),
    ];

    expect(words.length).toBeGreaterThan(1);
    const decoded = words
      .map((match) => Buffer.from(match[1], 'base64').toString('utf8'))
      .join('');
    expect(decoded).toBe(subject);
    expect(mime).toContain(
      `From: =?UTF-8?B?${Buffer.from('José Coração', 'utf8').toString('base64')}?= <${SENDER}>`,
    );
  });

  it('cada palavra codificada cabe no limite da RFC 2047', () => {
    const encoded = encodeHeader('ã'.repeat(100));

    for (const word of encoded.split('\r\n ')) {
      expect(word.length).toBeLessThanOrEqual(75);
    }
  });

  it('nome de arquivo com acento vai também em filename* (RFC 5987)', () => {
    const mime = buildMime(
      emailOf({
        attachment: {
          fileName: 'currículo ação.pdf',
          content: Buffer.from('x'),
        },
      }),
    );

    expect(mime).toContain(
      `filename*=UTF-8''curr%C3%ADculo%20a%C3%A7%C3%A3o.pdf`,
    );
  });

  it('corpo com acento sai em base64 UTF-8 e volta igual', () => {
    const text = 'Olá, tudo bem? Currículo em anexo — obrigado.';
    const call: Call = {
      url: SEND_URL,
      init: {
        body: JSON.stringify({
          raw: Buffer.from(buildMime(emailOf({ text })), 'utf8').toString(
            'base64url',
          ),
        }),
      },
    };

    expect(decodeRaw(call).text).toBe(text);
  });
});
