/**
 * Importa as candidaturas que o DevScout já enviou para o job-tracker.
 *
 * O Sol lê os Enviados do Gmail todo dia (8h, 11h, 15h e 18h) e deixa um
 * arquivo JSON por dia em ~/agente-vagas/. Este script lê esses arquivos e
 * registra cada candidatura com `POST /applications/devscout`, que casa a
 * vaga por empresa + título — o e-mail enviado não traz URL, e a mesma vaga
 * aparece em portais diferentes com URLs diferentes. Depois a vaga aparece
 * em Minhas vagas, no filtro "Já me candidatei", com o selo "DevScout", e
 * some da busca: é a trava contra se candidatar duas vezes à mesma vaga.
 *
 * Uso:
 *   node scripts/devscout-import.mjs              # todos os pendentes
 *   node scripts/devscout-import.mjs 2026-12-07   # arquivo de uma data
 *
 * Formato do arquivo (é DADO EXTERNO: o servidor valida tudo com Zod, e nada
 * do arquivo é executado):
 *
 *   {
 *     "date": "2026-12-07",
 *     "messageId": "<id do e-mail-resumo, se houver>",
 *     "entries": [
 *       {
 *         "company": "empresa-exemplo",
 *         "title": "Desenvolvedor Full Stack",
 *         "location": "Brasil",
 *         "workModel": "remoto" | "hibrido" | "presencial" | null,
 *         "appliedAt": "2026-12-07T23:05:46-03:00"
 *       }
 *     ]
 *   }
 *
 * Regras:
 *   - Só fala com 127.0.0.1:3333. Não candidata, não envia formulário, não
 *     muda status de candidatura existente e não acessa o LinkedIn: ele só
 *     REGISTRA candidaturas que já foram enviadas, fora do app.
 *   - Entrada inválida ou recusada vai para o log e é pulada; as demais seguem.
 *     Um 409 ("já tem uma candidatura ativa") conta como pulada, não como
 *     erro: rodar duas vezes com o mesmo arquivo não duplica nada.
 *   - Ao fim, o arquivo vai para ~/agente-vagas/processados/.
 *   - Não grava nada no repositório: o log e os arquivos ficam em ~/agente-vagas/.
 */
