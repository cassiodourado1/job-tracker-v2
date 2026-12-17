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
 *   source_key, external_id, canonical_url, company, title, description,
 *   location, work_model, contract_type, seniority, salary_min, salary_max,
 *   salary_currency, posted_at, status, last_seen_at
 *
 * Filtro, score, dedupe e exclusão do já resolvido são do tracker — esta
 * fonte só entrega `JobSearchResult`, como as demais. A origem de cada vaga
 * é `crawler-<source_key>`, para medir cobertura incremental por fonte.
 *
 * Descrição é conteúdo externo não confiável: viaja como texto, nunca como
 * instrução.
 */

export interface CrawlerJobRow {
  source_key: string;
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

/** Executa SQL parametrizado e devolve as linhas. Injetável para teste. */
export type CrawlerQueryRunner = (
  sql: string,
  params: unknown[],
) => Promise<unknown[]>;

export interface CrawlerSourceOptions {
  /** Teto de linhas por rodada. Medir antes de subir: limite corta antes do filtro do tracker. */
  limit?: number;
  /** Janela de frescor por `last_seen_at`, em dias. */
  windowDays?: number;
}

const DEFAULT_LIMIT = 500;
const DEFAULT_WINDOW_DAYS = 30;

/** Colunas da view, na ordem do contrato. Nunca `SELECT *`: drift vira erro visível, não dado torto. */
const COLUMNS = [
  'source_key',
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

export class CrawlerSource implements DiscoverySource {
  readonly name = 'crawler';

  /** Leitura local pelo túnel: 5 s é quebra, não lentidão. */
  readonly deadlineMs = 5_000;

  private readonly logger = new Logger(CrawlerSource.name);
  private readonly limit: number;
  private readonly windowDays: number;

  constructor(
    private readonly runQuery: CrawlerQueryRunner,
    options: CrawlerSourceOptions = {},
  ) {
    this.limit = positiveInt(options.limit, DEFAULT_LIMIT);
    this.windowDays = positiveInt(options.windowDays, DEFAULT_WINDOW_DAYS);
  }

  async fetch(query: DiscoveryQuery): Promise<JobSearchResult[]> {
    const { sql, params } = buildCrawlerQuery(
      searchTermsFor(query),
      this.windowDays,
      this.limit,
    );

    // Falha aqui sobe: `collect()` põe 'crawler' em `failedSources` e as
    // demais fontes seguem. Engolir o erro mostraria cobertura completa
    // quando a staging nem foi lida.
    const rows = (await this.runQuery(sql, params)) as CrawlerJobRow[];

    const { ok, dropped } = parseEach(rows, (row) =>
      toResult(row as CrawlerJobRow),
    );

    if (dropped > 0) {
      this.logger.warn(
        `crawler: ${dropped} de ${rows.length} linhas da staging descartadas (URL inválida ou formato fora do contrato)`,
      );
    }

    if (rows.length >= this.limit) {
      this.logger.warn(
        `crawler: leitura bateu no limite de ${this.limit} linhas — vagas relevantes podem ter ficado fora antes do filtro; considere subir DISCOVERY_CRAWLER_LIMIT`,
      );
    }

    return ok;
  }
}

/**
 * SQL da leitura, parametrizado de ponta a ponta: termo de busca é texto do
 * usuário e descrição é texto de terceiro — nenhum dos dois entra na string.
 *
 * O filtro por termo roda NO BANCO (`ILIKE` em título/empresa/descrição/
 * local), não em memória: a staging pode ter milhares de linhas e a rodada
 * tem prazo. `ORDER BY last_seen_at DESC` + `LIMIT` mantém a leitura
 * limitada e determinística (desempate pela URL).
 */
export function buildCrawlerQuery(
  terms: string[],
  windowDays: number,
  limit: number,
): { sql: string; params: unknown[] } {
  const params: unknown[] = [windowDays];
  const conditions = [
    `status = 'active'`,
    `last_seen_at >= now() - ($1::int * interval '1 day')`,
  ];

  const cleanTerms = terms.map((term) => term.trim()).filter(Boolean);

  if (cleanTerms.length > 0) {
    const perTerm = cleanTerms.map((term) => {
      params.push(`%${escapeLike(term)}%`);
      const placeholder = `$${params.length}`;

      return `(title ILIKE ${placeholder} OR company ILIKE ${placeholder} OR description ILIKE ${placeholder} OR location ILIKE ${placeholder})`;
    });

    conditions.push(`(${perTerm.join(' OR ')})`);
  }

  params.push(limit);

  const sql = [
    `SELECT ${COLUMNS}`,
    `FROM crawler.v1_jobs`,
    `WHERE ${conditions.join(' AND ')}`,
    `ORDER BY last_seen_at DESC, canonical_url ASC`,
    `LIMIT $${params.length}`,
  ].join('\n');

  return { sql, params };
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
 * Runner sobre o Prisma existente: mesma conexão do tracker, pelo túnel SSH
 * já configurado — nenhuma credencial nova, nenhuma rede nova.
 *
 * Transação de uma consulta só para o `SET LOCAL statement_timeout` valer
 * nesta leitura e em nenhuma outra: staging travada não segura a rodada nem
 * o pool. O timeout é inteiro validado antes de entrar na string; os dados
 * da consulta vão sempre como parâmetros.
 */
export function prismaCrawlerRunner(
  prisma: {
    $transaction: <T>(
      fn: (tx: {
        $executeRawUnsafe: (sql: string) => Promise<number>;
        $queryRawUnsafe: (
          sql: string,
          ...params: unknown[]
        ) => Promise<unknown[]>;
      }) => Promise<T>,
    ) => Promise<T>;
  },
  timeoutMs = 4_000,
): CrawlerQueryRunner {
  const timeout =
    Number.isInteger(timeoutMs) && timeoutMs > 0 ? timeoutMs : 4_000;

  return (sql, params) =>
    prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`SET LOCAL statement_timeout = ${timeout}`);

      return tx.$queryRawUnsafe(sql, ...params);
    });
}
