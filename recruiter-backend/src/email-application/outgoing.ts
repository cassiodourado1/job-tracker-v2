import { createHash } from 'node:crypto';
import {
  emailBodySchema,
  emailSubjectSchema,
  isHeaderSafe,
  singleEmailAddressSchema,
} from '@recruit/shared';
import type { OutgoingEmail } from './transport/email-transport';

export function sha256(content: Uint8Array): string {
  return createHash('sha256').update(content).digest('hex');
}

interface ApprovedItem {
  attemptId: string | null;
  senderName: string | null;
  senderAddress: string | null;
  recipient: string | null;
  subject: string | null;
  body: string | null;
  resumeSha256: string | null;
  resumeFile: { fileName: string; content: Uint8Array } | null;
}

/**
 * Monta a mensagem a partir do conteúdo APROVADO, conferindo tudo de novo.
 *
 * É a última barreira antes do provedor. A prévia já validou, mas entre ela e
 * aqui o item passou pelo banco: uma linha alterada por fora viraria um
 * cabeçalho forjado ou um PDF diferente do que você viu.
 */
export function composeOutgoing(
  item: ApprovedItem,
): { ok: true; email: OutgoingEmail } | { ok: false; reason: string } {
  const from = singleEmailAddressSchema.safeParse(item.senderAddress);
  const to = singleEmailAddressSchema.safeParse(item.recipient);
  const subject = emailSubjectSchema.safeParse(item.subject);
  const body = emailBodySchema.safeParse(item.body);

  if (!from.success || !item.senderName || !isHeaderSafe(item.senderName)) {
    return { ok: false, reason: 'Remetente inválido' };
  }

  if (!to.success) {
    return { ok: false, reason: 'Destinatário inválido' };
  }

  if (!subject.success || !body.success) {
    return { ok: false, reason: 'Assunto ou mensagem inválidos' };
  }

  if (!item.resumeFile || !isHeaderSafe(item.resumeFile.fileName)) {
    return { ok: false, reason: 'PDF do currículo ausente' };
  }

  if (sha256(item.resumeFile.content) !== item.resumeSha256) {
    return { ok: false, reason: 'O PDF não é o que foi aprovado' };
  }

  if (!item.attemptId) {
    return { ok: false, reason: 'Item sem tentativa registrada' };
  }

  return {
    ok: true,
    email: {
      from: { name: item.senderName, address: from.data },
      to: to.data,
      subject: subject.data,
      text: body.data,
      attachment: {
        fileName: item.resumeFile.fileName,
        content: item.resumeFile.content,
      },
      attemptId: item.attemptId,
    },
  };
}
