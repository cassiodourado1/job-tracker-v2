import { Logger } from '@nestjs/common';
import {
  contractTypeSchema,
  jobSearchResultSchema,
  workModelSchema,
  type JobSearchResult,
} from '@recruit/shared';
import { canonicalJobUrl } from '../canonical-url';
import { seniorityFromTitle, stackFromText } from '../normalize';
import type { DiscoveryQuery, DiscoverySource } from '../provider';
import { parseEach, searchTermsFor } from '../provider';

/**
 * O job-crawler: serviço coletor separado (VMs gratuitas) que descobre
 * empresas e coleta vagas onde o tracker ainda não chega — Sólides,
 * Recruitee, site próprio de agência pequena.
 *
 * Aqui ele é só mais uma fonte da descoberta. Escreve apenas no schema
 * `crawler` do mesmo Postgres central (alcançado pelo túnel SSH existente) e
 * expõe a view `crawler.v1_jobs` como contrato: a tabela de staging pode
 * mudar sem quebrar esta leitura. O tracker PUXA; nada é empurrado para a
 * API local, não há endpoint de importação nem escrita em tabela do tracker.
 *
 * Colunas esperadas da view (contrato v1):
 *   source_key, identity_key, external_id, canonical_url, company, title,
 *   description, location, work_model, contract_type, seniority, salary_min,
 *   salary_max, salary_currency, posted_at, status, last_seen_at
 *
 * Filtro, score, dedupe e exclusão do já resolvido são do tracker — esta
 * fonte só entrega `JobSearchResult`, como as demais. A origem de cada vaga
 * é `crawler-<source_key>`, para medir cobertura incremental por fonte.
 *
 * Descrição é conteúdo externo não confiável: viaja como texto, nunca como
 * instrução.
 */

/** Linha da view, nas colunas do contrato. */
export interface CrawlerJobRow {
  source_key: string | null;
  identity_key: string | null;
  external_id: string | null;
  canonical_url: string;
  company: string;
  title: string;
  description: string | null;
  location: string | null;
  work_model: string | null;
  contract_type: string | null;
  seniority: string | null;
  salary_min: number | null;
  salary_max: number | null;
  salary_currency: string | null;
  posted_at: Date | string | null;
  status: string;
  last_seen_at: Date | string;
}

/**
 * O que a leitura precisa de um banco: executar comando e consultar linhas,
 * com parâmetros. Injetável: no tracker é o Prisma dentro de uma transação;
 * no teste de unidade, uma simulação do cursor.
 */
export interface CrawlerSql {
  execute(sql: string, params?: unknown[]): Promise<unknown>;
  query(sql: string, params?: unknown[]): Promise<unknown[]>;
}

/**
 * Abre UMA sessão de leitura e entrega a ela o `CrawlerSql`. A rodada inteira
 * roda dentro dela: no Postgres real, é uma transação `REPEATABLE READ`, então
 * o cursor e todos os seus lotes veem o mesmo snapshot do acervo.
 */
export type CrawlerScanRunner = <T>(
  work: (sql: CrawlerSql) => Promise<T>,
) => Promise<T>;

export interface CrawlerSourceOptions {
  /**
   * Tamanho do lote: linhas por `FETCH`. Não é teto. A leitura percorre todos
   * os candidatos, lote a lote, e a ordenação global continua sendo do tracker.
   */
  batchSize?: number;
  /**
   * Janela de recencia por `posted_at` (publicacao real), em dias. Vaga sem
   * data entra na busca geral mesmo assim, sem data (`postedAt: null`).
   */
  windowDays?: number;
  /**
   * Orçamento total da leitura, em ms. Cada consulta já tem `statement_timeout`;
   * este teto cobre o conjunto, para uma staging lenta falhar de forma
   * explícita em vez de segurar a rodada inteira.
   */
  budgetMs?: number;
}

const DEFAULT_BATCH_SIZE = 500;
const DEFAULT_WINDOW_DAYS = 30;
const DEFAULT_BUDGET_MS = 30_000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Nome do cursor da rodada. Uma rodada por transação, então não colide. */
const CURSOR = 'crawler_leitura';

