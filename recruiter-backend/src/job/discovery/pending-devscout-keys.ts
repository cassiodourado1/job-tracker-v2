import { readdir, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { sameJobKey } from './grouping';

// Entrada inválida é pulada, não derruba o arquivo: por isso `entries` aceita
// qualquer coisa e cada item é validado à parte.
const pendingFileSchema = z.object({ entries: z.array(z.unknown()) });

const pendingEntrySchema = z.object({
  company: z.string().trim().min(1),
  title: z.string().trim().min(1),
});

/**
 * Chaves (empresa + título) das candidaturas do DevScout que o Sol já
 * escreveu em `~/agente-vagas/devscout-aplicadas-AAAA-MM-DD.json`, mas que
 * ainda não foram importadas para o banco.
 *
 * É isto que fecha o intervalo entre o DevScout e o tracker: o usuário
 * olha as vagas no DevScout e se candidata lá, e só depois volta ao
 * tracker. Se a busca só excluísse o que já está no banco, uma candidatura
 * feita durante o dia só sumiria da busca na importação das 9h do dia
 * seguinte — e ele poderia se candidatar de novo nesse meio-tempo. Com
 * estas chaves, a vaga some da busca desde que o Sol escreve o arquivo
 * (8h, 11h, 15h e 18h), antes mesmo da importação.
 *
 * Nunca derruba quem chama: diretório ausente, arquivo inválido, arquivo
 * sem lista `entries` ou entrada sem empresa/cargo são ignorados, e as
 * demais chaves seguem. O arquivo continua pendente para a importação das
 * 9h (ou intradia), que registra a candidatura de verdade — aqui não se
 * grava nada, só se lê.
 */
export async function pendingDevScoutKeys(
  dataDir: string = join(homedir(), 'agente-vagas'),
): Promise<Set<string>> {
  const keys = new Set<string>();

  let names: string[];
  try {
    names = await readdir(dataDir);
  } catch {
    return keys;
  }

  for (const name of names
    .filter((n) => /^devscout-aplicadas-\d{4}-\d{2}-\d{2}\.json$/.test(n))
    .sort()) {
    try {
      const file = pendingFileSchema.safeParse(
        JSON.parse(await readFile(join(dataDir, name), 'utf8')),
      );

      if (!file.success) continue;

      for (const raw of file.data.entries) {
        const entry = pendingEntrySchema.safeParse(raw);

        if (entry.success) keys.add(sameJobKey(entry.data));
      }
    } catch {
      continue;
    }
  }

  return keys;
}
