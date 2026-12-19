# Job Crawler — Arquitetura

Atualizado em 17/12/2026 (madrugada, após expansão nacional). Números são o retrato dessa data; conferir com `job-crawler status` antes de citar como atuais. Instalação na própria máquina/conta: [`INSTALACAO.md`](INSTALACAO.md).

## Objetivo

Serviço coletor que amplia a cobertura do job-tracker existente: descobre empresas (consultorias, software houses, agências, empresas diretas), monitora vagas fora dos grandes portais/LinkedIn e alimenta o tracker. Roda nas VMs gratuitas da Oracle para economizar token e processamento do agente.

**Não é um segundo tracker.** Sem score, IA, dashboard, candidatura automática ou preferências de perfil. O tracker é dono de filtro, score, dedupe contra candidaturas, agrupamento e exibição. Por isso staging (4.462 vagas) ≠ tela do tracker (~1.538 mostradas em 17/12): o tracker só exibe o que casa perfil/termo, sem duplicar e sem já aplicada/descartada.

Escopo aprovado em 16–17/12/2026 após pareceres do GPT e do Claude Code:

- Pasta `job-crawler/` dentro do repo `job-tracker-v2` (repo único, decisão de 17/12/2026): quem clona pega tracker + crawler juntos.
- Schema próprio (`crawler`) no Postgres central; crawler escreve só nele.
- Tracker puxa os dados (lê a view `crawler.v1_jobs`); sem endpoint de importação.
- Dedupe por vaga (identidade técnica), nunca por empresa.
- HTTP antes de navegador; Playwright só com caso concreto.
- Sem fonte logada, sem burlar captcha/login. 403/429/captcha suspende a fonte.
- Fontes que o tracker já lê não são recoletadas (só registro do board).
- Descoberta de empresa é função do crawler, não levantamento manual.
- **Foco nacional (regra do Cassio, 17/12): fontes brasileiras.** Internacional que já entrou (Himalayas, We Work Remotely, Jobicy, Working Nomads, WordPress Jobs) fica coletando, mas **não conta para meta** e não é prioridade de expansão. Meta de +50 foi batida só com nacional: **+55 fontes BR**.

## Arquitetura

```
consultorias / software houses / agências / empresas diretas (BR)
        │  sites próprios + ATS alternativos
        ▼
VM de coleta (Oracle Always Free, micro 1 GB)
  job-crawler (Python) — discovery + adaptadores + extrator genérico
  systemd timer 6h, 1 worker, MemoryMax=512M, run-once --max-jobs 250
        │  túnel SSH (banco nunca público)
        ▼
VM do banco (Oracle Always Free, micro 1 GB)
  PostgreSQL central: schema crawler (staging) + schema do tracker
        ▲
        │  túnel SSH, leitura só da view crawler.v1_jobs
job-tracker (Windows/WSL desenvolvimento; Mac teste)
  CrawlerSource → filtro, score, dedupe, exibição
```

Stack: Python ≥3.11, httpx, selectolax, pydantic, psycopg, pyyaml; pytest (41 testes passando em 17/12). Sem Redis/Rabbit/Kubernetes/Celery: fila é Postgres, agendamento é systemd.

## Discovery

Sementes em `config/companies.yaml` (293 entradas em 17/12). Para cada empresa, `discovery.py` detecta plataforma pela URL ou procurando página de carreiras. Limite por rodada: `CRAWLER_MAX_COMPANIES_PER_RUN` (padrão 300).

- Plataforma já lida pelo tracker (Gupy, InHire, Greenhouse, Lever, Ashby, Workday, SmartRecruiters) → só registro (`covered`), board para cadastro manual, sem coleta duplicada.
- Plataforma alternativa/site próprio → fonte monitorada (`monitored`).
- Sem carreiras detectada → `no-careers`, reavaliação futura. Bloqueio → `blocked`/suspensa.

Diretórios para próximas levas nacionais: Assespro, ABRADi, Softdex, Brasscom (sementes nome+domínio; extração em lote ainda não rodada). Backlog vivo: `docs/backlog-fontes-2026-12-17.md`.

