import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  emailBlockSchema,
  emailEvidenceSchema,
  RESERVED_EMAIL_ITEM_STATES,
} from '@recruit/shared';
import type {
  ConfirmEmailBatchInput,
  DailyBalance,
  EmailBatch,
  EmailBatchItem,
} from '@recruit/shared';
import { z } from 'zod';
import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { balanceOf, startOfDay } from './daily-balance';
import { revisionOf } from './item-draft';
import type { ItemDraft } from './item-draft';
import { statesBefore } from './item-state';

type Tx = Prisma.TransactionClient;

const batchInclude = {
  items: {
    orderBy: { position: 'asc' },
    // Sem `content`: os bytes do PDF não têm o que fazer numa listagem.
    include: {
      resumeFile: {
        select: { id: true, fileName: true, version: true, sha256: true },
      },
    },
  },
} satisfies Prisma.EmailBatchInclude;

type BatchRow = Prisma.EmailBatchGetPayload<{ include: typeof batchInclude }>;

const RESERVED = [...RESERVED_EMAIL_ITEM_STATES];

/**
 * O lote, da prévia à fila. Quem envia é o `EmailSenderService`; aqui se
 * decide o que PODE ser enviado.
 */
@Injectable()
export class EmailBatchService {
  constructor(private readonly prisma: PrismaService) {}

  /** Grava a prévia. Não reserva nada e não envia nada. */
  async createPreview(
    profileId: string,
    drafts: readonly ItemDraft[],
  ): Promise<EmailBatch> {
    return this.prisma.$transaction(async (tx) => {
      await lockProfile(tx, profileId);

      // Só a prévia mais nova pode ser confirmada: com duas abertas, daria
      // para aprovar numa aba o que você já corrigiu na outra.
      const stale = { profileId, status: 'previa' } as const;
      await tx.emailBatchItem.updateMany({
        where: { batch: stale, state: { in: statesBefore('cancelado') } },
        data: { state: 'cancelado' },
      });
      await tx.emailBatch.updateMany({
        where: stale,
        data: { status: 'substituido' },
      });

      const row = await tx.emailBatch.create({
        data: {
          profileId,
          revision: revisionOf(profileId, drafts),
          items: {
            create: drafts.map((draft, position) => ({
              ...draft,
              evidence: draft.evidence ?? Prisma.DbNull,
              profileId,
              position,
              state: draft.blocks.length > 0 ? 'bloqueado' : 'pronto',
            })),
          },
        },
        include: batchInclude,
      });

      return toBatchDto(row, await dailyBalance(tx, profileId));
    });
  }

  /**
   * Põe na fila os itens aprovados: tudo ou nada.
   *
   * Reserva a vaga e o teto na mesma transação que muda o estado, com o
   * perfil travado. É o que faz duas confirmações simultâneas virarem fila em
   * vez de dois envios.
   */
  async confirm(
    batchId: string,
    input: ConfirmEmailBatchInput,
  ): Promise<EmailBatch> {
    const { profileId, revision, itemIds, idempotencyKey } = input;

    try {
      return await this.prisma.$transaction(async (tx) => {
        await lockProfile(tx, profileId);
        const batch = await findBatch(tx, profileId, batchId);

        // Clique duplo, ou resposta que se perdeu no caminho: o mesmo pedido
        // recebe o mesmo lote, sem reservar de novo.
        if (batch.idempotencyKey === idempotencyKey) {
          return toBatchDto(batch, await dailyBalance(tx, profileId));
        }

        if (batch.status !== 'previa') {
          throw conflict('Este lote não está mais aguardando confirmação');
        }

        if (batch.revision !== revision) {
          throw conflict('O conteúdo mudou desde a revisão. Revise de novo.');
        }

        const approved = batch.items.filter((item) =>
          itemIds.includes(item.id),
        );

        if (
          approved.length !== itemIds.length ||
          approved.some((item) => item.state !== 'pronto')
        ) {
          throw conflict('Há vaga bloqueada ou fora deste lote na confirmação');
        }

        const balance = await dailyBalance(tx, profileId);

        if (approved.length > balance.remaining) {
          throw conflict(
            `O saldo de hoje é ${balance.remaining} e o lote tem ${approved.length}. Reduza a seleção.`,
          );
        }

        const now = new Date();

        for (const item of approved) {
          await tx.emailBatchItem.update({
            where: { id: item.id },
            data: {
              state: 'na_fila',
              reservationKey: reservationKeyOf(profileId, item.jobUrl),
              reservedAt: now,
            },
          });
        }

        // Pronto e não aprovado sai do lote. Bloqueado fica como está: o
        // motivo do bloqueio ainda interessa a quem abrir o lote depois.
        await tx.emailBatchItem.updateMany({
          where: { batchId, state: 'pronto' },
          data: { state: 'cancelado' },
        });
        await tx.emailBatch.update({
          where: { id: batchId },
          data: { status: 'confirmado', idempotencyKey, confirmedAt: now },
        });

        return toBatchDto(
          await findBatch(tx, profileId, batchId),
          await dailyBalance(tx, profileId),
        );
      });
    } catch (error) {
      // As duas chaves únicas em jogo são a reserva da vaga e a da
      // confirmação. Qualquer uma significa "isto já foi pedido".
      if (isUniqueViolation(error)) {
        throw conflict(
          'Uma das vagas já foi enviada ou está em outro lote. Revise de novo.',
        );
      }

      throw error;
    }
  }

