import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../../config/env';
import { watchlistFrom } from './watchlist';
import {
  watchedCompanyFromUrl,
  type DiscoverResult,
  type JobDrilldown,
  type JobPreferences,
  type JobSearchResult,
  type JobSort,
  type WatchedCompany,
} from '@recruit/shared';
import { AshbySource } from './sources/ashby';
import { BrazilPortalsSource } from './sources/br-portals';
import { GreenhouseSource } from './sources/greenhouse';
import { GeekHunterSource } from './sources/geekhunter';
import { GupySource } from './sources/gupy';
import { LeverSource } from './sources/lever';
import { ProgramathorSource } from './sources/programathor';
import { PrismaService } from '../../prisma/prisma.service';
import { LinkedInAlertsSource } from './sources/linkedin-alerts';
import { CathoSource } from './sources/catho';
import { NerdinSource } from './sources/nerdin';
import { RemotarSource } from './sources/remotar';
import { CompanyPagesSource } from './sources/company-pages';
import { RebaseJobsSource } from './sources/rebase';
import { GithubIssuesSource } from './sources/github-issues';
import { JobRadarSource } from './sources/jobradar';
import { CwiSource } from './sources/cwi';
import { TessaSource } from './sources/tessa';
import { VibeCodersSource } from './sources/vibecoders';
import { SmartRecruitersSource } from './sources/smartrecruiters';
import { GetOnBoardSource } from './sources/getonbrd';
import { CrawlerSource, prismaCrawlerScan } from './sources/crawler';
import { RemoteOkSource, RemotiveSource } from './sources/remote-boards';
import { matchesDrilldown } from '../dashboard';
import { matches, matchesTerm } from './filters';
import { fold, workModelFromTitle } from './normalize';
import type { DiscoveryQuery, DiscoverySource } from './provider';
import { searchTermsFor } from './provider';
import { acceptsEmailApplication } from '../../email-application/stored-job-ad.source';
import { groupSameJob, sameJobKey } from './grouping';
import { scoreJob, sortKey } from './scoring';
import { countByState, inState } from './states';

/**
 * Junta as fontes, filtra, ordena e fatia.
 *
 * Roda dentro da requisição, e não numa fila. É o certo por enquanto: medido,
 * onze boards em paralelo levam 2,9 segundos, e o resultado fica em cache por
 * 15 minutos — então só a primeira busca da sessão espera. Fila entra quando
 * houver varredura agendada rodando sem ninguém na tela.
 */

/**
 * Quarenta, e não vinte: a tela mostra até quatro por linha, então vinte vagas
 * são cinco linhas — você chegaria ao fim da lista a cada dois gestos de
 * rolagem. Fatiar mais custa zero, porque o acervo inteiro já está em memória
 * depois da primeira busca.
 */
const BATCH_SIZE = 40;

/** Vagas mudam em dias, não em minutos. */
const CACHE_TTL_MS = 15 * 60 * 1000;

/**
 * Teto do cache em memória, por entradas e por vagas. Sem teto, cada termo
 * pesquisado fica para sempre e o acervo de cada um vive no processo. Quando
 * estoura, sai primeiro a entrada mais antiga; a próxima busca só recalcula.
 */
const CACHE_MAX_ENTRIES = 8;
const CACHE_MAX_ITEMS = 40_000;

/** Uma fonte lenta não pode segurar o lote inteiro. */
const SOURCE_DEADLINE_MS = 15_000;

interface CacheEntry {
  at: number;
  items: JobSearchResult[];
  failed: string[];
}

interface Collected extends Omit<CacheEntry, 'at'> {
  /** Tempo de rede desta chamada. Zero quando veio do cache. */
  fetchMs: number;
}

@Injectable()
export class DiscoveryService {
  private readonly logger = new Logger(DiscoveryService.name);

  private readonly sources: DiscoverySource[];

