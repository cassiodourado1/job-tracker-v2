import type { Prisma } from '../generated/prisma/client';
import { active } from '../application/active';
import { lockProfile } from './email-batch.service';

type Tx = Prisma.TransactionClient;

export interface SentRegistration {
  profileId: string;
  jobUrl: string;
  company: string;
  title: string;
  recipient: string;
  resume: { fileName: string; version: number; sha256: string };
  providerMessageId: string;
}

/**
 * Registra a candidatura depois do aceite do provedor. Chamada NA MESMA
 * transação que grava o item como `aceito`: se a transição não acontecer
 * (outra tentativa já gravou), esta função nem roda.
 *
 * - Sem vaga na base, cria a vaga com o que o lote guardou. Sem fonte: não
 *   há como saber qual, e inventar uma pioraria a leitura depois.
 * - Rascunho existente vira `aplicado`, e não se cria um segundo.
 * - Candidatura já registrada por outro caminho fica como está. A mensagem
 *   saiu mesmo assim, e o item guarda o id do provedor para você conferir.
 *
 * `StatusEvent` leva o PDF efetivo (versão e início do hash), para dizer
 * depois o que a empresa recebeu.
 */
export async function registerSentApplication(
  tx: Tx,
  input: SentRegistration,
  now: Date,
): Promise<void> {
  // Mesma trava das confirmações: não corre contra outro lote do perfil.
  await lockProfile(tx, input.profileId);

  const job = await tx.job.upsert({
    where: { url: input.jobUrl },
    create: { url: input.jobUrl, company: input.company, title: input.title },
    update: {},
  });

  const existing = await tx.application.findFirst({
    where: { profileId: input.profileId, jobId: job.id, ...active },
    select: { id: true, status: true },
  });

  if (existing && existing.status !== 'rascunho') {
    return;
  }

  const note =
    `Enviada por email para ${input.recipient} com o PDF ` +
    `${input.resume.fileName} (versão ${input.resume.version}, ` +
    `sha256 ${input.resume.sha256.slice(0, 12)}). ` +
    `Mensagem no provedor: ${input.providerMessageId}.`;

  const applicationId = existing
    ? (
        await tx.application.update({
          where: { id: existing.id },
          data: { status: 'aplicado', appliedAt: now },
        })
      ).id
    : (
        await tx.application.create({
          data: {
            profileId: input.profileId,
            jobId: job.id,
            status: 'aplicado',
            appliedAt: now,
          },
        })
      ).id;

  await tx.statusEvent.create({
    data: {
      applicationId,
      fromStatus: existing ? 'rascunho' : null,
      toStatus: 'aplicado',
      source: 'manual',
      note,
      occurredAt: now,
    },
  });
}