import { readdir, readFile, rename, mkdir, appendFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { plain } from './agente/rodada.mjs';
import { apiCall, defaultProfileId } from './sol-import.mjs';

const API = 'http://127.0.0.1:3333';
const DATA_DIR = join(homedir(), 'agente-vagas');
const PROCESSED_DIR = join(DATA_DIR, 'processados');
const LOG_FILE = join(DATA_DIR, 'importacao-devscout.log');

const WORK_MODELS = ['remoto', 'hibrido', 'presencial'];

/**
 * Forma mínima da entrada, só para não mandar lixo ao servidor. A validação de
 * verdade é do servidor, com o schema do endpoint. Devolve o motivo da
 * recusa, ou null se a entrada parece válida.
 */
export function shapeProblem(entry, now = Date.now()) {
  const job = entry;

  if (!job || typeof job !== 'object') return 'sem vaga';
  if (typeof job.company !== 'string' || !job.company.trim()) return 'vaga sem empresa';
  if (typeof job.title !== 'string' || !job.title.trim()) return 'vaga sem cargo';
  if (
    job.location !== undefined &&
    job.location !== null &&
    typeof job.location !== 'string'
  ) {
    return 'localização inválida';
  }
  if (
    job.workModel !== undefined &&
    job.workModel !== null &&
    !WORK_MODELS.includes(job.workModel)
  ) {
    return `modalidade inválida: ${plain(job.workModel, 20)}`;
  }
  if (typeof job.appliedAt !== 'string' || Number.isNaN(Date.parse(job.appliedAt))) {
    return 'data de envio inválida';
  }
  if (Date.parse(job.appliedAt) > now) return 'data de envio no futuro';

  return null;
}

/**
 * Importa um arquivo já lido. Devolve o resumo: quantas entradas entraram e
 * quais foram recusadas, com o motivo. Não lança por causa de uma entrada.
 */
export async function importEntries({ api, profileId, date, entries, log }) {
  const summary = { imported: 0, skipped: [] };

  for (const [index, entry] of entries.entries()) {
    const label = `entrada ${index + 1}`;
    const problem = shapeProblem(entry);

    if (problem) {
      summary.skipped.push({ label, reason: problem });
      await log(`${date} ${label} pulada: ${problem}`);
      continue;
    }

    const name = `${plain(entry.company, 60)} · ${plain(entry.title, 80)}`;

    try {
      await api('/applications/devscout', {
        method: 'POST',
        body: {
          profileId,
          company: entry.company,
          title: entry.title,
          location: entry.location ?? null,
          workModel: entry.workModel ?? null,
          appliedAt: entry.appliedAt,
        },
      });
      summary.imported += 1;
      await log(`${date} importada (DevScout): ${name}`);
    } catch (error) {
      const reason = plain(error.message, 200);
      // 409 é o servidor dizendo que a candidatura já existe: é o resultado
      // esperado de rodar duas vezes, não um erro a investigar.
      const alreadyApplied = /já tem uma candidatura ativa/i.test(reason);
      summary.skipped.push({
        label,
        reason: alreadyApplied ? 'já aplicado' : reason,
      });
      await log(
        `${date} ${label} ${alreadyApplied ? 'já aplicado' : 'recusada'}: ${name}: ${reason}`,
      );
    }
  }

  return summary;
}

/**
 * Lê ~/agente-vagas/devscout-aplicadas-AAAA-MM-DD.json, importa e move o
 * arquivo para processados/. Arquivo que não é JSON ou não tem `entries` é
 * registrado e deixado onde está.
 */
export async function importFile({
  api = apiCall,
  profileId,
  file,
  processedDir = PROCESSED_DIR,
  logFile = LOG_FILE,
}) {
  const log = async (line) => {
    const stamp = new Date().toISOString();
    await mkdir(join(logFile, '..'), { recursive: true });
    await appendFile(logFile, `${stamp} ${line}\n`);
  };

  let text;
  try {
    text = await readFile(file, 'utf8');
  } catch (error) {
    const reason = error.code === 'ENOENT' ? 'arquivo não encontrado' : 'arquivo não pôde ser lido';
    await log(`${basename(file)}: ${reason}`);
    return { imported: 0, skipped: [], reason };
  }

  let data;
  try {
    data = JSON.parse(text);
  } catch {
    await log(`${basename(file)} não é um JSON válido: arquivo deixado no lugar`);
    return { imported: 0, skipped: [], reason: 'json inválido' };
  }

  if (!Array.isArray(data?.entries)) {
    await log(`${basename(file)} sem lista "entries": arquivo deixado no lugar`);
    return { imported: 0, skipped: [], reason: 'sem entries' };
  }

  const date = typeof data.date === 'string' ? data.date : basename(file);
  const summary = await importEntries({ api, profileId, date, entries: data.entries, log });

  await mkdir(processedDir, { recursive: true });
  await rename(file, join(processedDir, basename(file)));
  await log(
    `${date} concluído: ${summary.imported} importadas, ${summary.skipped.length} puladas.`,
  );

  return summary;
}

/** Arquivos pendentes, em ordem de data: só os do DevScout. */
export async function listPendingFiles(dataDir = DATA_DIR) {
  let names;
  try {
    names = await readdir(dataDir);
  } catch {
    return [];
  }

  return names
    .filter((name) => /^devscout-aplicadas-\d{4}-\d{2}-\d{2}\.json$/.test(name))
    .sort()
    .map((name) => join(dataDir, name));
}

/**
 * Importa todos os arquivos pendentes. Devolve o total: quantos arquivos,
 * quantas entradas entraram e quantas foram puladas. Arquivo com problema de
 * leitura fica no lugar e conta como pulado no total, sem derrubar os demais.
 */
export async function importPendingFiles({
  api = apiCall,
  profileId,
  dataDir = DATA_DIR,
  processedDir = PROCESSED_DIR,
  logFile = LOG_FILE,
}) {
  const total = { files: 0, imported: 0, skipped: 0 };
  const files = await listPendingFiles(dataDir);

  for (const file of files) {
    total.files += 1;
    const summary = await importFile({ api, profileId, file, processedDir, logFile });
    total.imported += summary.imported;
    total.skipped += summary.skipped.length;
  }

  return total;
}

async function main() {
  const dateArg = process.argv[2];

  // Sem data, importa tudo o que está pendente: é o modo do agente diário,
  // que roda mesmo nos dias em que o DevScout não enviou nada. Sem arquivo
  // pendente, não há o que importar — e isso não é erro.
  if (!dateArg) {
    const profileId = await defaultProfileId();
    const total = await importPendingFiles({ profileId });
    console.log(
      `Importadas: ${total.imported}. Puladas: ${total.skipped}. Arquivos: ${total.files}.`,
    );
    return;
  }

  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateArg)) {
    console.error('Use a data no formato AAAA-MM-DD.');
    process.exitCode = 1;
    return;
  }

  const file = join(DATA_DIR, `devscout-aplicadas-${dateArg}.json`);

  if (!existsSync(file)) {
    console.error([
      'Nenhum arquivo de candidaturas do DevScout encontrado em ~/agente-vagas/ — nada importado.',
      'O JSON é gerado pelo agente externo Sol a partir dos Enviados do Gmail, em ~/agente-vagas/devscout-aplicadas-AAAA-MM-DD.json.',
      'Quem não usa o DevScout não precisa desse arquivo: o app funciona sem ele, só não terá candidaturas importadas.',
    ].join('\n'));
    process.exitCode = 1;
    return;
  }

  const profileId = await defaultProfileId();
  const summary = await importFile({ profileId, file });

  console.log(`Importadas: ${summary.imported}. Puladas: ${summary.skipped.length}.`);
  for (const skip of summary.skipped) {
    console.log(`  - ${skip.label}: ${skip.reason}`);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

export { API, DATA_DIR, PROCESSED_DIR, LOG_FILE };
