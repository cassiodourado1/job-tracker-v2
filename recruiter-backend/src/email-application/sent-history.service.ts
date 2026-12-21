import { Inject, Injectable } from '@nestjs/common';
import type { EmailBlock } from '@recruit/shared';
import { active } from '../application/active';
import { hasBeenSent } from '../application/sent';
import { canonicalJobUrl } from '../job/discovery/canonical-url';
import { sameJobKey } from '../job/discovery/grouping';
import { PrismaService } from '../prisma/prisma.service';

/** Token do leitor de candidaturas do DevScout ainda não importadas. */
export const PENDING_DEVSCOUT_KEYS = Symbol('PENDING_DEVSCOUT_KEYS');

interface JobRef {
  jobUrl: string;
  company: string;
  title: string;
}

/**
 * O que já saiu deste perfil, por qualquer caminho: à mão, por email ou pelo
 * DevScout, importado ou não.
 */
@Injectable()
export class SentHistoryService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(PENDING_DEVSCOUT_KEYS)
    private readonly pendingDevScout: () => Promise<Set<string>>,
  ) {}

  /**
   * `previa`: o que está na prévia conta tudo, inclusive a fila, para a
   * revisão não deixar pôr a mesma vaga duas vezes. `envio`: a revalidação
   * antes de sair. Ali a fila NÃO bloqueia: um item na fila pode ser irmão
   * de outro que você já aceitou ao revisar, e nenhum dos dois saiu ainda.
   */
  async load(
    profileId: string,
    mode: HistoryMode = 'previa',
  ): Promise<SentHistory> {
    const [applications, items, pendingKeys] = await Promise.all([
      this.prisma.application.findMany({
        where: { profileId, ...active },
        select: {
          status: true,
          appliedAt: true,
          statusEvents: { select: { toStatus: true } },
          job: {
            select: { url: true, company: true, title: true, source: true },
          },
        },
      }),
      this.prisma.emailBatchItem.findMany({
        where: {
          profileId,
          reservationKey: { not: null },
          ...(mode === 'envio' && { state: { not: 'na_fila' } }),
        },
        select: { jobUrl: true, company: true, title: true, state: true },
      }),
      this.pendingDevScout(),
    ]);

    const history = new SentHistory();

    for (const key of pendingKeys) {
      history.sentKeys.add(key);
    }

    for (const application of applications) {
      // Rascunho não foi a lugar nenhum: é justamente o que se quer enviar.
      if (
        !hasBeenSent({
          status: application.status,
          appliedAt: application.appliedAt,
          reached: application.statusEvents.map((event) => event.toStatus),
        })
      ) {
        continue;
      }

      const { url, source } = application.job;
      const key = sameJobKey(application.job);

      if (url) {
        history.sentUrls.add(canonicalJobUrl(url) ?? url);
      }

      // O DevScout não guarda o link: sem como distinguir duas posições de
      // mesmo nome, vale a leitura que não manda em dobro.
      if (!url && source === 'devscout') {
        history.sentKeys.add(key);
      }

      history.similarKeys.add(key);
    }

    for (const item of items) {
      const waiting = item.state === 'na_fila' || item.state === 'enviando';
      (waiting ? history.queuedUrls : history.sentUrls).add(item.jobUrl);
      history.similarKeys.add(sameJobKey(item));
    }

    return history;
  }
}

export type HistoryMode = 'previa' | 'envio';

export class SentHistory {
  readonly sentUrls = new Set<string>();
  readonly queuedUrls = new Set<string>();
  /** Empresa e título de envio sem link: bloqueia direto. */
  readonly sentKeys = new Set<string>();
  /** Empresa e título de envio com outro link: pede a sua conferência. */
  readonly similarKeys = new Set<string>();

  blockFor(job: JobRef, acceptSimilar: boolean): EmailBlock | null {
    const key = sameJobKey(job);

    if (this.sentUrls.has(job.jobUrl) || this.sentKeys.has(key)) {
      return { reason: 'ja_enviada', detail: null };
    }

    if (this.queuedUrls.has(job.jobUrl)) {
      return { reason: 'em_outro_lote', detail: null };
    }

    return this.similarKeys.has(key) && !acceptSimilar
      ? { reason: 'possivel_duplicada', detail: null }
      : null;
  }
}