/** Colunas da view, na ordem do contrato. Nunca `SELECT *`: drift vira erro visível, não dado torto. */
const COLUMNS = [
  'source_key',
  'identity_key',
  'external_id',
  'canonical_url',
  'company',
  'title',
  'description',
  'location',
  'work_model',
  'contract_type',
  'seniority',
  'salary_min',
  'salary_max',
  'salary_currency',
  'posted_at',
  'status',
  'last_seen_at',
].join(', ');

/**
 * A consulta da rodada. Os dados de fora entram como PARÂMETROS do próprio
 * `DECLARE` ($1 = corte de data, $2 = padrões ILIKE em JSON): o driver pg e o
 * Prisma aceitam parâmetro em `DECLARE`, então não há tabela temporária, DDL
 * nem insert por termo em cada busca.
 *
 * Ordena UMA vez por rodada, no `DECLARE`. Cada `FETCH` só devolve o próximo
 * pedaço dessa ordenação: não há varredura nem sort por lote, e não há
 * cursor de chave para manter. Ordem: publicação mais recente primeiro.
 * Empates não importam, porque o cursor é um só e não reordena.
 *
 * O corte é por `posted_at`, NUNCA por `last_seen_at`/`first_seen_at`:
 * vaga antiga ainda no ar é vista em toda coleta, então `last_seen_at`
 * recente não diz nada sobre a idade do anúncio — vaga com data antiga
 * fica fora.
 *
 * Vaga ativa SEM data de publicação (`posted_at` nulo) entra na busca
 * geral, sem data: chega com `postedAt: null`, a tela mostra "Data não
 * informada", e os recortes de publicação recente (painel, drilldown
 * `postedWithin`) e a seleção automática do agente a deixam de fora,
 * porque sem data não dá para afirmar que é nova. Nenhuma data da coleta
 * entra no lugar. Na ordem, vem depois das datadas (`NULLS LAST`).
 */
export const SELECT_LEITURA = `
SELECT ${COLUMNS}
FROM crawler.v1_jobs AS v
WHERE v.status = 'active'
  AND (v.posted_at >= $1::timestamptz OR v.posted_at IS NULL)
  AND (
    jsonb_array_length($2::jsonb) = 0
    OR EXISTS (
      SELECT 1 FROM jsonb_array_elements_text($2::jsonb) AS t(padrao)
      WHERE v.title ILIKE t.padrao
         OR v.company ILIKE t.padrao
         OR v.description ILIKE t.padrao
         OR v.location ILIKE t.padrao
    )
  )
ORDER BY v.posted_at DESC NULLS LAST, v.canonical_url ASC`;

export class CrawlerSource implements DiscoverySource {
  readonly name = 'crawler';

  /**
   * Prazo que a busca dá à fonte inteira, lotes somados. Passa do padrão de
   * 15 s porque o acervo é percorrido por completo; a leitura também confere
   * este mesmo orçamento entre um lote e o seguinte, então não continua
   * consultando depois que a rodada desistiu.
   */
  readonly deadlineMs: number;

  private readonly logger = new Logger(CrawlerSource.name);
  private readonly batchSize: number;
  private readonly windowDays: number;

  constructor(
    private readonly scan: CrawlerScanRunner,
    options: CrawlerSourceOptions = {},
  ) {
    this.batchSize = positiveInt(options.batchSize, DEFAULT_BATCH_SIZE);
    this.windowDays = positiveInt(options.windowDays, DEFAULT_WINDOW_DAYS);
    this.deadlineMs = positiveInt(options.budgetMs, DEFAULT_BUDGET_MS);
  }

  async fetch(query: DiscoveryQuery): Promise<JobSearchResult[]> {
    const terms = searchTermsFor(query);
    const cutoff = new Date(Date.now() - this.windowDays * DAY_MS);

    const items: JobSearchResult[] = [];
    let dropped = 0;

    // Falha de qualquer lote sobe e derruba a fonte: `collect()` põe 'crawler'
    // em `failedSources`. Entregar só os lotes que chegaram seria mostrar um
    // acervo parcial como se fosse completo.
    const scanned = await this.scan(async (sql) => {
      await abrirLeitura(sql, terms, cutoff);

      return percorrerLotes(() => proximoLote(sql, this.batchSize), {
        batchSize: this.batchSize,
        budgetMs: this.deadlineMs,
        consume: (page) => {
          // O lote vira vagas e sai de cena: as linhas brutas não ficam
          // acumuladas, só o que for `JobSearchResult` válido.
          const parsed = parseEach(page, (row) =>
            toResult(row as CrawlerJobRow),
          );

          dropped += parsed.dropped;
          for (const job of parsed.ok) {
            items.push(job);
          }
        },
      });
    });

    if (dropped > 0) {
      this.logger.warn(
        `crawler: ${dropped} de ${scanned.rows} linhas da staging descartadas (URL inválida ou formato fora do contrato)`,
      );
    }

    this.logger.log(
      `crawler: ${items.length} vagas lidas em ${scanned.batches} lotes de até ${this.batchSize} linhas`,
    );

    return items;
  }
}