  constructor(prisma: PrismaService, config: ConfigService<Env, true>) {
    const watchlist = watchlistFrom(config);
    const rebaseToken = config.get('REBASE_JOBS_TOKEN', { infer: true });
    const jobradarKey = config.get('JOBRADAR_API_KEY', { infer: true });
    const cathoFile = config.get('CATHO_JOBS_FILE', { infer: true });
    // Opt-in: o tracker precisa funcionar em quem não tem o job-crawler nem o
    // schema `crawler` no banco. Ligada sem a view, a fonte só falharia toda
    // rodada e poluiria `failedSources`.
    const crawlerEnabled = config.get('DISCOVERY_CRAWLER_ENABLED', {
      infer: true,
    });

    this.sources = [
      new GupySource(),
      // Logo depois da Gupy: a Remotar repassa vaga dela, e a ordem do array
      // decide qual versão fica. A da Gupy declara o contrato em campo
      // próprio; a da Remotar, por tag.
      new RemotarSource(),
      // Depois da Gupy e da Remotar: a página da empresa repete vagas que a
      // busca já trouxe, e a versão da busca vem com descrição.
      new CompanyPagesSource(),
      new GreenhouseSource(watchlist.greenhouse),
      new AshbySource(watchlist.ashby),
      new LeverSource(watchlist.lever),
      new RemoteOkSource(),
      new RemotiveSource(),
      new BrazilPortalsSource(),
      new ProgramathorSource(),
      new NerdinSource(),
      new GeekHunterSource(),
      ...(rebaseToken ? [new RebaseJobsSource(rebaseToken)] : []),
      // Repositório de issues com vagas do dia: a janela é só o topo da lista.
      new GithubIssuesSource(),
      new CwiSource(),
      new TessaSource(),
      new VibeCodersSource(),
      new SmartRecruitersSource(watchlist.smartrecruiters),
      ...(jobradarKey ? [new JobRadarSource(jobradarKey)] : []),
      new GetOnBoardSource(),
      // O crawler amplia a cobertura (Sólides, Recruitee, site próprio) e
      // lê a staging no mesmo banco, pelo túnel existente. Depois das fontes
      // ricas: se a mesma vaga vier de uma já integrada, a versão dela vence
      // no dedupe por URL — o crawler só ganha onde é exclusivo.
      ...(crawlerEnabled
        ? [
            new CrawlerSource(
              prismaCrawlerScan(
                prisma,
                config.get('DISCOVERY_CRAWLER_TIMEOUT_MS', { infer: true }),
              ),
              {
                // Tamanho de lote, não teto: a leitura percorre o acervo todo.
                batchSize: config.get('DISCOVERY_CRAWLER_LIMIT', {
                  infer: true,
                }),
                windowDays: config.get('DISCOVERY_CRAWLER_WINDOW_DAYS', {
                  infer: true,
                }),
              },
            ),
          ]
        : []),
      // Antes do alerta do LinkedIn: as duas são leituras locais de email, e
      // a do arquivo, quando houver, traz título e empresa.
      new CathoSource(prisma, cathoFile ?? null),
      // Por último: a ordem do array é prioridade de deduplicação, e o alerta
      // é o registro mais pobre de qualquer vaga que ele compartilhe — não
      // traz descrição. Se a mesma vaga vier do Greenhouse, a versão rica vence.
      new LinkedInAlertsSource(prisma),
    ];
  }

  private readonly cache = new Map<string, CacheEntry>();

