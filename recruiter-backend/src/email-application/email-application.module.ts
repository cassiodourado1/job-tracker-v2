import { Module } from '@nestjs/common';
import { pendingDevScoutKeys } from '../job/discovery/pending-devscout-keys';
import { ProfileModule } from '../profile/profile.module';
import { PrismaService } from '../prisma/prisma.service';
import { EmailAdSource } from './email-ad.source';
import { StoredJobEmailAdSource } from './stored-job-ad.source';
import { EmailBatchController } from './email-batch.controller';
import { EmailBatchService } from './email-batch.service';
import { EmailPreviewService } from './email-preview.service';
import { EmailSetupController } from './email-setup.controller';
import { EmailSetupService } from './email-setup.service';
import {
  PENDING_DEVSCOUT_KEYS,
  SentHistoryService,
} from './sent-history.service';

/**
 * Candidatura por email: configuração e prévia. Não há transporte nem envio
 * registrado aqui, então nada neste módulo consegue mandar uma mensagem.
 */
@Module({
  // ProfileModule pelo ProfileExistsPipe, que injeta o ProfileService.
  imports: [ProfileModule],
  controllers: [EmailSetupController, EmailBatchController],
  providers: [
    EmailSetupService,
    EmailBatchService,
    EmailPreviewService,
    SentHistoryService,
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
