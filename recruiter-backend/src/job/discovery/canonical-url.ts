/**
 * Reduz as várias URLs da mesma vaga a uma só.
 *
 * Isto não é higiene, é correção: a URL é a única identidade que uma vaga
 * externa tem — é a chave do `Job.url @unique`, do casamento com "já salva" e,
 * a partir da fase 2, do descarte permanente. Se a mesma vaga chega com duas
 * URLs, o descarte não pega e ela volta na próxima rodada.
 *
 * As divergências são reais e foram observadas nas fontes:
 *
 *   Greenhouse  job-boards.greenhouse.io/x/jobs/1  vs  boards.greenhouse.io/...
 *               e um `?gh_src=` grudado no fim
 *   Lever       hostedUrl  vs  applyUrl (= hostedUrl + "/apply")
 *   Ashby       jobUrl     vs  applyUrl (= jobUrl + "/application")
 *   Gupy        `?jobBoardSource=gupy_portal` no fim de todas, e o caminho
 *               `/job/<token>`, em que o token é um JSON em base64 com o id
 *               da vaga E o canal de origem ("gupy_portal", "remotar"). A
 *               mesma vaga chega com tokens diferentes por canal.
 *   InHire      `/vagas/<uuid>/<nome-da-vaga>` pela Remotar e `/vagas/<uuid>`
 *               pela página da empresa: para identificar, só o uuid conta.
 *               Para ABRIR, o site precisa do nome — ver `openableJobUrl`.
 *   LinkedIn    /comm/jobs/view/123  vs  /jobs/view/123, `www.` vs `br.`,
 *               slug opcional antes do id, e oito parâmetros de rastreio
 */

/** Hosts que servem o mesmo board sob nomes diferentes. */
const HOST_ALIASES: Record<string, string> = {
  'job-boards.greenhouse.io': 'boards.greenhouse.io',
  'www.remoteok.com': 'remoteok.com',
  'remoteok.io': 'remoteok.com',
};

/** Sufixos que apontam para o formulário, não para a vaga. */
const APPLY_SUFFIXES = ['/apply', '/application'];

/**
 * Parâmetros que IDENTIFICAM a vaga em site próprio de empresa pequena:
 * `/vagas/detalhe?id=123`, `?vaga=45`. Apagar todos colapsava vagas
 * diferentes numa identidade só — descarte escondia todas e `Job.url`
 * colidia. É o caso do job-crawler, cujo alvo é justamente esse site.
 *
 * A lista é de identidade, não de rastreio: `utm_*`, `gh_src`,
 * `jobBoardSource` e companhia continuam caindo. Host de plataforma
 * conhecida fica fora (`TRACKING_ONLY_HOSTS`): lá a query é canal de
 * origem, e a identidade já está no caminho.
 */
const IDENTITY_PARAMS = new Set([
  'id',
  'vaga',
  'vaga_id',
  'vagaid',
  'job_id',
  'jobid',
  'codigo',
  'cod',
]);

/** Parâmetros preservados só num host específico, quando ele aparecer. */
const PRESERVED_PARAMS_BY_HOST: Record<string, readonly string[]> = {
  // 'vagas.empresa-exemplo.example': ['requisicao'],
};

/** Plataformas em que a query é rastreio e a identidade está no caminho. */
const TRACKING_ONLY_SUFFIXES = [
  '.gupy.io',
  '.inhire.app',
  '.greenhouse.io',
  '.lever.co',
  '.ashbyhq.com',
  '.smartrecruiters.com',
  '.workday.com',
  '.myworkdayjobs.com',
];

function preservedParams(url: URL): [string, string][] {
  const host = url.hostname.toLowerCase();

  if (TRACKING_ONLY_SUFFIXES.some((suffix) => host.endsWith(suffix))) {
    return [];
  }

  const allowed = new Set([
    ...IDENTITY_PARAMS,
    ...(PRESERVED_PARAMS_BY_HOST[host] ?? []),
  ]);
  const kept = new Map<string, string>();

  for (const [name, value] of url.searchParams) {
    const key = name.toLowerCase();

    // Primeiro valor vence e a ordem final é alfabética: a mesma vaga com
    // os parâmetros embaralhados continua sendo a mesma URL.
    if (allowed.has(key) && value && !kept.has(key)) {
      kept.set(key, value);
    }
  }

  return [...kept.entries()].sort(([a], [b]) => (a < b ? -1 : 1));
}