## Adaptadores

Despacho por `kind` em `cli.py`; sem adaptador, extrator genérico (JSON-LD `JobPosting` v1/v2, feed RSS/Atom, HTML de listagem, sitemap).

| Plataforma | Módulo | Método |
|---|---|---|
| Sólides | `adapters.py` | API pública do board, paginada (take máx. 20) |
| Recruitee | `adapters.py` | API pública `/api/offers/`; 404 = board morto, 0 vagas |
| QuickIn | `adapters_br.py` | API pública paginada (12/página), account_id do SSR |
| Abler | `adapters_br.py` | API pública do board (15/página); salário interno não vaza |
| Factorial | `adapters_br.py` | Sitemap `/job_posting/` |
| Breezy | `adapters_br.py` | SSR `/p/{id}-...` |
| Workable | `adapters_extra.py` | API pública do widget; 404 = 0 vagas |
| Sitemap | `adapters_extra.py` | Filtro de URL de vaga + tetos |
| Trampos | `adapters_mais.py` | Landing SSR de desenvolvedores, 1 requisição |
| Enlizt/Plooral | `adapters_mais.py` | Boards SSR `/vagas/{slug}` |
| We Work Remotely, Himalayas, Jobicy | `adapters_novas.py` | RSS/API pública — internacional, fora da meta |
| Working Nomads, WordPress Jobs | `adapters_frente2.py` | API/RSS público — internacional, fora da meta |
| Kenoby | `adapters_frente2.py` | Parser pronto, plataforma morta (DNS não resolve); boards desativados |
| Teamtailor, site próprio | genérico | JSON-LD/feed/HTML |

Avaliadas e fora, com motivo: Pandapé (duplica InfoJobs), JobConvo (dev raro), Selecty (sem board público), Coodesh (JS/cadastro), Wellfound (anti-bot), Convenia (usa Gupy), Catho/Vagas/Empregos (generalista/login), Revelo/BairesDev/Nearsure (rede fechada), jobs.drupal.org (fechou em set/2026).

Coleta educada em todas: rate limit 2 s/domínio, robots respeitado, User-Agent identificável, anti-SSRF, descrição como texto não confiável, salário só se exibido ao candidato, vaga oculta fora, data de publicação é a da fonte (NULL se desconhecida, nunca inventada).

## Banco — schema v1

Migrations `001_init.sql` + `002_v1_ajustes.sql`, idempotentes via `job-crawler migrate`. Tabelas: `companies`, `sources`, `crawl_jobs` (fila `SKIP LOCKED`, heartbeat/backoff), `staging_jobs`, `runs`.

- Identidade: `UNIQUE (source_id, identity_key)`; `identity_key` = `id:<externo>` ou `url:<canônica>` com `?id=` preservado. `original_url`, `canonical_url`, `external_id`, `source_key`.
- Ciclo de vida: `closed_at`/`miss_count`; fecha por encerramento explícito ou 3 ausências em coletas completas. Parcial/falha/bloqueio/queda anormal não contam ausência. Reencontrar reativa preservando `first_seen_at`.
- `runs`: completude, paginação, novas/fechadas/reativadas, HTTP, erro.
- Retenção: `job-crawler retention --days 90` dry-run / `--apply`, timer semanal.
- Contrato: view **`crawler.v1_jobs`** (status, origem `crawler-<source_key>`, `search_vector`; índices tsvector/trigram). Tracker lê só ela, com SELECT + `ALTER DEFAULT PRIVILEGES`. Ninguém escreve nas tabelas do outro.

## Contrato com o tracker — `CrawlerSource`

No `job-tracker-v2` (NestJS), no mesmo repo e na mesma PR que esta pasta.

