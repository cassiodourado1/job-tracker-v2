// Função pura: sem Nest nem Prisma, para o spec rodar sem o contêiner.

/**
 * Fonte efetiva da vaga na lista de salvas.
 *
 * A candidatura feita pelo DevScout marca a vaga como DevScout mesmo quando
 * o Job foi criado por outro caminho: as 9 de 2026-12-07 entraram antes pelo
 * CSV, com a nota "Importada do DevScout" e `Job.source` diferente — sem
 * isto, o selo DevScout não aparece nelas. O importador novo grava
 * "Aplicado via DevScout", que cai no mesmo critério.
 *
 * Só vale para a exibição na lista de salvas; não reescreve o banco e não
 * afeta o painel (que conta pela fonte original do Job).
 */
export function effectiveDevScoutSource(
  source: string | null,
  applicationNotes: string | null | undefined,
): string | null {
  if (source === 'devscout') {
    return source;
  }

  if (applicationNotes?.toLowerCase().includes('devscout')) {
    return 'devscout';
  }

  return source;
}
