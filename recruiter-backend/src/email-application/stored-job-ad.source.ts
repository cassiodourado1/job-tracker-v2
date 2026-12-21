import type { PrismaService } from '../prisma/prisma.service';
import { readApplicationInstruction } from './ad-instruction';
import { EmailAdSource } from './email-ad.source';
import type { EmailAd } from './email-ad.source';

/**
 * Fontes cuja página foi auditada (M1) e cujo texto basta para pedir candidatura
 * por email. Os valores são o `Job.source` gravado pelo crawler
 * (`crawler-<source_key>`), não o nome curto da fonte.
 *
 * M1 (21/12/2026, 2171 anúncios únicos recentes): 5 com instrução explícita
 * verificada. `crawler-github-vagas`: 4 explícitas e 1 ambígua, que o extrator
 * bloqueia. `crawler-solides`: 1 explícita. As demais fontes ficam de fora.
 * Para incluir uma fonte, repetir a auditoria nela.
 */
export const CONFIRMED_EMAIL_SOURCES: readonly string[] = [
  'crawler-github-vagas',
  'crawler-solides',
];

/**
 * Lê o anúncio da vaga salva: a descrição que o servidor já guardou, na data em
 * que foi extraída. Não busca a página de novo. Revalidar na fonte antes do envio
 * é da C5.
 *
 * Vaga que não está salva, de fonte não confirmada ou sem data de leitura não
 * tem evidência: devolve `null`, e a prévia bloqueia.
 */
export class StoredJobEmailAdSource extends EmailAdSource {
  constructor(
    private readonly prisma: PrismaService,
    private readonly confirmedSources: readonly string[] = CONFIRMED_EMAIL_SOURCES,
  ) {
    super();
  }

  async find(jobUrl: string): Promise<EmailAd | null> {
    const job = await this.prisma.job.findUnique({
      where: { url: jobUrl },
      select: {
        company: true,
        title: true,
        source: true,
        description: true,
        extractedAt: true,
      },
    });

    // Sem descrição guardada não há texto para ler: sem dados, sem instrução.
    if (
      !job ||
      !job.source ||
      !job.extractedAt ||
      !job.description?.trim() ||
      !this.confirmedSources.includes(job.source)
    ) {
      return null;
    }

    return adFromDescription({
      company: job.company,
      title: job.title,
      description: job.description,
      jobUrl,
      readAt: job.extractedAt,
    });
  }
}

/** O anúncio a partir do texto guardado. Igual para toda fonte. */
export function adFromDescription(input: {
  company: string;
  title: string;
  description: string;
  jobUrl: string;
  readAt: Date;
}): EmailAd {
  const reading = readApplicationInstruction(input.description);
  const { address, excerpt, requiredSubject } = reading;

  return {
    company: input.company,
    title: input.title,
    evidence:
      address && excerpt
        ? {
            address,
            excerpt,
            sourceUrl: input.jobUrl,
            requiredSubject,
            checkedAt: input.readAt.toISOString(),
          }
        : null,
    blocks: reading.blocks,
  };
}

/**
 * O selo da descoberta: o anúncio pede candidatura por email e nada nele
 * impede. Mesma leitura da prévia, para o selo não prometer o que a revisão
 * bloquearia. Seu histórico e sua configuração só entram na revisão.
 */
export function acceptsEmailApplication(
  job: { source: string; description: string | null },
  confirmedSources: readonly string[] = CONFIRMED_EMAIL_SOURCES,
): boolean {
  // Sem arroba não há endereço: poupa a leitura da maioria dos anúncios.
  if (
    !confirmedSources.includes(job.source) ||
    !job.description?.includes('@')
  ) {
    return false;
  }

  const { address, blocks } = readApplicationInstruction(job.description);

  return address !== null && blocks.length === 0;
}