  async discover(params: {
    q?: string;
    expanded?: boolean;
    skills: string[];
    preferences: JobPreferences;
    excludedUrls: Set<string>;
    /**
     * Chaves (empresa + título) já resolvidas. Opcional para não quebrar
     * chamadores antigos: sem ele, só a URL exclui — como antes. A URL não
     * basta para vaga aplicada sem link (DevScout) nem para a mesma vaga em
     * dois portais com URLs diferentes.
     */
    excludedKeys?: Set<string>;
    cursor?: string;
    sort?: JobSort;
    drill?: JobDrilldown;
    /** Só anúncios que pedem candidatura por email. */
    emailOnly?: boolean;
  }): Promise<DiscoverResult> {
    const { items, failed, fetchMs } = await this.collect({
      q: params.q,
      expanded: params.expanded,
      terms: params.preferences.searchTerms,
      companies: watchedCompanies(params.preferences.companyPages),
    });

    const beforeState = inDrilldown(
      items
        .filter((job) => matches(job, params.preferences))
        .filter((job) => matchesTerm(job, params.q))
        .map((job) => ({ ...job, acceptsEmail: acceptsEmailApplication(job) }))
        // Por anúncio, antes de agrupar: num card com vários, sobra o que pede.
        .filter((job) => !params.emailOnly || job.acceptsEmail),
      params.drill ?? {},
    );
    const eligible = inState(beforeState, params.preferences.states);

    const ranked = eligible
      .map((job) => ({
        job,
        key: sortKey(
          job,
          scoreJob(job, params.skills, params.preferences),
          params.sort,
        ),
      }))
      .sort((a, b) => (a.key < b.key ? -1 : 1));

    // Agrupar depois de tirar o resolvido: descartado o anúncio da frente, o
    // seguinte assume o card. A chave do cursor é a do anúncio que encabeça.
    const unseen = groupSameJob(
      ranked.filter(
        ({ job }) =>
          !params.excludedUrls.has(job.url) &&
          !params.excludedKeys?.has(sameJobKey(job)),
      ),
    );

    // Chave ordenável, e não deslocamento: o usuário descarta vagas entre uma
    // requisição e a seguinte, o conjunto encolhe, e um deslocamento numérico
    // pularia em silêncio tantas vagas quantas foram removidas.
    const after = params.cursor
      ? unseen.filter(({ key }) => key > params.cursor!)
      : unseen;

    const page = after.slice(0, BATCH_SIZE);
    const last = page.at(-1);

    return {
      items: page.map(({ job }) => job),
      nextCursor: after.length > page.length && last ? last.key : null,
      // Cards, não URLs: nove anúncios da mesma vaga são uma vaga na tela.
      total: new Set(eligible.map(sameJobKey)).size,
      exhausted:
        page.length > 0 ? null : eligible.length > 0 ? 'nada-novo' : 'fim',
      failedSources: failed,
      fetchMs,
      byState: countByState(beforeState),
    };
  }

  /**
   * Todas as vagas que passam nas preferências, sem fatiar nem tirar as que
   * você já resolveu: é o mercado, para o painel, não a sua fila.
   */
  async eligible(
    preferences: JobPreferences,
  ): Promise<{ items: JobSearchResult[]; failed: string[] }> {
    const { items, failed } = await this.collect({
      terms: preferences.searchTerms,
      companies: watchedCompanies(preferences.companyPages),
    });

    return {
      items: inState(
        items.filter((job) => matches(job, preferences)),
        preferences.states,
      ),
      failed,
    };
  }

  /**
   * Busca em todas as fontes, com cache por termo.
   *
   * `Promise.allSettled` com prazo por fonte: um board fora do ar ou lento vira
   * um nome na lista de falhas, e a tela mostra que a cobertura foi parcial em
   * vez de fingir que o acervo é aquele.
   */
  private async collect(query: DiscoveryQuery): Promise<Collected> {
    // A flag entra na chave: sem isso, marcar "ampliar" devolveria o resultado
    // estreito que já estava em memória. Os termos efetivos também: dois
    // perfis com termos diferentes, ou o mesmo perfil depois de trocá-los,
    // não podem receber o acervo um do outro.
    // As empresas acompanhadas também: sem elas na chave, acrescentar uma
    // empresa devolveria o acervo de antes até o cache vencer.
    const key = [
      query.expanded ? '+' : '-',
      ...searchTermsFor(query).map(fold),
      '@',
      ...(query.companies ?? []).map(
        (company) => `${company.platform}:${company.slug}`,
      ),
    ].join('|');
    const cached = this.cache.get(key);

    if (cached && Date.now() - cached.at < CACHE_TTL_MS) {
      return { items: cached.items, failed: cached.failed, fetchMs: 0 };
    }

    const started = Date.now();

    const settled = await Promise.allSettled(
      this.sources.map((source) => withDeadline(source, query)),
    );

    const items: JobSearchResult[] = [];
    const failed: string[] = [];
    const byUrl = new Set<string>();

    settled.forEach((outcome, index) => {
      const source = this.sources[index];

      if (outcome.status === 'rejected') {
        failed.push(source.name);
        this.logger.warn(
          `Fonte ${source.name} falhou: ${describe(outcome.reason)}`,
        );

        return;
      }

      for (const job of outcome.value) {
        // A mesma vaga aparece em mais de uma fonte — o RemoteOK republica
        // anúncio que também está no board da empresa.
        if (byUrl.has(job.url)) {
          continue;
        }

        byUrl.add(job.url);
        // Fonte que não declara a modalidade às vezes a escreve no título;
        // sem isto, "Desenvolvedor - Presencial" passava no filtro "Remoto".
        items.push(
          job.workModel === null
            ? { ...job, workModel: workModelFromTitle(job.title) }
            : job,
        );
      }
    });

    this.logger.log(
      `Descoberta: ${items.length} vagas de ${this.sources.length - failed.length}/${this.sources.length} fontes em ${Date.now() - started}ms`,
    );

    const fetchMs = Date.now() - started;

    this.remember(key, { at: Date.now(), items, failed });

    return { items, failed, fetchMs };
  }

