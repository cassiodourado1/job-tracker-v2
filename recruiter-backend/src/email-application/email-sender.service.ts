import { randomUUID } from 'node:crypto';
import { Logger } from '@nestjs/common';
import type { EmailItemState } from '@recruit/shared';
import type { Prisma } from '../generated/prisma/client';
import type { PrismaService } from '../prisma/prisma.service';
import type { QueuedItem } from './dispatch-guard';
import { statesBefore } from './item-state';
import { composeOutgoing } from './outgoing';
import { registerSentApplication } from './sent-registration';
import type { EmailTransport, SendOutcome } from './transport/email-transport';

/**
 * Tempo até um item em `enviando` ser dado como perdido. Folgado de
 * propósito: marcar cedo demais só mostra "incerto" por um instante, porque
 * a resposta atrasada ainda corrige o estado.
 */
const STALE_AFTER_MS = 10 * 60 * 1000;

/**
 * Revalidação feita ANTES de o item sair. Devolve o motivo da suspensão, ou
 * `null` para seguir. Ver `DispatchGuard`.
 */
export type QueueCheck = (item: QueuedItem) => Promise<string | null>;

/** O item como o envio o lê: com o PDF aprovado, conferido na hora de enviar. */
const claimInclude = {
  resumeFile: {
    select: {
      id: true,
      fileName: true,
      version: true,
      sha256: true,
      content: true,
    },
  },
} satisfies Prisma.EmailBatchItemInclude;

type ClaimedRow = Prisma.EmailBatchItemGetPayload<{
  include: typeof claimInclude;
}>;

type Claimed =
  | { kind: 'vazia' }
  | { kind: 'suspenso' }
  | { kind: 'pronto'; item: ClaimedRow & { attemptId: string } };

/**
 * A revalidação lê o anúncio no crawler, que tem prazo próprio de alguns
 * segundos: com os 5 s padrão do Prisma, uma leitura lenta derrubaria a fila.
 */
const CLAIM_OPTIONS = { timeout: 20_000 };

/**
 * Tira da fila e entrega ao transporte, um item por vez.
 *
 * A ordem é o que importa, e vale para cada item:
 * 1. Revalidação e troca de `na_fila` para `enviando`, na MESMA transação com
 *    a linha travada. Suspensão vira `cancelado` aqui, antes de qualquer rede.
 * 2. `enviando` é GRAVADO antes de falar com o provedor. Se o processo morrer
 *    no meio, o banco diz "talvez tenha saído", e nunca "ainda não saiu".
 * 3. Aceite, recusa ou incerto são gravados só pela própria tentativa.
 */
export class EmailSenderService {
  private readonly logger = new Logger(EmailSenderService.name);
  private draining: Promise<number> | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly transport: EmailTransport,
    private readonly check: QueueCheck,
  ) {}

  /**
   * Esvazia a fila. Chamar de novo enquanto roda espera a mesma rodada, e
   * assim dois disparos no mesmo processo nunca mandam em paralelo.
   */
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

  /** `false` quando a fila acabou. Item suspenso conta como passagem. */
  private async processNext(): Promise<boolean> {
    const attemptId = randomUUID();
    const claimed = await this.claim(attemptId);

    if (claimed.kind === 'vazia') {
      return false;
    }

    if (claimed.kind === 'suspenso') {
      return true;
    }

    const { item } = claimed;
    const itemId = item.id;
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
      await this.accept(item, attemptId, outcome.providerMessageId);
    } else {
      await this.settle(itemId, attemptId, 'recusado', {
        failure: outcome.reason,
      });
    }

    return true;
  }

  /**
   * Pega o próximo item deste remetente e decide, com ele travado, se ele sai.
   * `SKIP LOCKED` faz duas instâncias pegarem itens diferentes, em vez do mesmo.
   */
  private claim(attemptId: string): Promise<Claimed> {
    return this.prisma.$transaction(async (tx): Promise<Claimed> => {
      // Uma decisão de saída por remetente, também entre processos. A revalidação
      // lê o teto de hoje: sem esta trava, duas instâncias leem o mesmo saldo
      // antes de a outra gravar `enviando` e ultrapassam o teto. Liberada ao
      // fim da transação.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`candidatura-envio:${this.transport.senderAddress}`}))`;

      const [next] = await tx.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "EmailBatchItem"
        WHERE "state" = 'na_fila'
          AND "senderAddress" = ${this.transport.senderAddress}
        ORDER BY "reservedAt", "batchId", "position"
        LIMIT 1
        FOR UPDATE SKIP LOCKED`;

      if (!next) {
        return { kind: 'vazia' };
      }

      const row = await tx.emailBatchItem.findUniqueOrThrow({
        where: { id: next.id },
        include: claimInclude,
      });

      const reason = await this.check(row);

      if (reason) {
        await tx.emailBatchItem.update({
          where: { id: row.id },
          data: {
            state: 'cancelado',
            reservationKey: null,
            failure: reason,
            finishedAt: new Date(),
          },
        });

        return { kind: 'suspenso' };
      }

      await tx.emailBatchItem.update({
        where: { id: row.id },
        data: { state: 'enviando', attemptId, sendingAt: new Date() },
      });

      return { kind: 'pronto', item: { ...row, attemptId } };
    }, CLAIM_OPTIONS);
  }

  /**
   * Aceite do provedor: grava `aceito` e, no transporte que registra, a
   * candidatura. Tudo numa transação, e só se esta tentativa ainda é a dona
   * do item. Repetir não registra de novo.
   */
  private async accept(
    item: ClaimedRow,
    attemptId: string,
    providerMessageId: string,
  ): Promise<void> {
    const now = new Date();

    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.emailBatchItem.updateMany({
        where: {
          id: item.id,
          attemptId,
          state: { in: statesBefore('aceito') },
        },
        data: {
          state: 'aceito',
          failure: null,
          providerMessageId,
          finishedAt: now,
          // Sem registro de candidatura (simulador), nada saiu de verdade: a
          // reserva volta, e a vaga segue disponível para um envio real.
          ...(!this.transport.registersApplication && { reservationKey: null }),
        },
      });

      if (count === 0 || !this.transport.registersApplication) {
        return;
      }

      // `recipient`, `resumeFile` e o resto vêm do item aprovado, nunca de
      // configuração atual.
      await registerSentApplication(
        tx,
        {
          profileId: item.profileId,
          jobUrl: item.jobUrl,
          company: item.company,
          title: item.title,
          recipient: item.recipient ?? '',
          resume: {
            fileName: item.resumeFile?.fileName ?? '',
            version: item.resumeFile?.version ?? 0,
            sha256: item.resumeSha256 ?? '',
          },
          providerMessageId,
        },
        now,
      );
    });
  }

  /** Só a própria tentativa grava, e só por uma transição permitida. */
  private async settle(
    itemId: string,
    attemptId: string,
    state: Extract<EmailItemState, 'recusado' | 'incerto'>,
    data: { failure: string },
  ): Promise<void> {
    await this.prisma.emailBatchItem.updateMany({
      where: { id: itemId, attemptId, state: { in: statesBefore(state) } },
      data: {
        ...data,
        state,
        finishedAt: state === 'incerto' ? null : new Date(),
        // Recusa definitiva libera a vaga; incerto a segura.
        ...(state === 'recusado' && { reservationKey: null }),
      },
    });
  }
}
