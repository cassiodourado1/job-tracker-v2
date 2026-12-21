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
 * De onde vem o destinatário. Porta, para o teste trocar o anúncio por um
 * sintético. A implementação de produção é `StoredJobEmailAdSource`.
 *
 * Recebe a URL canônica. `null`: não deu para ler o anúncio agora.
 */
export abstract class EmailAdSource {
  abstract find(jobUrl: string): Promise<EmailAd | null>;
}
