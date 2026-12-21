import { Injectable } from '@nestjs/common';
import type { EmailBlock, EmailEvidence } from '@recruit/shared';

/** O anúncio como o servidor o leu, e o que ele diz sobre candidatura. */
export interface EmailAd {
  company: string;
  title: string;
  evidence: EmailEvidence | null;
  /** Vaga encerrada, endereço ambíguo, só pelo portal... */
  blocks: EmailBlock[];
}

/**
 * De onde vem o destinatário. Porta, e não função, porque a leitura dos
 * anúncios é a C2 e depende da auditoria de cobertura (M1).
 *
 * Recebe a URL canônica. `null`: não deu para ler o anúncio agora.
 */
export abstract class EmailAdSource {
  abstract find(jobUrl: string): Promise<EmailAd | null>;
}

/** Até a C2: nenhum anúncio é lido, então toda vaga sai bloqueada. */
@Injectable()
export class UnavailableEmailAdSource extends EmailAdSource {
  find(): Promise<EmailAd | null> {
    return Promise.resolve(null);
  }
}
