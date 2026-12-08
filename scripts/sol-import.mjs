/**
 * Importa a análise de aderência que o Sol fez para o job-tracker.
 *
 * O Sol roda a busca diária e a análise fora do app, sem chamar a Anthropic.
 * Ele deixa um arquivo JSON em ~/agente-vagas/. Este script lê esse arquivo,
 * salva cada vaga com origem "sol" e grava a análise dela. Depois a análise
 * aparece na Seleção do agente, com o selo "Sol".
 *
 * Uso:
 *   node scripts/sol-import.mjs              # arquivo de hoje
 *   node scripts/sol-import.mjs 2026-12-07   # arquivo de uma data
 *
 * Formato do arquivo (é DADO EXTERNO: o servidor valida tudo com Zod, e nada
 * do arquivo é executado):
 *
 *   {
 *     "date": "2026-12-07",
 *     "entries": [
 *       { "job": <JobSearchResult>, "fit": <JobFit> }
 *     ]
 *   }
 *
 *   <JobSearchResult>: company, title, url (http ou https), source, description,
 *     stack[], requirements[], benefits[], seniority, workModel, contractType,
 *     location, salaryMin, salaryMax, salaryCurrency, weeklyHours, postedAt.
 *
 *   <JobFit>:
 *     verdict     "forte" | "boa" | "parcial" | "fraca"
 *     summary     texto curto para decidir
 *     strengths   [{ requirement, evidence, verified }]
 *     gaps        [{ requirement, severity, howToAddress }]
 *       severity  "bloqueia" | "importante" | "detalhe"
 *
 *   O campo `verified` que vier no arquivo é ignorado: o servidor confere cada
 *   trecho contra o currículo e recalcula. Trecho que não existe no currículo
 *   rejeita a análise daquela vaga.
 *
 * Regras:
 *   - Só fala com 127.0.0.1:3333. Não candidata, não envia formulário, não
 *     muda status e não acessa o LinkedIn.
 *   - Entrada inválida ou recusada vai para o log e é pulada; as demais seguem.
 *   - Ao fim, o arquivo vai para ~/agente-vagas/processados/.
 *   - Não grava nada no repositório: o log e os arquivos ficam em ~/agente-vagas/.
 */
