import { emailAdjustmentsSchema, emailEvidenceSchema } from '@recruit/shared';
import type { EmailBlockReason, EmailEvidence } from '@recruit/shared';
import type { PrismaService } from '../prisma/prisma.service';
import { startOfDay } from './daily-balance';
import type { EmailAdSource } from './email-ad.source';
import type { SentHistoryService } from './sent-history.service';

/** O que o despacho precisa ler de um item da fila. */
export interface QueuedItem {
  profileId: string;
  jobUrl: string;
  company: string;
  title: string;
  recipient: string | null;
  evidence: unknown;
  adjustments: unknown;
}

/**
 * O que o item saberia se fosse montado de novo AGORA. Aprovação não é
 * permissão para sempre: entre a confirmação e a saída, o anúncio pode mudar,
 * sumir, ou você já ter se candidatado por outro caminho.
 *
 * Devolve o texto que vai para o item quando ele é suspenso, ou `null` quando
 * pode sair. Suspender é cancelar: nada sai, e a reserva volta.
 */
export class DispatchGuard {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ads: EmailAdSource,
    private readonly history: SentHistoryService,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async check(item: QueuedItem): Promise<string | null> {
    const limitBlock = await this.dailyLimitBlock(item.profileId);

    if (limitBlock) {
      return limitBlock;
    }

    const ad = await this.ads.find(item.jobUrl);

    if (!ad) {
      return suspended('O anúncio não está mais disponível para leitura.');
    }

    if (!ad.evidence || ad.blocks.length > 0) {
      return suspended(
        'O anúncio mudou e não pede mais candidatura por email.',
      );
    }

    const stored = emailEvidenceSchema.safeParse(item.evidence);

    if (
      !stored.success ||
      !sameEvidence(stored.data, ad.evidence) ||
      stored.data.address !== item.recipient
    ) {
      return suspended('A instrução do anúncio mudou. Revise de novo.');
    }

    const adjustments = emailAdjustmentsSchema.safeParse(item.adjustments);
    const acceptSimilar = adjustments.success
      ? adjustments.data.acceptSimilar === true
      : false;
    const history = await this.history.load(item.profileId, 'envio');
    const block = history.blockFor(
      { jobUrl: item.jobUrl, company: item.company, title: item.title },
      acceptSimilar,
    );

    return block
      ? suspended(HISTORY_TEXT[block.reason] ?? HISTORY_FALLBACK)
      : null;
  }

  /**
   * Teto do dia, contado pelo que JÁ começou a sair. A reserva da confirmação
   * conta contra o teto de então; se você baixou o teto depois, o que passar
   * do novo limite não sai.
   */
  private async dailyLimitBlock(profileId: string): Promise<string | null> {
    const [settings, started] = await Promise.all([
      this.prisma.emailApplicationSettings.findUnique({
        where: { profileId },
        select: { dailyLimit: true },
      }),
      this.prisma.emailBatchItem.count({
        where: {
          profileId,
          state: { in: ['enviando', 'aceito', 'incerto'] },
          // Aceite do simulador não segura reserva, e não gasta o teto.
          reservationKey: { not: null },
          sendingAt: { gte: startOfDay(this.now()) },
        },
      }),
    ]);

    return started >= (settings?.dailyLimit ?? 0)
      ? suspended('O teto diário foi atingido antes deste envio.')
      : null;
  }
}

/** Compara o que o anúncio dizia na confirmação com o que diz agora. */
function sameEvidence(stored: EmailEvidence, current: EmailEvidence): boolean {
  return (
    stored.address === current.address &&
    stored.excerpt === current.excerpt &&
    stored.sourceUrl === current.sourceUrl &&
    stored.requiredSubject === current.requiredSubject
  );
}

function suspended(reason: string): string {
  return `${reason} Nada foi enviado.`;
}

const HISTORY_FALLBACK = 'A vaga não pode sair agora. Revise.';

/** Só os três motivos que o histórico devolve no envio. */
const HISTORY_TEXT: Partial<Record<EmailBlockReason, string>> = {
  ja_enviada: 'Você já se candidatou a esta vaga.',
  possivel_duplicada: 'Já há candidatura para uma vaga igual desta empresa.',
  em_outro_lote: 'A vaga já está em outro envio.',
};