/**
 * Declara o cursor da rodada com o corte e os padrões como parâmetros. A
 * ordenação acontece aqui, uma vez. Nada de fora vai para a string do comando.
 */
export async function abrirLeitura(
  sql: CrawlerSql,
  terms: string[],
  cutoff: Date,
): Promise<void> {
  await sql.execute(
    `DECLARE ${CURSOR} NO SCROLL CURSOR FOR ${SELECT_LEITURA}`,
    [cutoff.toISOString(), JSON.stringify(padroesDeBusca(terms))],
  );
}

/** Próximo lote do cursor. Vazio quando o acervo acabou. */
export function proximoLote(
  sql: CrawlerSql,
  size: number,
): Promise<CrawlerJobRow[]> {
  // Inteiro validado antes de entrar no comando: `FETCH` não aceita parâmetro.
  const n = positiveInt(size, DEFAULT_BATCH_SIZE);

  return sql.query(`FETCH FORWARD ${n} FROM ${CURSOR}`) as Promise<
    CrawlerJobRow[]
  >;
}

/**
 * As linhas de UM anúncio, abertas ou fechadas. A staging pode guardar o link
 * com rastreio, barra no fim ou http; a comparação exata, pela forma canônica,
 * é de quem chama.
 */
export async function crawlerRowsByUrl(
  sql: CrawlerSql,
  jobUrl: string,
): Promise<CrawlerJobRow[]> {
  const bare = `%://${escapeLike(
    jobUrl.replace(/^https?:\/\//, '').replace(/[?#].*$/, ''),
  )}`;

  return (await sql.query(
    `SELECT ${COLUMNS}
FROM crawler.v1_jobs AS v
WHERE v.canonical_url ILIKE ANY (
  ARRAY(SELECT jsonb_array_elements_text($1::jsonb))
)`,
    [JSON.stringify([bare, `${bare}/%`, `${bare}?%`, `${bare}#%`])],
  )) as CrawlerJobRow[];
}

export interface PercorrerOptions {
  batchSize: number;
  budgetMs: number;
  consume: (rows: CrawlerJobRow[]) => void;
  /** Relógio injetável para teste do orçamento. */
  now?: () => number;
}

/**
 * Consome o cursor lote a lote até o fim. O fim é o lote menor que o tamanho
 * pedido. Um lote cheio seguido de um vazio é uma consulta a mais, nunca erro.
 */
export async function percorrerLotes(
  proximo: () => Promise<CrawlerJobRow[]>,
  options: PercorrerOptions,
): Promise<{ batches: number; rows: number }> {
  const now = options.now ?? Date.now;
  const started = now();
  let rows = 0;

  for (let batches = 1; ; batches += 1) {
    if (now() - started > options.budgetMs) {
      throw new Error(
        `prazo de ${options.budgetMs}ms estourado na leitura da staging, no lote ${batches}`,
      );
    }

    const page = await proximo();

    rows += page.length;
    options.consume(page);

    if (page.length < options.batchSize) {
      return { batches, rows };
    }
  }
}

/**
 * Padrões ILIKE para os termos, já escapados. Termo digitado vai como parâmetro,
 * nunca na string da consulta; `%` e `_` digitados são texto, não curinga.
 */
export function padroesDeBusca(terms: string[]): string[] {
  return terms
    .map((term) => term.trim())
    .filter(Boolean)
    .map((term) => `%${escapeLike(term)}%`);
}

/** `%` e `_` digitados na busca são texto, não curinga. */
function escapeLike(term: string): string {
  return term.replace(/[\\%_]/g, (char) => `\\${char}`);
}