import { readFile, rename, mkdir, appendFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { plain } from './agente/rodada.mjs';
import { sameJobKey } from './agente/chave-vaga.mjs';

const API = 'http://127.0.0.1:3333';
const DATA_DIR = join(homedir(), 'agente-vagas');
const PROCESSED_DIR = join(DATA_DIR, 'processados');
const LOG_FILE = join(DATA_DIR, 'importacao-sol.log');

const VERDICTS = ['forte', 'boa', 'parcial', 'fraca'];
const SEVERITIES = ['bloqueia', 'importante', 'detalhe'];

/**
 * Chamada à API local. Erro vira exceção com a mensagem que o servidor deu,
 * para o log dizer o motivo.
 */
export async function apiCall(path, { method = 'GET', body } = {}) {
  // A API só aceita escrita com application/json, inclusive DELETE sem corpo.
  const headers = method === 'GET' ? {} : { 'Content-Type': 'application/json' };
  const response = await fetch(`${API}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  const data = text ? JSON.parse(text) : null;

  if (!response.ok) {
    const message = Array.isArray(data?.issues)
      ? `${data.message} ${data.issues.join(' | ')}`
      : (data?.message ?? `HTTP ${response.status}`);
    throw new Error(String(message));
  }

  return data;
}

/**
 * Forma mínima da entrada, só para não mandar lixo ao servidor. A validação de
 * verdade é do servidor, com o schema compartilhado. Devolve o motivo da
 * recusa, ou null se a entrada parece válida.
 */
export function shapeProblem(entry) {
  const job = entry?.job;
  const fit = entry?.fit;

  if (!job || typeof job !== 'object') return 'sem vaga';
  if (typeof job.company !== 'string' || !job.company.trim()) return 'vaga sem empresa';
  if (typeof job.title !== 'string' || !job.title.trim()) return 'vaga sem cargo';
  if (typeof job.url !== 'string' || !/^https?:\/\//.test(job.url)) return 'vaga sem link http(s)';
  if (!fit || typeof fit !== 'object') return 'sem análise';
  if (!VERDICTS.includes(fit.verdict)) return `veredito inválido: ${plain(fit.verdict, 20)}`;
  if (typeof fit.summary !== 'string') return 'análise sem resumo';
  if (!Array.isArray(fit.strengths)) return 'análise sem pontos fortes';
  if (!Array.isArray(fit.gaps)) return 'análise sem lacunas';
  const badGap = fit.gaps.find((gap) => !SEVERITIES.includes(gap?.severity));
  if (badGap) return `gravidade inválida: ${plain(badGap.severity, 20)}`;

  return null;
}

/** Lê o perfil padrão (ou o de AGENTE_PERFIL), como o agente diário faz. */
export async function defaultProfileId(api = apiCall) {
  const profiles = await api('/profiles');
  const chosen =
    profiles.find((profile) => profile.id === process.env.AGENTE_PERFIL) ??
    profiles.find((profile) => profile.isDefault) ??
    profiles[0];

  if (!chosen) {
    throw new Error('nenhum perfil cadastrado');
  }

  return chosen.id;
}

/**
 * Importa um arquivo já lido. Devolve o resumo: quantas entradas entraram e
 * quais foram recusadas, com o motivo. Não lança por causa de uma entrada.
 */
export async function importEntries({ api, profileId, date, entries, log }) {
  const summary = { imported: 0, skipped: [] };
  // Vagas que você já tinha salvas. Só desfazemos o que esta importação criou:
  // uma vaga que já estava salva nunca é removida por aqui. A comparação é
  // pela chave (empresa + título) e pela URL: a mesma vaga salva por outro
  // caminho pode ter URL diferente, e a URL sozinha deixaria desfazer uma
  // vaga que já era sua.
  const alreadySaved = new Set(
    (await api(`/jobs/saved?profileId=${encodeURIComponent(profileId)}`)).flatMap((saved) => [
      sameJobKey(saved.job),
      saved.job.url,
    ]),
  );

  for (const [index, entry] of entries.entries()) {
    const label = `entrada ${index + 1}`;
    const problem = shapeProblem(entry);

    if (problem) {
      summary.skipped.push({ label, reason: problem });
      await log(`${date} ${label} pulada: ${problem}`);
      continue;
    }

    const { job, fit } = entry;
    const name = `${plain(job.company, 60)} · ${plain(job.title, 80)}`;

    const { others: _others, ...result } = job;
    const createdHere =
      !alreadySaved.has(sameJobKey(job)) && !alreadySaved.has(job.url);
    let saved = null;

    try {
      saved = await api('/jobs/saved', {
        method: 'POST',
        body: { profileId, result, origin: 'sol' },
      });
      await api('/job-fit/sol', {
        method: 'POST',
        body: { profileId, jobId: saved.jobId, fit },
      });
      summary.imported += 1;
      await log(`${date} importada (Sol): ${name}`);
    } catch (error) {
      const reason = plain(error.message, 200);
      summary.skipped.push({ label, reason });
      await log(`${date} ${label} recusada: ${name}: ${reason}`);

      // Sem análise gravada, a vaga não pode ficar salva como "encontrada pelo
      // Sol": desfaz só o que esta importação criou.
      if (saved && createdHere) {
        try {
          await api(`/jobs/saved/${encodeURIComponent(saved.jobId)}?profileId=${encodeURIComponent(profileId)}`, {
            method: 'DELETE',
          });
          await log(`${date} ${label}: vaga salva desfeita, sem análise`);
        } catch (undoError) {
          await log(`${date} ${label}: não consegui desfazer a vaga salva: ${plain(undoError.message, 120)}`);
        }
      }
    }
  }

  return summary;
}

/**
 * Lê ~/agente-vagas/sol-analises-AAAA-MM-DD.json, importa e move o arquivo
 * para processados/. Arquivo que não é JSON ou não tem `entries` é registrado
 * e deixado onde está.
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

async function main() {
  const dateArg = process.argv[2] ?? new Date().toISOString().slice(0, 10);

  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateArg)) {
    console.error('Use a data no formato AAAA-MM-DD.');
    process.exitCode = 1;
    return;
  }

  const file = join(DATA_DIR, `sol-analises-${dateArg}.json`);

  // Sem arquivo, não há o que importar: dizer isso com erro, e não como um
  // resumo "0 importadas" que parece sucesso.
  if (!existsSync(file)) {
    console.error([
      'Nenhum arquivo de análise do Sol encontrado em ~/agente-vagas/ — nada importado.',
      'O JSON é gerado pelo agente externo Sol na busca diária, em ~/agente-vagas/sol-analises-AAAA-MM-DD.json.',
      'Quem não usa o Sol não precisa desse arquivo: o app funciona sem ele, só não terá análises do Sol.',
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

export { DATA_DIR, PROCESSED_DIR, LOG_FILE };
