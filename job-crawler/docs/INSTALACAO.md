# Job Crawler — Instalação na sua máquina

Guia para quem baixar o repositório `job-tracker-v2` e quiser rodar o
coletor (pasta `job-crawler/`) na
própria conta/máquina (Oracle Cloud Always Free ou qualquer Linux).
Cada pessoa usa as próprias credenciais: nada aqui contém segredo,
chave ou endereço de terceiros — só placeholders.

Visão geral do projeto: [`../README.md`](../README.md) ·
[`ARQUITETURA.md`](ARQUITETURA.md).

## O que você vai subir

- Um serviço Python que descobre empresas, coleta vagas de fontes
  públicas e grava numa **staging** PostgreSQL (schema `crawler`).
- Opcionalmente, o **job-tracker** lê a view `crawler.v1_jobs` como
  mais uma fonte da descoberta (`CrawlerSource`). Sem tracker, o
  crawler funciona igual — as vagas ficam consultáveis por SQL.

Topologias suportadas:

1. **Uma máquina só** (mais simples): PostgreSQL + crawler no mesmo
   host, conexão local.
2. **Duas máquinas** (a usada pelo autor): PostgreSQL numa VM,
   crawler em outra, acesso **só por túnel SSH** — a porta do banco
   nunca fica pública.

## Requisitos

- Linux (Ubuntu 24.04 é o ambiente de referência) com systemd, ou
  qualquer Linux para rodar manualmente.
- Python **≥ 3.11** com `venv` (dependências em `pyproject.toml`:
  httpx, selectolax, pydantic, psycopg, pyyaml; pytest só para testes).
- PostgreSQL acessível pela máquina do crawler (local ou via túnel).
  A migration usa `pg_trgm` (cria a extensão se tiver permissão;
  sem permissão, pula os índices trigram).
- Git e acesso de saída à internet (coleta HTTP educada).
- Memória: roda numa micro de **1 GB** — 1 worker, 1 fonte por vez,
  sem navegador headless. Swap de 2 GB ajuda em VM pequena.

### Oracle Cloud Always Free (opcional)

Se for usar a Oracle: crie a conta, **não** aceite upgrade para
Pay As You Go e escolha apenas shapes marcados **Always Free** no
console (confira os limites vigentes na sua conta/região — eles
mudam). Se o console mostrar cobrança ou exigir upgrade, pare.
Guarde a chave SSH privada fora de qualquer repositório e abra no
firewall/security list **só a porta 22**; banco e crawler não
precisam de porta pública. Instância gratuita ociosa pode ser
recuperada pela Oracle — mantenha backup fora dela (ver abaixo).

## 1. Clonar e instalar

```bash
git clone <url-do-repositorio> job-tracker-v2
cd job-tracker-v2/job-crawler
python3 -m venv .venv
.venv/bin/pip install -e ".[dev]"   # sem [dev] se não for rodar testes
.venv/bin/job-crawler --help
```

## 2. Banco de dados

Crie um banco e dois usuários com privilégio mínimo — um escreve
(`crawler`), outro só lê (`job_tracker`, usado pelo tracker; se ele
não existir, a migration pula os grants com um aviso):

```sql
CREATE DATABASE job_tracker;
CREATE USER crawler     WITH PASSWORD '<senha-forte-sua>';
CREATE USER job_tracker WITH PASSWORD '<outra-senha-forte-sua>';
GRANT ALL ON DATABASE job_tracker TO crawler;
-- o schema crawler é criado pela migration, dono = quem a roda
```

Rode as migrations **como o usuário `crawler`** (é ele o dono do
schema; os `ALTER DEFAULT PRIVILEGES FOR ROLE crawler` da migration
`002` dependem disso para o tracker enxergar tabelas futuras).

Se o PostgreSQL estiver em outra máquina, **não** exponha a porta
5432: mantenha `listen_addresses` em localhost e acesse por túnel:

```bash
ssh -N -L 5433:127.0.0.1:5432 -i ~/.ssh/<sua-chave> <usuario>@<host-do-banco>
```

## 3. Configurar o `.env`

```bash
cp .env.example .env
chmod 600 .env
```

Edite o `.env` (nunca commite — já está no `.gitignore`):

```ini
# Banco local (topologia 1):
DATABASE_URL=postgresql://crawler:<senha>@127.0.0.1:5432/job_tracker
# Banco via túnel SSH (topologia 2, porta local do túnel):
# DATABASE_URL=postgresql://crawler:<senha>@127.0.0.1:5433/job_tracker
CRAWLER_USER_AGENT="job-crawler-pessoal/0.1"
CRAWLER_DELAY_SECONDS=2
CRAWLER_MAX_COMPANIES_PER_RUN=300
```

