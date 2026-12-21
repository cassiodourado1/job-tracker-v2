import { Inject, Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { EmailSenderService } from './email-sender.service';
import type { EmailTransport } from './transport/email-transport';

/** Como a fila ganha um transporte para cada remetente. Token de DI. */
export const EMAIL_TRANSPORT_FACTORY = Symbol('EMAIL_TRANSPORT_FACTORY');

export type EmailTransportFactory = (senderAddress: string) => EmailTransport;

/**
 * Liga a confirmação ao envio. Confirmar põe itens na fila; esta classe os tira
 * de lá, pelo transporte do remetente do perfil.
 *
 * Só o transporte simulado está registrado (ver o módulo). Quando a C5 trouxer
 * o Gmail, troca-se a fábrica, e nada daqui muda.
 */
@Injectable()
export class EmailDispatchService {
  private readonly logger = new Logger(EmailDispatchService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(EMAIL_TRANSPORT_FACTORY)
    private readonly transports: EmailTransportFactory,
  ) {}

  /**
   * Dispara e não espera: quem confirmou já tem a resposta, e o andamento sai do
   * GET do lote. Erro vira aviso no log, sem a mensagem do provedor.
   */
  dispatch(profileId: string): void {
    this.drainFor(profileId).catch(() => {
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

    const sender = new EmailSenderService(
      this.prisma,
      this.transports(settings.senderAddress),
    );

    await sender.markStaleAsUncertain();

    return sender.drain();
  }
}
