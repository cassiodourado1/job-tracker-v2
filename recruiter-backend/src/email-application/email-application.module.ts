import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env';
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
import { createEmailTransportFactory } from './transport/transport-factory';
import { StoredJobEmailAdSource } from './stored-job-ad.source';
import {
  PENDING_DEVSCOUT_KEYS,
  SentHistoryService,
} from './sent-history.service';

/**
 * Candidatura por email: configuração, prévia, confirmação e envio.
 *
 * Sem `CANDIDATURA_GMAIL_ENABLED=true`, o transporte é o SIMULADO: nenhuma rede
 * é usada, nenhuma mensagem sai, e a candidatura NÃO é registrada como
 * aplicada. Com a flag, o Gmail, com todas as credenciais e a conta igual ao
 * remetente. Ver `transport/transport-factory.ts` e o guia.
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
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) =>
        createEmailTransportFactory({
          enabled: config.get('CANDIDATURA_GMAIL_ENABLED', { infer: true }),
          account: config.get('CANDIDATURA_GMAIL_ACCOUNT', { infer: true }),
          clientId: config.get('GMAIL_CLIENT_ID', { infer: true }),
          clientSecret: config.get('GMAIL_CLIENT_SECRET', { infer: true }),
          refreshToken: config.get('GMAIL_REFRESH_TOKEN', { infer: true }),
        }),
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