Variáveis lidas pelo código: `DATABASE_URL` (obrigatória),
`CRAWLER_USER_AGENT`, `CRAWLER_DELAY_SECONDS` (delay por domínio,
padrão 2s) e `CRAWLER_MAX_COMPANIES_PER_RUN` (teto do discovery por
rodada, padrão 300). O CLI carrega o `.env` da raiz do repo
sozinho; variável já exportada no ambiente tem prioridade.

## 4. Migrations, discovery e primeira coleta

```bash
.venv/bin/job-crawler migrate
.venv/bin/job-crawler discover --config config/companies.yaml
.venv/bin/job-crawler run-once --max-jobs 20
.venv/bin/job-crawler status
```

- `migrate` aplica `migrations/*.sql` em ordem; é idempotente —
  rodar de novo não duplica nada.
- `discover` lê as sementes de `config/companies.yaml` (formato
  `- {name: "Empresa", url: "https://..."}`), detecta página de
  carreiras/ATS e cadastra a fonte. Plataforma que o tracker já lê
  (Gupy, InHire, Greenhouse, Lever, Ashby, Workday, SmartRecruiters)
  vira só registro, sem coleta duplicada. Edite o YAML com as
  empresas que você quer monitorar.
- `run-once` processa a fila de fontes vencidas (`--max-jobs` limita
  quantas; padrão 20). `--force` recolecta tudo — útil para provar
  idempotência: a segunda rodada deve mostrar `novas=0`.
- `status` mostra contagens de empresas, fontes, staging, view,
  execuções e fila.

Consulta rápida do que entrou:

```sql
SELECT source, count(*) FROM crawler.v1_jobs
WHERE status = 'active' GROUP BY 1 ORDER BY 2 DESC;
```

## 5. Rodar sozinho (systemd)

As units em `systemd/` assumem usuário `ubuntu` e caminho
`/home/ubuntu/job-crawler` — se clonou o repo inteiro, o caminho é
`/home/<usuario>/job-tracker-v2/job-crawler`; ajuste `User=`, `WorkingDirectory=`,
`EnvironmentFile=` e `ExecStart=` para a sua máquina antes de copiar:

```bash
sudo cp systemd/job-crawler*.{service,timer} /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now job-crawler.timer
sudo systemctl enable --now job-crawler-retention.timer
systemctl list-timers 'job-crawler*'
journalctl -u job-crawler.service -n 50
```

- `job-crawler.timer`: coleta a cada 6h (`Persistent=true`, atraso
  aleatório de até 15 min), serviço oneshot com
  `run-once --max-jobs 250`, `MemoryMax=512M`, `CPUQuota=50%`.
  Ajuste `--max-jobs` para cobrir suas fontes.
- `job-crawler-retention.timer`: semanal, remove vagas fechadas há
  mais de 90 dias (`retention --days 90 --apply`; sem `--apply` é
  dry-run).
- Na topologia de duas máquinas, o túnel SSH precisa estar de pé
  antes da coleta — rode-o como serviço systemd próprio com
  `Restart=always` e chave dedicada, ou a coleta falha isolada
  (sem derrubar nada) até o túnel voltar.

### Saída só para endereço público (opcional, recomendado)

O `http_client` já recusa endereço interno em três pontos: na URL, em
cada redirect e no momento da conexão (o socket abre no IP que acabou
de ser validado, o que fecha o DNS rebinding). Como camada extra, o
drop-in `systemd/job-crawler.service.d/saida-publica.conf` faz o kernel
recusar, só para o processo do crawler, pacotes para redes privadas,
CGNAT e link-local (inclui `169.254.169.254`, os metadados da nuvem):

```bash
sudo mkdir -p /etc/systemd/system/job-crawler.service.d
sudo cp systemd/job-crawler.service.d/saida-publica.conf \
  /etc/systemd/system/job-crawler.service.d/
sudo systemctl daemon-reload
sudo systemd-run --wait --pipe -p IPAddressDeny=link-local \
  curl -sS -m 5 http://169.254.169.254/ ; echo "saida: $?"
sudo systemctl start job-crawler.service && journalctl -u job-crawler.service -n 20
```

O `systemd-run` só confirma que o kernel aplica a regra (o `curl`
precisa falhar). Depois, a coleta deve continuar normal. Requisitos:
cgroup v2 (padrão no Ubuntu 24.04) e DNS pelo `systemd-resolved`
(`resolvectl status`); se o `/etc/resolv.conf` apontar direto para um
resolvedor em `169.254.x`, como o da Oracle, o crawler perde DNS com o
drop-in, então mantenha o stub `127.0.0.53`. Se o banco for acessado
por IP privado sem túnel, libere só esse IP no `IPAddressAllow=`.
Loopback continua liberado por causa do túnel e do DNS.

## 6. Ligar no job-tracker (opcional)