  /**
   * Guarda a entrada como a mais recente (Map guarda a ordem de inserção) e
   * despeja o que venceu o TTL ou passou do teto de entradas e de vagas.
   */
  private remember(key: string, entry: CacheEntry): void {
    this.cache.delete(key);
    this.cache.set(key, entry);

    const now = Date.now();

    for (const [old, cached] of this.cache) {
      if (now - cached.at >= CACHE_TTL_MS) {
        this.cache.delete(old);
      }
    }

    let items = 0;

    for (const cached of this.cache.values()) {
      items += cached.items.length;
    }

    for (const [old, cached] of this.cache) {
      if (this.cache.size <= CACHE_MAX_ENTRIES && items <= CACHE_MAX_ITEMS) {
        break;
      }

      this.cache.delete(old);
      items -= cached.items.length;
    }
  }
}

/**
 * O recorte do painel, decidido pelo anúncio PRINCIPAL de cada vaga, como o
 * painel conta: se a vaga está em dois sites e só o segundo cita React, o
 * painel não a contou em React, e a lista também não pode mostrá-la. Os
 * anúncios iguais seguem junto com o principal, para o card agrupar.
 */
function inDrilldown<T extends JobSearchResult>(
  jobs: T[],
  drill: JobDrilldown,
): T[] {
  if (!Object.values(drill).some(Boolean)) {
    return jobs;
  }

  const now = new Date();
  const principal = new Map<string, JobSearchResult>();

  for (const job of jobs) {
    if (!principal.has(sameJobKey(job))) {
      principal.set(sameJobKey(job), job);
    }
  }

  return jobs.filter((job) =>
    matchesDrilldown(principal.get(sameJobKey(job))!, drill, now),
  );
}

async function withDeadline(
  source: DiscoverySource,
  query: DiscoveryQuery,
): Promise<JobSearchResult[]> {
  const limit = source.deadlineMs ?? SOURCE_DEADLINE_MS;

  return Promise.race([
    source.fetch(query),
    new Promise<never>((_resolve, reject) =>
      setTimeout(
        () => reject(new Error(`prazo de ${limit}ms estourado`)),
        limit,
      ).unref(),
    ),
  ]);
}

function describe(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason);
}

/**
 * Os endereços colados viram empresas reconhecidas, sem repetir e em ordem
 * estável — a ordem entra na chave do cache. Endereço que não se reconhece
 * fica de fora: a tela já avisa isso na hora de colar.
 */
function watchedCompanies(pages: readonly string[]): WatchedCompany[] {
  const byKey = new Map<string, WatchedCompany>();

  for (const page of pages) {
    const company = watchedCompanyFromUrl(page);

    if (company) {
      byKey.set(`${company.platform}:${company.slug}`, company);
    }
  }

  return [...byKey.entries()]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([, company]) => company);
}
