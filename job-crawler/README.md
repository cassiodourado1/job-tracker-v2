# Job Crawler Service

Serviço coletor que **descobre empresas → monitora vagas → alimenta o
job-tracker** existente. Não é um segundo tracker: sem score, IA, dashboard
ou candidatura. Documentação completa: [`docs/ARQUITETURA.md`](docs/ARQUITETURA.md).
Para rodar na sua própria máquina/conta:
[`docs/INSTALACAO.md`](docs/INSTALACAO.md).

**Foco nacional:** consultorias, software houses, agências e empresas
brasileiras fora do LinkedIn/grandes portais. Fontes internacionais já
ligadas ficam, mas não contam para meta nem são prioridade de expansão.

## Estado em 17/12/2026

- Baseline da noite de 17/12 (pós-PR #71): 293 empresas, 268 monitoradas,
  264 fontes enabled, 8 sites próprios, 5.037 vagas ativas na staging
  (conferir com `job-crawler status`).
- Leva anterior: **+55 fontes brasileiras** (meta +50), +677 vagas BR,
  idempotência provada (recoleta forçada, 0 novas).
- Leva de sites próprios (17/12): adaptador de site próprio novo e
  **43 fontes nacionais validadas com coleta real** (41 sementes novas +
  Homine e Mirante, que já eram sementes e passaram a coletar), total
  validado de **51 sites próprios** coletando. Detalhe e evidência:
  [`docs/sites-proprios-2026-12-17.md`](docs/sites-proprios-2026-12-17.md).
  Entram em produção após merge + deploy + `discover`.
- Tracker lê a view `crawler.v1_jobs` via `CrawlerSource` na descoberta
  (origem `crawler-<source_key>`), com filtro/score/dedupe dele — por isso
  a tela mostra menos que a staging.
- Roda na Oracle Always Free (VM de coleta + VM de Postgres central),
  systemd timer 6h, 1 worker, `MemoryMax=512M`.
- Vive na pasta `job-crawler/` do repo `job-tracker-v2` (repo único).

## Arquitetura

- **Discovery** (`discovery.py`): sementes em `config/companies.yaml`
  (346 entradas), detecção de página de carreiras e ATS. Plataforma já
  lida pelo tracker (Gupy, InHire, Greenhouse, Lever, Ashby, Workday,
  SmartRecruiters) = só registro (`covered`), sem coleta duplicada.
- **Adaptadores**: Sólides e Recruitee (`adapters.py`); QuickIn, Abler,
  Factorial, Breezy (`adapters_br.py`); Workable e sitemap
  (`adapters_extra.py`); Trampos e Enlizt (`adapters_mais.py`);
  We Work Remotely, Himalayas, Jobicy (`adapters_novas.py`, internacional);
  Working Nomads, WordPress Jobs, Kenoby morta/desativada
  (`adapters_frente2.py`). Site próprio (`adapters_site.py`): JSON-LD
  `JobPosting`, links de vaga com paginação, listagem de títulos em
  página única, WordPress REST e sitemap filtrado — sempre no mesmo
  domínio registrável, com extrator que rejeita CTA/seção e exige título
  de cargo (`extractors.py`).
- **Banco**: schema `crawler` no Postgres central, acesso só por túnel SSH.
  Tabelas `companies`, `sources`, `crawl_jobs` (fila `SKIP LOCKED`),
  `staging_jobs`, `runs`. Identidade `UNIQUE (source_id, identity_key)`
  (`id:<externo>` ou `url:<canônica>` com `?id=` preservado); ciclo de
  vida com `closed_at`/`miss_count` (fecha por encerramento explícito ou
  3 ausências completas; falha/parcial não fecha; reencontrar reativa).
- **Contrato**: view `crawler.v1_jobs`; tracker só lê, crawler só escreve
  no schema dele. Data de publicação é a da fonte (NULL se desconhecida).

## Coleta educada

Rate limit por domínio (2s), robots.txt respeitado, User-Agent
identificável, 403/captcha/robots = fonte suspensa por dias (429/503 =
reagendada respeitando `Retry-After`; ver `politica.py`), sem contornar, sem
login/paywall, proteção anti-SSRF, salário só se exibido ao candidato.
Corpo HTTP nunca é truncado: leitura em streaming até
`CRAWLER_MAX_RESPONSE_BYTES` (padrão 10 MB); acima disso a fonte falha
com erro explícito (`ResponseTooLargeError`), sem coleta parcial.
robots.txt pela RFC 9309: ausente (4xx) libera; 429, 5xx ou rede fora
não liberam, a fonte falha temporariamente e tenta de novo depois.
O socket só abre no IP validado na hora da conexão (sem DNS rebinding);
o drop-in `systemd/job-crawler.service.d/saida-publica.conf` repete a
regra no kernel.

Cada fonte grava numa transação só (vagas, ausências, estado da fonte,
run e job): erro de banco desfaz tudo daquela fonte e a rodada segue
para a próxima; conexão perdida encerra com código 1 e a rodada seguinte
fecha o que ficou aberto.

## Uso

Opcional: o job-tracker funciona sem o coletor. A instalação completa, com
túnel e Postgres dedicado, está em
[`docs/INSTALACAO.md`](docs/INSTALACAO.md).

```bash
cp .env.example .env   # DATABASE_URL via túnel SSH; nunca commitar
python3 -m venv .venv && .venv/bin/pip install -e ".[dev]"
.venv/bin/job-crawler migrate
.venv/bin/job-crawler discover --config config/companies.yaml   # manual
.venv/bin/job-crawler run-once        # o que o timer executa
.venv/bin/job-crawler status
.venv/bin/job-crawler retention --days 90   # dry-run; --apply executa
.venv/bin/python -m pytest            # testes de banco exigem CRAWLER_TEST_DATABASE_URL
```

**Atualizar um ambiente que já coleta:** aplique as migrations antes de
subir o código novo. A migration `004_cursor_paginacao.sql` cria
`crawler.sources.pagina_cursor`, que a coleta lê; `migrate` é idempotente.

**Discover e run-once são separados.** `discover` descobre sementes de
`config/companies.yaml` e não roda no timer; rode-o quando houver empresas
novas. `run-once` processa a fila de coleta e é o único comando do timer
(`--max-jobs`, padrão 20; o unit usa 250). Cada execução de `discover` processa
no máximo `CRAWLER_MAX_COMPANIES_PER_RUN` sementes, escolhidas pela última
checagem (nunca checadas primeiro), então o corte roda por todas.

**Paginação das centrais** (APinfo, GeekHunter, GitHub e ProgramaThor): cada
rodada lê a página 1 e continua do cursor salvo, dentro do orçamento de
páginas da rodada. Rodada parcial nunca fecha vaga por ausência. Detalhes e
regras de fechamento em [`docs/coleta-progressiva.md`](docs/coleta-progressiva.md).

**Catho:** o coletor não acessa o site (responde 403 ao User-Agent do
coletor; a Catho é generalista com login, ver
[`docs/ARQUITETURA.md`](docs/ARQUITETURA.md)). Ela entra só por dois canais
locais, lidos pelo tracker: e-mails verificados de `catho.com.br` e um arquivo
JSON apontado por `CATHO_JOBS_FILE`. Formato e regras em
[`../docs/fonte-catho.md`](../docs/fonte-catho.md).

**Leitura em lotes do tracker:** a descoberta lê `crawler.v1_jobs` por um
cursor nativo do PostgreSQL (`DECLARE ... NO SCROLL CURSOR` e `FETCH FORWARD`),
uma transação por rodada. Ela percorre só o acervo elegível na janela
`DISCOVERY_CRAWLER_WINDOW_DAYS` (padrão 30 dias, máximo 90), não o histórico
inteiro. `DISCOVERY_CRAWLER_LIMIT` é o tamanho de cada `FETCH` (padrão 500,
máximo 2000), não um teto. A leitura também respeita um orçamento de tempo
(30 s por padrão no código). Esses valores ficam no `.env` do tracker, não no
coletor.

## Deploy (VM de coleta)

```bash
rsync -a --exclude .venv --exclude .env ./ <usuario>@<host-da-vm>:~/job-tracker-v2/job-crawler/
# na VM: venv + pip install -e . ; .env local via túnel p/ VM do banco
sudo cp systemd/job-crawler*.{service,timer} /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now job-crawler.timer
```

## Segredo e repo

Segredo nunca entra no repo: sem senha, token, chave, IP, `.env` real ou
dado pessoal — só `.env.example` placeholder e fixtures sintéticas.
Quem clonar roda na própria máquina/conta, com o próprio `.env` e banco;
nada aqui aponta para a infraestrutura do autor. `.gitignore` cobre
`.env`/`.venv`/chaves/backups; revisar o diff antes de cada commit.

## Pendências

- Pós-merge da leva de sites próprios: deploy + `discover` + conferir a
  primeira coleta das 43 fontes (`docs/sites-proprios-2026-12-17.md`).
- Próxima leva nacional: `docs/backlog-fontes-2026-12-17.md` +
  diretórios Assespro/ABRADi/Softdex em lote.
- Backup externo do Postgres + teste de restauração.
- VM ARM Always Free pendente de capacidade.
