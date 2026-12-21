import { createHash } from 'node:crypto';
import type {
  EmailAdjustments,
  EmailBlock,
  EmailEvidence,
} from '@recruit/shared';

/** Um item montado, antes de ser gravado. Bloqueado quando há `blocks`. */
export interface ItemDraft {
  jobUrl: string;
  company: string;
  title: string;
  evidence: EmailEvidence | null;
  templateId: string | null;
  adjustments: EmailAdjustments;
  senderName: string | null;
  senderAddress: string | null;
  recipient: string | null;
  subject: string | null;
  body: string | null;
  resumeFileId: string | null;
  resumeSha256: string | null;
  blocks: EmailBlock[];
}

/**
 * A impressão digital do que está sendo aprovado.
 *
 * Entra tudo que a empresa receberia, mais o que justifica o envio (trecho e
 * endereço da evidência) e os bloqueios. Fica de fora `checkedAt`: conferir o
 * mesmo anúncio de novo e achar a mesma coisa não é mudança, e incluí-lo
 * faria toda confirmação falhar.
 *
 * `adjustments` também fica: o efeito dele já está no assunto, no corpo, no PDF
 * e nos bloqueios.
 *
 * Lista, e não objeto: a ordem é fixa por construção, sem depender da ordem
 * das chaves que volta do banco.
 */
export function revisionOf(
  profileId: string,
  items: readonly ItemDraft[],
): string {
  const content = items.map((item) => [
    item.jobUrl,
    item.company,
    item.title,
    item.evidence && [
      item.evidence.address,
      item.evidence.excerpt,
      item.evidence.sourceUrl,
      item.evidence.requiredSubject,
    ],
    item.templateId,
    item.senderName,
    item.senderAddress,
    item.recipient,
    item.subject,
    item.body,
    item.resumeFileId,
    item.resumeSha256,
    item.blocks.map((block) => [block.reason, block.detail]),
  ]);

  return createHash('sha256')
    .update(JSON.stringify([profileId, content]))
    .digest('hex');
}