O contrato é a view **`crawler.v1_jobs`**: o tracker lê, o crawler
escreve só no schema dele. Não há endpoint de importação — quem
puxa é o tracker, pelo mesmo banco/túnel que ele já usa.

No `job-tracker-v2`, a fonte `CrawlerSource` (NestJS,
`DiscoverySource` nome `crawler`) consulta a view com SQL
parametrizado: `status='active'`, janela de 30 dias por
`last_seen_at`, filtro por termo/perfil, percorrido em lotes por cursor de
keyset (`DISCOVERY_CRAWLER_LIMIT` é o tamanho do lote, não um teto;
`DISCOVERY_CRAWLER_WINDOW_DAYS`,
`DISCOVERY_CRAWLER_TIMEOUT_MS` no `.env` do tracker). Origem exibida:
`crawler-<source_key>`. Falha de leitura vira `failedSources` e não
derruba as demais fontes. Detalhes em
[`ARQUITETURA.md`](ARQUITETURA.md#contrato-com-o-tracker--crawlersource).

Para isso funcionar, o usuário do tracker no banco precisa ser o
`job_tracker` (só leitura) criado no passo 2 — ou conceda
`USAGE` + `SELECT` no schema `crawler` ao usuário que ele usa.

## Segurança

- Segredo nunca entra em repositório: `.env`, chaves SSH, dumps e
  connection strings ficam fora (`.gitignore` cobre `.env`, `.venv`,
  chaves e `*.dump`; confira o diff antes de commitar).
- Banco sem porta pública: localhost + túnel SSH com chave própria.
- Usuários de banco com privilégio mínimo; tracker só lê.
- Coleta educada é parte do desenho, não remova: robots.txt
  respeitado, delay por domínio, User-Agent identificável,
  403/429/captcha suspende a fonte sem contornar, sem login/paywall,
  proteção anti-SSRF. Descrição de vaga é texto não confiável —
  nunca trate como instrução.
- Backup: `pg_dump` periódico do banco **para fora** da VM e teste
  de restauração; sem isso, perder a instância é perder a staging.

## Limites de máquina pequena

Referência: micro Always Free de 1 GB RAM. O que mantém isso viável:
1 worker sequencial, `MemoryMax=512M` no serviço, HTML descartado
após a extração, fila no próprio PostgreSQL (`SKIP LOCKED`, sem
Redis/broker), coleta a cada 6h. Se suas fontes passarem de ~250,
suba `--max-jobs` com cuidado e observe memória/tempo da rodada
(`journalctl`, `job-crawler status`) antes de aumentar frequência.

## Troubleshooting

| Sintoma | Causa provável / saída |
|---|---|
| `DATABASE_URL nao definida` | `.env` ausente ou fora da raiz do repo; copie de `.env.example` |
| `connection refused` na porta do túnel | túnel SSH caído — suba o túnel e confira a porta local |
| Migration sem grants para o tracker | role `job_tracker` não existia; crie e rode `migrate` de novo |
| `discover` cadastra mas não coleta | empresa em plataforma já lida pelo tracker = só registro, por desenho |
| Fonte `blocked` (403, captcha, robots) | bloqueio explícito: fonte fora da fila por 7 dias, dobrando a cada repetição até 30 (robots e SSRF: 30 dias). Sem contornar. Motivo em `crawler.sources.suspension_reason`; `status` lista as suspensas |
| Fonte `deferred` (429, 502/503/504, DNS, rede) | falha temporária: volta em 30 min a 1 h, com backoff até 1 dia, nunca antes do `Retry-After` |
| `banco indisponivel, rodada interrompida` (saída 1) | conexão caiu no meio do `run-once` (túnel ou VM do banco). Nada fica gravado pela metade; na rodada seguinte o run aberto vira `failed` (interrompido) e o job volta à fila após 15 min, até `max_attempts` |
| Run `partial` | coleta incompleta (teto de paginação ou queda anormal): vagas vistas gravadas, fechamento por ausência suspenso, e a rodada não conta como sucesso |
| Reativar uma fonte antes do prazo | `UPDATE crawler.sources SET suspended_until = NULL WHERE id = ...` (só depois de entender o motivo) |
| Coleta retorna 0 vagas numa fonte | board vazio, JS sem API pública ou parser quebrado — veja `runs`/`last_status` |
| Segunda coleta com `novas > 0` sempre | identidade instável da fonte (URL muda); investigue `identity_key` |
| Timer não dispara | `systemctl list-timers`, unit copiada sem `daemon-reload`, caminho/usuário errados na unit |
| Memória estourando na micro | reduza `--max-jobs`, confira swap, não rode coletas em paralelo |

## Testes

```bash
.venv/bin/python -m pytest
```

Fixtures são sintéticas — ao adicionar adaptador, siga o
mesmo padrão: nenhum dado pessoal, segredo ou URL de candidatura real
nos testes.