  /** Tira da fila o que ainda não começou a sair. */
  async cancel(batchId: string, profileId: string): Promise<EmailBatch> {
    return this.prisma.$transaction(async (tx) => {
      await lockProfile(tx, profileId);
      const batch = await findBatch(tx, profileId, batchId);

      // O estado vai no `where`: item que o envio pegou neste meio-tempo não
      // casa mais, e segue o caminho dele.
      await tx.emailBatchItem.updateMany({
        where: {
          batchId,
          state:
            batch.status === 'confirmado'
              ? 'na_fila'
              : { in: statesBefore('cancelado') },
        },
        data: { state: 'cancelado', reservationKey: null },
      });

      // Lote confirmado continua confirmado: parte dele pode já ter saído.
      if (batch.status === 'previa') {
        await tx.emailBatch.update({
          where: { id: batchId },
          data: { status: 'cancelado' },
        });
      }

      return toBatchDto(
        await findBatch(tx, profileId, batchId),
        await dailyBalance(tx, profileId),
      );
    });
  }

  async findById(batchId: string, profileId: string): Promise<EmailBatch> {
    return toBatchDto(
      await findBatch(this.prisma, profileId, batchId),
      await dailyBalance(this.prisma, profileId),
    );
  }

  /**
   * Os lotes mais recentes do perfil, com o andamento de cada item. É o que
   * sobra para consultar depois: o diálogo de envio só mostra o lote aberto.
   */
  async listRecent(profileId: string): Promise<EmailBatch[]> {
    const [rows, balance] = await Promise.all([
      this.prisma.emailBatch.findMany({
        where: { profileId },
        include: batchInclude,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: RECENT_BATCHES,
      }),
      dailyBalance(this.prisma, profileId),
    ]);

    return rows.map((row) => toBatchDto(row, balance));
  }
}

/** Quantos lotes a tela de histórico mostra. */
export const RECENT_BATCHES = 20;

/**
 * Trava as decisões de envio de um perfil até o fim da transação.
 *
 * `NO KEY UPDATE` e não `UPDATE`: o segundo também barraria qualquer insert
 * que aponte para o perfil, e registrar uma candidatura à mão esperaria a
 * confirmação do lote terminar.
 */
export async function lockProfile(tx: Tx, profileId: string): Promise<void> {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT "id" FROM "Profile" WHERE "id" = ${profileId} FOR NO KEY UPDATE`;

  if (rows.length === 0) {
    throw new NotFoundException({
      error: 'Not Found',
      message: 'Perfil não encontrado',
    });
  }
}

function reservationKeyOf(profileId: string, jobUrl: string): string {
  return `${profileId} ${jobUrl}`;
}

/**
 * Sem configuração o teto é zero: nada sai sem você ter dito quanto pode.
 *
 * Conta quem segura a reserva. O aceite do simulador a devolve, então ensaio
 * não gasta o limite do dia; enquanto está na fila, ainda ocupa lugar nele.
 */
export async function dailyBalance(
  tx: Tx,
  profileId: string,
): Promise<DailyBalance> {
  const settings = await tx.emailApplicationSettings.findUnique({
    where: { profileId },
    select: { dailyLimit: true },
  });
  const used = await tx.emailBatchItem.count({
    where: {
      profileId,
      state: { in: RESERVED },
      reservationKey: { not: null },
      reservedAt: { gte: startOfDay(new Date()) },
    },
  });

  return balanceOf(settings?.dailyLimit ?? 0, used);
}

/** O perfil vai no filtro: lote de outro perfil é lote que não existe. */
async function findBatch(
  tx: Tx,
  profileId: string,
  batchId: string,
): Promise<BatchRow> {
  const row = await tx.emailBatch.findFirst({
    where: { id: batchId, profileId },
    include: batchInclude,
  });

  if (!row) {
    throw new NotFoundException({
      error: 'Not Found',
      message: 'Lote não encontrado',
    });
  }

  return row;
}

function conflict(message: string): ConflictException {
  return new ConflictException({ error: 'Conflict', message });
}

function isUniqueViolation(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === 'P2002'
  );
}

function toBatchDto(row: BatchRow, balance: DailyBalance): EmailBatch {
  const waiting = row.items.some(
    (item) => item.state === 'na_fila' || item.state === 'enviando',
  );

  return {
    id: row.id,
    profileId: row.profileId,
    status: row.status,
    revision: row.revision,
    items: row.items.map(toItemDto),
    balance,
    finished: row.status !== 'previa' && !waiting,
    createdAt: row.createdAt.toISOString(),
    confirmedAt: row.confirmedAt?.toISOString() ?? null,
  };
}

function toItemDto(item: BatchRow['items'][number]): EmailBatchItem {
  return {
    id: item.id,
    state: item.state,
    blocks: z.array(emailBlockSchema).parse(item.blocks),
    jobUrl: item.jobUrl,
    company: item.company,
    title: item.title,
    evidence: emailEvidenceSchema.nullable().parse(item.evidence),
    templateId: item.templateId,
    senderName: item.senderName,
    senderAddress: item.senderAddress,
    recipient: item.recipient,
    subject: item.subject,
    body: item.body,
    resume: item.resumeFile,
    providerMessageId: item.providerMessageId,
    failure: item.failure,
    finishedAt: item.finishedAt?.toISOString() ?? null,
  };
}