function toResult(row: CrawlerJobRow): JobSearchResult | null {
  if (!row || typeof row !== 'object') {
    return null;
  }

  const url =
    typeof row.canonical_url === 'string'
      ? canonicalJobUrl(row.canonical_url)
      : null;

  if (!url || !row.company?.trim() || !row.title?.trim()) {
    return null;
  }

  const candidate: JobSearchResult = {
    company: row.company.trim(),
    title: row.title.trim(),
    url,
    source: `crawler-${sourceKey(row.source_key)}`,
    // Inteira: descrição é usada por detalhes e pelo stack; nada é cortado.
    description: row.description?.trim() ? row.description : null,
    // Vocabulário fechado, como nas outras fontes: a tag não é escolhida por
    // quem publica. Título + descrição, nunca o nome da empresa.
    stack: stackFromText(row.title, row.description),
    requirements: [],
    benefits: [],
    seniority: row.seniority?.trim() || seniorityFromTitle(row.title),
    workModel: enumOrNull(workModelSchema, row.work_model),
    contractType: enumOrNull(contractTypeSchema, row.contract_type),
    location: row.location?.trim() ? row.location.trim() : null,
    salaryMin: intOrNull(row.salary_min),
    salaryMax: intOrNull(row.salary_max),
    salaryCurrency: row.salary_currency?.trim()
      ? row.salary_currency.trim().toUpperCase()
      : null,
    weeklyHours: null,
    postedAt: isoOrNull(row.posted_at),
  };

  // Um item malformado custa uma vaga, não a tela inteira.
  const parsed = jobSearchResultSchema.safeParse(candidate);

  return parsed.success ? parsed.data : null;
}

/** `source_key` vira parte da origem exibida e da métrica: formato fechado. */
function sourceKey(raw: unknown): string {
  const key = typeof raw === 'string' ? raw.trim().toLowerCase() : '';

  return /^[a-z0-9][a-z0-9-]{0,40}$/.test(key) ? key : 'desconhecida';
}

function enumOrNull<T extends string>(
  schema: { safeParse: (value: unknown) => { success: boolean; data?: T } },
  value: string | null,
): T | null {
  if (!value) {
    return null;
  }

  const parsed = schema.safeParse(value.trim().toLowerCase());

  return parsed.success ? (parsed.data as T) : null;
}

function intOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.trunc(value)
    : null;
}

/** Data como veio da fonte; desconhecida continua `null`, nunca inventada. */
function isoOrNull(value: Date | string | null): string | null {
  if (!value) {
    return null;
  }

  const date = value instanceof Date ? value : new Date(value);

  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function positiveInt(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0
    ? value
    : fallback;
}

/**
 * Sessão de leitura sobre o Prisma existente: mesma conexão do tracker, pelo
 * túnel SSH já configurado; nenhuma credencial nova, nenhuma rede nova.
 *
 * UMA transação `REPEATABLE READ` por rodada: o cursor e os lotes dela veem o
 * mesmo snapshot, mesmo que a staging seja atualizada no meio da leitura.
 * `SET LOCAL statement_timeout` vale para cada comando da transação e para
 * nenhum outro. Staging travada não segura o pool além do
 * `transactionTimeoutMs`, que aborta a rodada com erro explícito.
 */
export function prismaCrawlerScan(
  prisma: {
    $transaction: <T>(
      fn: (tx: {
        $executeRawUnsafe: (
          sql: string,
          ...params: unknown[]
        ) => Promise<number>;
        $queryRawUnsafe: (
          sql: string,
          ...params: unknown[]
        ) => Promise<unknown[]>;
      }) => Promise<T>,
      options?: { isolationLevel?: 'RepeatableRead'; timeout?: number },
    ) => Promise<T>;
  },
  statementTimeoutMs = 4_000,
  transactionTimeoutMs = DEFAULT_BUDGET_MS + 5_000,
): CrawlerScanRunner {
  const timeout =
    Number.isInteger(statementTimeoutMs) && statementTimeoutMs > 0
      ? statementTimeoutMs
      : 4_000;

  return (work) =>
    prisma.$transaction(
      async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL statement_timeout = ${timeout}`);

        return work({
          execute: (sql, params = []) => tx.$executeRawUnsafe(sql, ...params),
          query: (sql, params = []) => tx.$queryRawUnsafe(sql, ...params),
        });
      },
      { isolationLevel: 'RepeatableRead', timeout: transactionTimeoutMs },
    );
}
