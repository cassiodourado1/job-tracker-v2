import { randomUUID } from 'node:crypto';
import { isHeaderSafe, singleEmailAddressSchema } from '@recruit/shared';
import type { OutgoingEmail } from './email-transport';

/** Lançado antes de qualquer rede: a mensagem não tem como sair bem formada. */
export class UnsafeMessageError extends Error {}

/**
 * Bytes por palavra codificada (RFC 2047). 45 em base64 dão 60 caracteres,
 * e com o invólucro `=?UTF-8?B?…?=` ficam abaixo do limite de 75.
 */
const ENCODED_WORD_BYTES = 45;
const LINE_LENGTH = 76;

/**
 * Monta a mensagem RFC 5322 que o Gmail recebe. Montagem própria, pequena e
 * testada: nenhum campo vai para um cabeçalho sem passar pelas mesmas regras
 * que o resto do app usa. CRLF e separadores Unicode são recusados, e o
 * destinatário é UM endereço.
 */
export function buildMime(email: OutgoingEmail): string {
  const from = singleEmailAddressSchema.safeParse(email.from.address);
  const to = singleEmailAddressSchema.safeParse(email.to);

  if (!from.success || !to.success) {
    throw new UnsafeMessageError('endereço inválido');
  }

  for (const value of [
    email.from.name,
    email.subject,
    email.attachment.fileName,
  ]) {
    if (!isHeaderSafe(value)) {
      throw new UnsafeMessageError('cabeçalho com caractere de controle');
    }
  }

  const boundary = `=_candidatura_${randomUUID()}`;
  const fileName = email.attachment.fileName;
  const asciiName = asciiFallback(fileName);
  const body = Buffer.from(email.text, 'utf8');
  const pdf = Buffer.from(email.attachment.content);

  const headers = [
    `From: ${displayName(email.from.name)} <${from.data}>`,
    `To: ${to.data}`,
    `Subject: ${encodeHeader(email.subject)}`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
  ];

  const parts = [
    `--${boundary}`,
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    wrap(body.toString('base64')),
    `--${boundary}`,
    `Content-Type: application/pdf; name="${asciiName}"; name*=UTF-8''${encodeRfc5987(fileName)}`,
    'Content-Transfer-Encoding: base64',
    `Content-Disposition: attachment; filename="${asciiName}"; filename*=UTF-8''${encodeRfc5987(fileName)}`,
    '',
    wrap(pdf.toString('base64')),
    `--${boundary}--`,
    '',
  ];

  return [...headers, '', ...parts].join('\r\n');
}

/** Nome de exibição: texto ASCII entre aspas, ou palavra codificada. */
function displayName(name: string): string {
  return isAscii(name)
    ? `"${name.replace(/["\\]/g, '\\$&')}"`
    : encodeHeader(name);
}

/**
 * Assunto e nome em UTF-8: ASCII passa como está; o resto vira palavras
 * codificadas, cada uma inteira dentro de um caractere, e dobradas na linha.
 */
export function encodeHeader(value: string): string {
  if (isAscii(value)) {
    return value;
  }

  const words: string[] = [];
  let chunk = '';
  let bytes = 0;

  for (const char of value) {
    const size = Buffer.byteLength(char, 'utf8');

    if (bytes + size > ENCODED_WORD_BYTES) {
      words.push(chunk);
      chunk = '';
      bytes = 0;
    }

    chunk += char;
    bytes += size;
  }

  if (chunk) {
    words.push(chunk);
  }

  return words
    .map(
      (word) => `=?UTF-8?B?${Buffer.from(word, 'utf8').toString('base64')}?=`,
    )
    .join('\r\n ');
}

/** Nome de arquivo ASCII para o parâmetro `filename=`, sem aspas. */
function asciiFallback(fileName: string): string {
  return fileName.replace(/[^\x20-\x7e]|["\\]/g, '_');
}

/** RFC 5987, para o `filename*=` com acento e espaço. */
function encodeRfc5987(value: string): string {
  return encodeURIComponent(value).replace(
    /['()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

function wrap(base64: string): string {
  const lines: string[] = [];

  for (let i = 0; i < base64.length; i += LINE_LENGTH) {
    lines.push(base64.slice(i, i + LINE_LENGTH));
  }

  return lines.join('\r\n');
}

function isAscii(value: string): boolean {
  return /^[\x20-\x7e]*$/.test(value);
}
