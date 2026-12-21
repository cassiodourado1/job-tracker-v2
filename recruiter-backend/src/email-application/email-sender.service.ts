import { randomUUID } from 'node:crypto';
import { Logger } from '@nestjs/common';
import type { EmailItemState } from '@recruit/shared';
import type { PrismaService } from '../prisma/prisma.service';
import { statesBefore } from './item-state';
import { composeOutgoing } from './outgoing';
import type { EmailTransport, SendOutcome } from './transport/email-transport';

/**
 * Tempo até um item em `enviando` ser dado como perdido. Folgado de
 * propósito: marcar cedo demais só mostra "incerto" por um instante, porque
 * a resposta atrasada ainda corrige o estado.
 */
const STALE_AFTER_MS = 10 * 60 * 1000;

/**
 * Tira da fila e entrega ao transporte, um item por vez.
 *
 * A ordem é o que importa: o item vira `enviando` e isso é GRAVADO antes de
 * falar com o provedor. Se o processo morrer no meio, o banco diz "talvez
 * tenha saído", e nunca "ainda não saiu", que levaria a um segundo envio.
 *
 * Fora do módulo do Nest até existir um transporte de verdade (C5).
 */
export class EmailSenderService {
  private readonly logger = new Logger(EmailSenderService.name);
  private draining: Promise<number> | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly transport: EmailTransport,
  ) {}

  /** Esvazia a fila. Chamar de novo enquanto roda espera a mesma rodada. */
  drain(): Promise<number> {
    this.draining ??= this.drainQueue().finally(() => {
      this.draining = null;
    });

    return this.draining;
  }

  /**
   * O que ficou em `enviando` de um processo que morreu vira `incerto`. Não
   * volta para a fila: ninguém sabe se saiu, e quem confere é você.
   */
  async markStaleAsUncertain(now: Date = new Date()): Promise<number> {
    const { count } = await this.prisma.emailBatchItem.updateMany({
      where: {
        state: 'enviando',
        senderAddress: this.transport.senderAddress,
        sendingAt: { lt: new Date(now.getTime() - STALE_AFTER_MS) },
      },
      data: {
        state: 'incerto',
        failure: 'O envio foi interrompido. Confira os Enviados.',
      },
    });

    return count;
  }

  private async drainQueue(): Promise<number> {
    let processed = 0;

    while (await this.processNext()) {
      processed += 1;
    }

    return processed;
  }

  private async processNext(): Promise<boolean> {
    const attemptId = randomUUID();
    const itemId = await this.claim(attemptId);

    if (!itemId) {
      return false;
    }

    const item = await this.prisma.emailBatchItem.findUniqueOrThrow({
      where: { id: itemId },
      include: { resumeFile: { select: { fileName: true, content: true } } },
    });
    const composed = composeOutgoing(item);

    // Nada saiu, e isso é certo: recusado, com a vaga liberada.
    if (!composed.ok) {
      await this.settle(itemId, attemptId, 'recusado', {
        failure: composed.reason,
      });
      return true;
    }

    let outcome: SendOutcome;

    try {
      outcome = await this.transport.send(composed.email);
    } catch {
      // Sem o erro no log: a mensagem do provedor pode trazer o endereço.
      this.logger.warn(`Resultado incerto no item ${itemId}`);
      await this.settle(itemId, attemptId, 'incerto', {
        failure: 'O provedor não confirmou. Confira os Enviados.',
      });
      return true;
    }

    if (outcome.outcome === 'aceito') {
      await this.settle(itemId, attemptId, 'aceito', {
        failure: null,
        providerMessageId: outcome.providerMessageId,
      });
    } else {
      await this.settle(itemId, attemptId, 'recusado', {
        failure: outcome.reason,
      });
    }

    return true;
  }

  /**
   * Pega o próximo item deste remetente. `SKIP LOCKED` faz duas instâncias
   * pegarem itens diferentes, em vez do mesmo.
   */
  private claim(attemptId: string): Promise<string | null> {
    return this.prisma.$transaction(async (tx) => {
      const [next] = await tx.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "EmailBatchItem"
        WHERE "state" = 'na_fila'
          AND "senderAddress" = ${this.transport.senderAddress}
        ORDER BY "reservedAt", "batchId", "position"
        LIMIT 1
        FOR UPDATE SKIP LOCKED`;

      if (!next) {
        return null;
      }

      await tx.emailBatchItem.update({
        where: { id: next.id },
        data: { state: 'enviando', attemptId, sendingAt: new Date() },
      });

      return next.id;
    });
  }

  /** Só a própria tentativa grava, e só por uma transição permitida. */
  private async settle(
    itemId: string,
    attemptId: string,
    state: Extract<EmailItemState, 'aceito' | 'recusado' | 'incerto'>,
    data: { failure: string | null; providerMessageId?: string },
  ): Promise<void> {
    await this.prisma.emailBatchItem.updateMany({
      where: { id: itemId, attemptId, state: { in: statesBefore(state) } },
      data: {
        ...data,
        state,
        finishedAt: state === 'incerto' ? null : new Date(),
        // Recusa definitiva libera a vaga; aceito e incerto a seguram.
        ...(state === 'recusado' && { reservationKey: null }),
      },
    });
  }
}
