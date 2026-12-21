import { Inject, Injectable, Logger } from '@nestjs/common';
import type { OnApplicationBootstrap } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { DispatchGuard } from './dispatch-guard';
import { EmailAdSource } from './email-ad.source';
import { EmailSenderService } from './email-sender.service';
import { SentHistoryService } from './sent-history.service';
import { EmailTransportUnavailableError } from './transport/transport-factory';
import type {
  EmailTransport,
  EmailTransportFactory,
} from './transport/email-transport';

/** Token de DI da fábrica de transporte. O módulo a fornece. */
export const EMAIL_TRANSPORT_FACTORY = Symbol('EMAIL_TRANSPORT_FACTORY');

const INTERRUPTED = 'O envio foi interrompido. Confira os Enviados.';

/**
 * Liga a confirmação ao envio. Confirmar põe itens na fila; esta classe os tira
 * de lá, pelo transporte do remetente do perfil.
 *
 * Uma fila por remetente, em cache: dois disparos no mesmo processo esperam a
 * mesma rodada e não mandam em paralelo. Entre processos, a trava por item
 * (SKIP LOCKED) impede envio em dobro, mas a ordem não é garantida.
 */
@Injectable()
export class EmailDispatchService implements OnApplicationBootstrap {
  private readonly logger = new Logger(EmailDispatchService.name);
  private readonly queues = new Map<string, EmailSenderService>();
  private readonly guard: DispatchGuard;

  constructor(
    private readonly prisma: PrismaService,
    @Inject(EMAIL_TRANSPORT_FACTORY)
    private readonly transports: EmailTransportFactory,
    ads: EmailAdSource,
    history: SentHistoryService,
  ) {
    this.guard = new DispatchGuard(prisma, ads, history);
  }

  /**
   * Ao subir, nada que estava em `enviando` pode ainda estar em andamento
   * neste processo: o que restou de um processo anterior vira `incerto`. Não
   * volta para a fila, e não é reenviado.
   */
  async onApplicationBootstrap(): Promise<void> {
    await this.recoverInterrupted().catch(() => {
      this.logger.warn('Não consegui recuperar envios interrompidos');
    });
  }

  async recoverInterrupted(): Promise<number> {
    const { count } = await this.prisma.emailBatchItem.updateMany({
      where: { state: 'enviando' },
      data: { state: 'incerto', failure: INTERRUPTED },
    });

    return count;
  }

  /**
   * Dispara e não espera: quem confirmou já tem a resposta, e o andamento sai do
   * GET do lote. Erro vira aviso no log, sem a mensagem do provedor.
   */
  dispatch(profileId: string): void {
    this.drainFor(profileId).catch((error: unknown) => {
      if (error instanceof EmailTransportUnavailableError) {
        this.logger.warn(error.message);
        return;
      }

      this.logger.warn(
        `Fila de candidaturas interrompida (perfil ${profileId})`,
      );
    });
  }

  /** Esvazia a fila do remetente deste perfil. Devolve quantos itens passaram. */
  async drainFor(profileId: string): Promise<number> {
    const settings = await this.prisma.emailApplicationSettings.findUnique({
      where: { profileId },
      select: { senderAddress: true },
    });

    if (!settings) {
      return 0;
    }

    const sender = this.queueFor(settings.senderAddress);

    await sender.markStaleAsUncertain();

    return sender.drain();
  }

  private queueFor(senderAddress: string): EmailSenderService {
    const existing = this.queues.get(senderAddress);

    if (existing) {
      return existing;
    }

    const transport: EmailTransport = this.transports(senderAddress);
    const queue = new EmailSenderService(this.prisma, transport, (item) =>
      this.guard.check(item),
    );
    this.queues.set(senderAddress, queue);

    return queue;
  }
}