- `DiscoverySource` nome `crawler`, deadline 5 s, antes de `linkedin-alerts`, origem `crawler-<source_key>`.
- SQL parametrizado sobre `v1_jobs`: `status='active'`, janela 30 dias, `ILIKE` termo/perfil, percorrido em lotes de `DISCOVERY_CRAWLER_LIMIT` linhas por cursor de keyset `(last_seen_at DESC, source_key, identity_key)`, sem `OFFSET`; cada lote tem `statement_timeout` (`DISCOVERY_CRAWLER_TIMEOUT_MS`) e a fonte inteira tem orçamento de 30 s. Falha de qualquer lote vira `failedSources` (sem resultado parcial), não derruba outras fontes. Descrição guardada em até 4.000 caracteres; o `stack` sai do texto completo.
- `canonicalJobUrl` preserva parâmetros de identidade (`id`, `vaga_id`…) em site próprio.
- Testar local: túnel SSH para o banco em terminal próprio, subir backend (`npm run dev:worker` — matar processo antigo na 3333 se `EADDRINUSE`), front em `127.0.0.1:3000`, rodar descoberta e filtrar origem `crawler-`.
- Ressalva do tracker: mesma empresa+título agrupa num card; descartar esconde variantes.

## Retrato de 17/12/2026 (madrugada)

- **269 empresas monitoradas** (214 → 269 na leva +55 nacional).
- Fontes monitoradas: 209 antes da última leva, **+55 BR** (Sólides 16, QuickIn 9, Factorial 10, Enlizt 13, Abler 4, Breezy 2, Workable 1).
- **Staging: 4.462 vagas ativas** (+677 BR na última leva). Idempotência provada em toda leva (recoleta forçada, novas=0).
- Tracker no Mac mostrando ~1.538 após filtro (variou 1.062 → 1.214 → 1.559 → 1.538 conforme coleta/filtro).
- Drupal: 33 vagas internacionais na staging; **nenhuma brasileira aberta** no retrato. Chuva Inc, Noorden e People TI monitoradas — quando abrir vaga BR, entra. Domo/Global Hitss só registro (Gupy, tracker já lê).
- Boards de RH com muita vaga operacional (ex.: Vinte, Elbrus) coletam; tracker filtra. Desativar é decisão do Cassio.

## Operação (VM de coleta)

- `job-crawler.timer` 6h (`Persistent=true`); `job-crawler.service` oneshot `run-once --max-jobs 250`, `MemoryMax=512M`, `CPUQuota=50%`, `Nice=10`.
- `job-crawler-retention.timer` semanal. Túnel SSH VM de coleta→VM do banco como serviço. Healthcheck, fail2ban, swap 2 GB, só SSH exposto.
- Backup diário da pasta na VM (sem `.env`/`.venv`) + pull para fora da Oracle.
- Limites da micro (1 GB, fração de OCPU): 1 worker, 1 fonte por vez, sem Playwright/Chromium, HTML descartado após extração, ~650 MB RAM livre no retrato. Não estourar a máquina é requisito.

CLI: `migrate | discover --config config/companies.yaml | run-once [--force] | status | retention --days 90`. Deploy: rsync sem `.venv`/`.env`, venv na VM, units de `systemd/`.

## Regra de segredo

Segredo nunca entra no repo (público): sem senha, token, chave SSH, IP, `.env` real, connection string, dado pessoal ou URL real de candidatura. Só `.env.example` placeholder e fixtures sintéticas. Notas de infraestrutura do autor fora do repo.

Repo único: crawler em `job-crawler/`, `CrawlerSource` no backend do tracker, commits pequenos separados por assunto e diff revisado arquivo por arquivo. Quem clonar configura a própria máquina/conta (ver `INSTALACAO.md`) — nada roda na infraestrutura do autor.

## Pendências

- Próxima leva nacional: backlog em `docs/backlog-fontes-2026-12-17.md` (Workable Canal da Peça/Loggi/etc., Sólides/QuickIn/Abler regionais) + diretórios Assespro/ABRADi/Softdex em lote.
- Backup externo do Postgres central + teste de restauração; agendar pull diário da VM de coleta.
- VM ARM Always Free pendente de capacidade (sem Pay As You Go; parar se houver cobrança). Nada depende dela.
- Métrica: cobertura incremental e conversão em entrevista por fonte; piloto 14 dias por plataforma nova.