export function canonicalJobUrl(rawUrl: string): string | null {
  let url: URL;

  try {
    url = new URL(rawUrl.trim());
  } catch {
    return null;
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return null;
  }

  // Quase toda query é rastreamento (`gh_src`, `jobBoardSource`), mas site
  // próprio identifica a vaga por parâmetro (`?id=`). Preserva só os de
  // identidade, por host — ver `preservedParams`.
  const identity = preservedParams(url);

  url.search = '';
  url.hash = '';
  url.protocol = 'https:';
  url.hostname =
    HOST_ALIASES[url.hostname.toLowerCase()] ?? url.hostname.toLowerCase();

  // LinkedIn é uma REGRA de host, não uma entrada em `HOST_ALIASES`: um mapa
  // estático não expressa `*.linkedin.com`, e `br.linkedin.com` é exatamente o
  // que se obtém copiando link de uma sessão deslogada.
  if (
    url.hostname === 'linkedin.com' ||
    url.hostname.endsWith('.linkedin.com')
  ) {
    const job = url.pathname.match(
      /^(?:\/comm)?\/jobs\/view\/(?:[^/]*-)?(\d+)\/?$/,
    );

    // `null` para qualquer outro caminho, e isto é o que importa: como a query
    // já foi descartada acima, `/jobs/search/?currentJobId=123` viraria
    // `/jobs/search` — e DUAS vagas diferentes colapsariam numa identidade só.
    // Uma dispensa esconderia as duas, e `Job.url @unique` colidiria. Devolver
    // `null` transforma colisão silenciosa no erro que `dismiss()` já trata.
    return job ? `https://www.linkedin.com/jobs/view/${job[1]}` : null;
  }

  let path = url.pathname.replace(/\/+$/, '');

  for (const suffix of APPLY_SUFFIXES) {
    if (path.toLowerCase().endsWith(suffix)) {
      path = path.slice(0, -suffix.length);
      break;
    }
  }

  url.pathname =
    gupyJobPath(url.hostname, path) ??
    inhireJobPath(url.hostname, path) ??
    path;

  for (const [name, value] of identity) {
    url.searchParams.set(name, value);
  }

  return url.toString();
}

/**
 * `/vagas/<uuid>/<nome>` da InHire reduzido a `/vagas/<uuid>`.
 *
 * A InHire identifica a vaga pelo uuid; o nome depois dele muda quando a
 * empresa reescreve o título. Sem cortar, a mesma vaga vinda da Remotar (com
 * nome) e da página da empresa (sem nome) aparecia duas vezes. O link que se
 * abre põe o nome de volta (`openableJobUrl`): sem ele a página vem vazia.
 */
function inhireJobPath(hostname: string, path: string): string | null {
  if (!hostname.endsWith('.inhire.app')) {
    return null;
  }

  const id = path.match(
    /^\/vagas\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:\/[^/]*)?$/i,
  )?.[1];

  return id ? `/vagas/${id.toLowerCase()}` : null;
}

/**
 * `/job/<token>` da Gupy reduzido a `/jobs/<id>`.
 *
 * O token decodificado é `{"jobId":12678997,"source":"remotar"}`: o id é a
 * vaga, o `source` é quem mandou você até ela. A Remotar repassa vaga da Gupy
 * com o próprio `source`, e sem esta regra a mesma vaga aparecia duas vezes —
 * uma por canal — e descartar uma não escondia a outra.
 *
 * `/jobs/<id>` não é invenção: é o endereço clássico das páginas de carreira
 * da Gupy, e abre a mesma vaga (verificado em outubro de 2026).
 *
 * Token que não decodifica para um id numérico fica como está: vale mais uma
 * duplicata eventual que duas vagas colapsadas numa identidade só.
 */
function gupyJobPath(hostname: string, path: string): string | null {
  if (!hostname.endsWith('.gupy.io')) {
    return null;
  }

  const token = path.match(/^\/job\/([A-Za-z0-9+_-]+=*)$/)?.[1];

  if (!token) {
    return null;
  }

  try {
    const decoded: unknown = JSON.parse(
      Buffer.from(token, 'base64').toString('utf8'),
    );
    const jobId =
      decoded && typeof decoded === 'object' && 'jobId' in decoded
        ? decoded.jobId
        : null;

    return typeof jobId === 'number' && Number.isInteger(jobId) && jobId > 0
      ? `/jobs/${jobId}`
      : null;
  } catch {
    return null;
  }
}
