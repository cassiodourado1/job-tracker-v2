import { Module } from '@nestjs/common';
import { pendingDevScoutKeys } from '../job/discovery/pending-devscout-keys';
import { PrismaService } from '../prisma/prisma.service';
import { ProfileModule } from '../profile/profile.module';
import { EmailAdSource } from './email-ad.source';
import { EmailBatchController } from './email-batch.controller';
import { EmailBatchService } from './email-batch.service';
import {
  EmailDispatchService,
  EMAIL_TRANSPORT_FACTORY,
} from './email-dispatch.service';
import { EmailPreviewService } from './email-preview.service';
import { EmailSetupController } from './email-setup.controller';
import { EmailSetupService } from './email-setup.service';
import { SimulatedTransport } from './transport/simulated-transport';
import { StoredJobEmailAdSource } from './stored-job-ad.source';
import {
  PENDING_DEVSCOUT_KEYS,
  SentHistoryService,
} from './sent-history.service';

/**
 * Candidatura por email: configuração, prévia, confirmação e envio.
 *
 * O único transporte é o SIMULADO: nenhuma rede é usada e nenhuma mensagem sai
 * da máquina. Os itens "aceito" que ele gera são simulados (providerMessageId
 * começa com "simulado-"), e a tela diz isso. O Gmail entra na C5, trocando a
 * fábrica abaixo.
 */
@Module({
  // ProfileModule pelo ProfileExistsPipe, que injeta o ProfileService.
  imports: [ProfileModule],
  controllers: [EmailSetupController, EmailBatchController],
  providers: [
    EmailSetupService,
    EmailBatchService,
    EmailPreviewService,
    EmailDispatchService,
    SentHistoryService,
    {
      provide: EMAIL_TRANSPORT_FACTORY,
      useValue: (senderAddress: string) =>
        new SimulatedTransport(senderAddress),
    },
    // Sem fontes confirmadas (M1), o `find` devolve null e a vaga bloqueia.
    {
      provide: EmailAdSource,
      useFactory: (prisma: PrismaService) => new StoredJobEmailAdSource(prisma),
      inject: [PrismaService],
    },
    // Embrulhada: a função aceita um diretório, e aqui vale o padrão.
    { provide: PENDING_DEVSCOUT_KEYS, useValue: () => pendingDevScoutKeys() },
  ],
})
export class EmailApplicationModule {}
