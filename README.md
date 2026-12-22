# Job Tracker

[![Licença MIT](https://img.shields.io/badge/licen%C3%A7a-MIT-green)](LICENSE)
![TypeScript 5](https://img.shields.io/badge/TypeScript-5-3178C6?logo=typescript&logoColor=white)
![Next.js 16](https://img.shields.io/badge/Next.js-16-000000?logo=nextdotjs&logoColor=white)
![React 19](https://img.shields.io/badge/React-19-20232A?logo=react&logoColor=61DAFB)
![Tailwind CSS 4](https://img.shields.io/badge/Tailwind_CSS-4-06B6D4?logo=tailwindcss&logoColor=white)
![NestJS 11](https://img.shields.io/badge/NestJS-11-E0234E?logo=nestjs&logoColor=white)
![Prisma 7](https://img.shields.io/badge/Prisma-7-2D3748?logo=prisma&logoColor=white)
![PostgreSQL 16](https://img.shields.io/badge/PostgreSQL-16-4169E1?logo=postgresql&logoColor=white)
![Python 3.11+](https://img.shields.io/badge/Python-3.11%2B-3776AB?logo=python&logoColor=white)

Organize sua busca de emprego em um só lugar: encontre vagas de várias fontes,
candidate-se por email a uma ou várias de uma vez, registre as candidaturas
feitas nos portais, acompanhe as respostas e veja quais fontes estão trazendo
resultado. A proposta é registrar uma candidatura ou mudar seu status em menos
de 30 segundos.

Aplicação pessoal e de código aberto, executada na sua máquina, com Next.js,
NestJS e PostgreSQL. O coletor de vagas em Python e as integrações com Gmail e
Claude são opcionais.

> **Uso local, sem login.** Interface, API e banco usam `127.0.0.1`.
> Os perfis pertencem ao mesmo usuário; não são contas separadas.
> Publicar o código no GitHub não exige expor o aplicativo na internet.
> A aplicação não está preparada para hospedagem pública ou uso compartilhado.

[Demonstração](#demonstração) · [Funcionalidades](#funcionalidades) ·
[Candidatura por email](#candidatura-por-email-em-lote) ·
[Cobertura de vagas](#cobertura-de-vagas) · [Instalação](#instalação) ·
[Arquitetura](#arquitetura) ·
[Segurança e privacidade](#segurança-e-privacidade) ·
[Guia de uso](docs/guia-de-uso.md)

## Demonstração

[![Etapa 6 do tour guiado, sobre a tela de candidatura por email. Clique para assistir ao vídeo no LinkedIn](docs/images/demonstracao-tour.webp)](https://www.linkedin.com/feed/update/urn:li:activity:7540971029683281920/)

**[▶ Assista ao vídeo de demonstração no LinkedIn](https://www.linkedin.com/feed/update/urn:li:activity:7540971029683281920/)**

A imagem é uma captura da aplicação com um perfil fictício. Sobre a
infraestrutura do crawler, leia também a publicação
[Muse e Oracle Cloud: servidores gratuitos para automação de vagas](https://lnkd.in/p/e2F7FBsX).

## Como funciona

1. Crie um perfil e preencha ou importe seu currículo.
2. Configure os termos de busca e as empresas que deseja acompanhar.
3. Salve as vagas que interessam. Candidate-se no portal da empresa e registre
   aqui, ou por email, quando o anúncio pede o currículo num endereço.
4. Se conectar o Gmail, sincronize os emails dos processos seletivos.
5. Revise sugestões de status e acompanhe pendências e métricas.

Nos portais, quem envia a candidatura é você: o preenchimento assistido para
antes do envio. Por email, nada sai sem a sua revisão e confirmação, e o envio é
[simulado por padrão](#envio-simulado-e-envio-real). Sugestões de status por IA
precisam de confirmação.

### Tour guiado

No primeiro acesso, um tour de oito etapas percorre a jornada: boas-vindas,
perfil, busca, compatibilidade, organização, candidatura por email, resultados e
o primeiro passo em Vagas. Dá para avançar, voltar ou pular, também pelo teclado.
O tour não usa IA nem grava nada no servidor. Para rever, abra **Configurações**, no topo, e
clique em **Rever o tour do Job Tracker**. Detalhes em
[docs/tour-guiado.md](docs/tour-guiado.md).

## Funcionalidades

| Área | O que oferece | Integração necessária |
| --- | --- | --- |
| Vagas | Busca em várias fontes, filtros (inclusive aderência mínima), relevância por código, porcentagem de match calculada por código, agrupamento de anúncios, salvar e descartar | Nenhuma; alertas do LinkedIn dependem do email |
| Mercado | Vagas por período, fonte, empresa, tecnologia e modalidade | Nenhuma |
| Candidaturas | Cadastro, status, histórico, notas e cópia do currículo registrado como enviado | Nenhuma |
| Candidatura por email | Seleção de uma ou várias vagas, modelos com variáveis, currículo em PDF por lote ou por vaga, revisão, limite diário e histórico de envios. Veja [como funciona](#candidatura-por-email-em-lote) | Nenhuma para simular; API do Gmail para o envio real. As vagas elegíveis vêm do [job-crawler](job-crawler/README.md) |
| Currículo | Edição estruturada, importação do arquivo exportado pelo LinkedIn e impressão em PDF | Nenhuma; importação de PDF usa Claude |
| Hoje | Pendências de email, prazos e lembretes de follow-up | Gmail para os recursos de email |
| Emails | Leitura de um rótulo dedicado e vínculo com candidaturas | Gmail via IMAP |
| Métricas | Funil, tempo até a primeira resposta e aproveitamento por fonte | Nenhuma |
| Assistência por IA | Extração de vaga por link, sugestões de status, resolução de emails, aderência com análise por Claude (a alternativa sem IA é o [veredito por código](docs/guia-de-uso.md#veredito-por-código)), currículo adaptado, preparação para entrevista e respostas de formulário | API da Anthropic, com crédito |
| Preenchimento assistido | Preenche campos reconhecidos em um navegador visível, sem enviar | Navegador Chromium |
| Agente diário | Procura vagas novas todo dia e as deixa na Seleção do agente, sem IA por padrão | Nenhuma por padrão; agendamento no macOS. A análise automática por IA é opcional (`--com-ia`) |

### Candidatura por email em lote

Algumas vagas pedem o currículo num endereço de email. Para essas:

1. **Prepare**, em *Configurações*, o remetente, a assinatura, o limite diário,
   os PDFs do currículo e os modelos de mensagem.
2. **Selecione**, em *Vagas*, uma ou várias com o selo **Aceita candidatura por
   email**. O filtro **Só as que aceitam email** mostra apenas elas.
3. **Revise** destinatário, assunto, mensagem e currículo de cada vaga. As que
   têm variável sem valor ou instrução pendente ficam bloqueadas, com o motivo.
4. **Confirme**. Cada vaga recebe uma mensagem individual, e o andamento e o
   histórico ficam na aplicação.

O selo exige uma instrução explícita no anúncio; o app não adivinha endereços.
Hoje ele é avaliado em duas origens do job-crawler, as comunidades de vagas no
GitHub e a Sólides, e por isso requer o coletor ativo
(`DISCOVERY_CRAWLER_ENABLED=true`). Uma busca pode não trazer nenhuma vaga elegível.

#### Modelos dinâmicos e seleção de currículos

- Os modelos podem ser separados por função e idioma (português, inglês ou
  espanhol), cada um com o PDF correspondente. Salvar o remetente sem ter
  nenhum cria um modelo padrão.
- Variáveis como `{job_title}`, `{company}` e `{sender_name}` são trocadas pelos
  dados de cada vaga e do seu perfil. No corpo e na assinatura também cabem
  links, como `{linkedin_link}`, `{github_link}` e `{portfolio}`.
- Modelo e currículo valem para o lote inteiro e podem ser trocados em cada
  vaga. O assunto exigido no anúncio prevalece sobre o do modelo.
- A troca de variáveis é feita por código, sem IA.

#### Envio simulado e envio real

| | Simulação (padrão) | Envio real pelo Gmail |
| --- | --- | --- |
| Como ativar | Já vem assim | `CANDIDATURA_GMAIL_ENABLED=true`, conta e credenciais OAuth no `.env` do backend |
| Sai mensagem? | Não | Sim, uma por vaga confirmada |
| Registra a candidatura como aplicada? | Não | Sim, quando o Gmail aceita a mensagem. Aceite não é garantia de entrega |
| Gasta o limite diário? | Não | Sim |

O envio real está implementado e coberto por testes com respostas simuladas da
API, mas ainda não foi homologado com uma conta real. A tela de revisão também
exibe o aviso "Envio simulado" em texto fixo, mesmo com o Gmail ligado: confira
`CANDIDATURA_GMAIL_ENABLED` antes de confirmar um lote. Com o envio ligado e a
configuração incompleta, o app não envia nem cai no simulador.

Esse envio é independente da leitura de emails por IMAP: cada um tem as próprias
credenciais, e ativar um não ativa o outro. Passo a passo, desativação e
significado de cada resultado no
[guia de uso](docs/guia-de-uso.md#envio-pelo-gmail).

### Cobertura de vagas

A descoberta reúne três caminhos:

- **Portais e agregadores**, lidos diretamente: Gupy, Remotar, Nerdin,
  GeekHunter, Programathor, Remotive, Remote OK, Rebase Jobs, JobRadar, CWI,
  Tessa Talent, Vibe Coders, Get on Board e o repositório velrino/jobs. Rebase
  Jobs e JobRadar pedem uma chave pessoal; sem ela, a fonte fica desligada.
- **Empresas acompanhadas** por você, em boards da Gupy, InHire, Greenhouse,
  Lever, Ashby, Workday ou SmartRecruiters.
- **[job-crawler](job-crawler/README.md)**, coletor opcional em Python que
  descobre empresas e monitora boards fora dos grandes portais. Instalação na
  sua máquina em [job-crawler/docs/INSTALACAO.md](job-crawler/docs/INSTALACAO.md).

O job-crawler tem foco em empresas brasileiras e cobre:

- plataformas de recrutamento como Sólides, Recruitee, QuickIn, Abler,
  Factorial, Breezy, Workable, Trampos e Enlizt;
- fontes centrais como APinfo, GeekHunter, ProgramaThor e comunidades de vagas
  no GitHub, com [coleta progressiva](job-crawler/docs/coleta-progressiva.md);
- páginas de vagas em [sites próprios de empresas](job-crawler/docs/sites-proprios-2026-12-17.md).

As empresas em [`companies.yaml`](job-crawler/config/companies.yaml) são o ponto
de partida da descoberta, não uma lista de fontes ativas: parte delas pode estar
sem vagas, bloqueada ou já coberta pelo próprio app. `job-crawler status` mostra
o que está coletando na sua instalação. O coletor respeita `robots.txt` e limite
de requisições por domínio, e não contorna login nem captcha. A publicação sobre
a infraestrutura dele está [no LinkedIn](https://lnkd.in/p/e2F7FBsX).

O LinkedIn entra exclusivamente pelos alertas recebidos por email: o app não
acessa o site automaticamente. A Catho não é coletada diretamente (responde 403
ao coletor). Ela entra pelos canais locais: e-mails verificados e um arquivo JSON
apontado por `CATHO_JOBS_FILE`; veja [docs/fonte-catho.md](docs/fonte-catho.md).

A disponibilidade e a quantidade de resultados dependem de cada fonte e dos
filtros. A ordem de relevância da busca é calculada por código; a análise por
Claude compara uma vaga específica com seu currículo e histórico profissional.

### Telas

| | |
| --- | --- |
| ![Busca filtrada por aderência](docs/images/match-4-filtrada.png) **Busca filtrada por aderência**: só as vagas acima do mínimo, com a porcentagem de match em cada card | ![Aderência ao currículo](docs/images/aderencia.webp) **Aderência**: o que você já mostra, o que falta e como contornar |
| ![Currículo adaptado e preparação para entrevista](docs/images/curriculo-e-entrevista.webp) **Currículo adaptado e preparação para entrevista** | ![Hoje](docs/images/hoje.webp) **Hoje**: convites, testes e pendências com prazo, e follow-ups |
| ![Filtros da busca](docs/images/match-3-75.png) **Filtros da busca**: termos, empresas acompanhadas, filtros de título e aderência mínima | ![Mercado](docs/images/mercado.webp) **Mercado**: vagas por fonte, dia, empresa e tecnologia |

![Filtro de aderência mínima funcionando](docs/images/match-filter.gif)

As telas usam um perfil com dados demonstrativos. Veja [cada tela e seus comandos](docs/guia-de-uso.md#o-menu-tela-por-tela).

## Instalação

### Requisitos

- **Node.js 22.12 ou superior na linha 22**, recomendada pelo `.nvmrc`, e npm.
  Com nvm, execute `nvm use`. O Prisma instalado aceita Node `^20.19`,
  `^22.12` ou `>=24`; Node 20.9 não basta.
- **Docker com Docker Compose**, para o PostgreSQL.
- Opcional: Gmail com senha de app para a leitura, credenciais OAuth do Google
  para o envio, chave da API da Anthropic, navegador Chromium e Python 3.11 ou
  superior para o job-crawler.

### 1. Instale as dependências

Clone este repositório pelo endereço mostrado no botão **Code** do GitHub,
abra a pasta clonada e execute:

```bash
npm install
```

A instalação gera o cliente Prisma e compila `packages/shared`.

### 2. Crie os arquivos de configuração

Na raiz do projeto:

```bash
cp .env.example .env
cp recruiter-backend/.env.example recruiter-backend/.env
cp recruiter-frontend/.env.example recruiter-frontend/.env.local
```

| Arquivo | Configura |
| --- | --- |
| `.env` | Usuário, senha, nome e porta do Postgres no Docker |
| `recruiter-backend/.env` | Conexão com o banco e integrações opcionais |
| `recruiter-frontend/.env.local` | Endereço da API usado pelo servidor Next.js |

Os exemplos permitem iniciar sem Gmail e sem Claude. Não é necessário preencher
as variáveis dessas integrações para testar o cadastro e a busca de vagas.

### 3. Inicie o banco

```bash
npm run infra:up
```

Espere o Postgres ficar pronto; `docker compose ps` mostra o estado `healthy`.
Depois aplique as migrations:

```bash
npm run db:deploy
```

Opcionalmente, crie um perfil inicial com `npm run db:seed`. Também é possível
criar o perfil pela interface.

O coletor `job-crawler/` é opcional e não é necessário para usar o app; sua
instalação está em [job-crawler/README.md](job-crawler/README.md).

### 4. Inicie a aplicação

Em um terminal, execute a API:

```bash
npm run dev:worker
```

Em outro, execute a interface:

```bash
npm run dev:web
```

Abra [http://127.0.0.1:3000](http://127.0.0.1:3000).
A API usa [http://127.0.0.1:3333](http://127.0.0.1:3333).
Apesar do nome `dev:worker`, esse comando inicia o servidor NestJS.

Para encerrar, use `Ctrl+C` nos dois terminais e `npm run infra:down` para parar
o banco. O volume do Docker preserva os dados; remover esse volume apaga o banco.

## Integrações opcionais

Configure no `.env` do backend e reinicie a API:

| Integração | Variáveis principais | Instruções |
| --- | --- | --- |
| Claude | `ANTHROPIC_API_KEY` | [Modelos, contexto enviado e custos](docs/guia-de-uso.md#claude-anthropic) |
| Rebase Jobs | `REBASE_JOBS_TOKEN` | [Busca na Rebase Jobs](docs/guia-de-uso.md#rebase-jobs) |
| Gmail, leitura (IMAP) | `IMAP_HOST`, `IMAP_USER`, `IMAP_PASSWORD`, `IMAP_MAILBOX` | [Rótulo e senha de app](docs/guia-de-uso.md#email-gmail) |
| Gmail, envio de candidaturas (API) | `CANDIDATURA_GMAIL_ENABLED`, `CANDIDATURA_GMAIL_ACCOUNT`, `GMAIL_CLIENT_ID`, `GMAIL_CLIENT_SECRET`, `GMAIL_REFRESH_TOKEN` | [Envio pelo Gmail](docs/guia-de-uso.md#envio-pelo-gmail); desligado por padrão |
| job-crawler | `DISCOVERY_CRAWLER_ENABLED` | [Ligar no job-tracker](job-crawler/docs/INSTALACAO.md#6-ligar-no-job-tracker-opcional) |
| JobRadar | `JOBRADAR_API_KEY` | Chave pessoal; sem ela a fonte fica desligada |
| Boards de empresas | `DISCOVERY_GREENHOUSE_BOARDS`, `DISCOVERY_ASHBY_BOARDS`, `DISCOVERY_LEVER_BOARDS`, `DISCOVERY_SMARTRECRUITERS_BOARDS` | [Empresas acompanhadas](docs/guia-de-uso.md#empresas-acompanhadas-na-descoberta) |
| Navegador | `FORM_FILL_BROWSER_PATH`, se não for detectado | [Preenchimento assistido](docs/guia-de-uso.md#preenchimento-de-formulário) |

As chamadas ao Claude são cobradas pela Anthropic. A implementação usa Haiku
para extração e classificação, Sonnet para escrita e Opus para aderência.
A disponibilidade desses modelos depende da conta utilizada.

O [agente diário](docs/guia-de-uso.md#agente-diário) **não chama o Claude por
padrão**: ele busca, filtra e salva vagas sem nenhum custo, e você escolhe no
app quais analisar. A análise automática só roda com a opção explícita
`--com-ia`, e o currículo adaptado automático pede outra opção,
`--com-curriculo`. O `--teto` limita a **quantidade** de análises por execução,
não o valor em dinheiro. A triagem por título tem foco em front-end/web.

A [análise pelo Sol](docs/guia-de-uso.md#análise-do-sol) é **opcional**. Ela depende de um agente externo, que você executa por conta própria, e que deixa um arquivo JSON em `~/agente-vagas/`. Sem esse arquivo, o app funciona igual: nada disso é necessário para usar a ferramenta. Não é uma integração da Muse no produto: o app não fala com a Muse nem com o Sol, só lê o arquivo que o agente gerou. Os exemplos do guia usam dados sintéticos.

## Arquitetura

Monorepo TypeScript com npm workspaces:

| Diretório | Responsabilidade |
| --- | --- |
| `recruiter-frontend/` | Next.js 16, React 19, Tailwind CSS 4 e Motion; páginas e Server Actions |
| `recruiter-backend/` | NestJS 11; API, Prisma 7, descoberta, IMAP, Playwright e SDK da Anthropic |
| `packages/shared/` | Contratos e validações Zod 4 compartilhados pelos dois apps |
| `scripts/` | Agente de busca e instalação do agendamento no macOS |
| `job-crawler/` | Coletor Python opcional: discovery de empresas, adaptadores de ATS alternativos e staging PostgreSQL (`crawler.v1_jobs`) lida pela descoberta |
| `recruiter-backend/prisma/` | Schema, migrations e seed do PostgreSQL 16 |
| `docs/` | Guia de uso, documentação complementar e capturas de tela |

```mermaid
flowchart TD
    B["Navegador"] --> N["Next.js: interface e Server Actions"]
    N --> A["NestJS: API local"]
    S["Contratos Zod compartilhados"] -.-> N
    S -.-> A
    A --> D[("PostgreSQL local")]
    A --> E["Gmail e portais de vagas"]
    K["job-crawler (opcional)"] --> D
    K --> F["Boards e sites de empresas"]
    A --> C["API da Anthropic"]
    A --> P["Navegador assistido"]
```

O navegador da interface chama o Next.js; o servidor do Next chama a API.
Só o backend acessa banco e integrações. A API revalida as entradas com os
contratos compartilhados.

No modelo de dados, uma `Job` pode ser salva por vários perfis. `Application`
guarda a candidatura; `StatusEvent`, as mudanças de etapa e quando ocorreram.
O funil usa o histórico, e candidaturas excluídas ficam fora das métricas.
`ResumeVersion` guarda uma cópia do conteúdo para preservar o currículo
registrado na candidatura mesmo após editar o currículo base.

## Segurança e privacidade

- API, interface e Postgres são configurados para escutar somente em loopback.
  API e interface verificam o `Host`; escritas na API exigem JSON.
- Não há autenticação nem isolamento entre pessoas. Mantenha o uso local.
- Credenciais ficam nos `.env`, ignorados pelo Git. A senha de exemplo do banco
  destina-se à configuração local.
- O envio de candidaturas por email é simulado por padrão. O envio real exige
  ativação explícita, uma conta igual à do remetente e a sua confirmação do lote.
  A credencial recomendada usa o escopo `gmail.send`, que só permite enviar.
- Antes de cada envio, o app reconfere o anúncio, a duplicidade e o limite
  diário. Um resultado incerto nunca é reenviado automaticamente.
- Os PDFs de currículo e os modelos ficam no seu banco local. A candidatura por
  email não usa IA.
- Os emails são lidos de um rótulo dedicado, em modo somente leitura. O vínculo
  automático e o uso de IA exigem verificação do remetente. O **Resolver por IA**
  também pode enviar emails pendentes verificados para propor vínculos.
- O contexto profissional enviado ao Claude não inclui os campos de identificação
  do perfil. Anotações e histórico são campos livres e também podem ser enviados;
  evite inserir dados pessoais neles. O texto importado de PDF passa por remoção
  de dados pessoais antes da extração por IA, sem garantia de anonimização completa.
- Conteúdo de vagas e emails é tratado como dado de terceiros. As respostas da IA
  são estruturadas e validadas, mas precisam de revisão humana.
- Formulários de portais nunca são enviados automaticamente. O contrato declara
  `submitted: false`.

Dados do banco, sessões do navegador, logs e exportações pessoais não devem
ser incluídos em commits ou anexados a issues.

## Desenvolvimento

```bash
npm run build:shared                 # recompila os contratos
npm run build                        # compila os três pacotes
npm test -w recruiter-backend         # testes unitários da API (Jest)
npm test -w recruiter-frontend        # testes das telas e das funções de aderência (Vitest)
npm run test:agente                   # testes do agente diário e do importador do Sol
npm run lint                         # atenção: o lint do backend aplica --fix
npm run db:migrate                   # gera migration após alterar o schema
npm run db:studio                    # abre o Prisma Studio
```

Depois de alterar `packages/shared`, recompile o pacote e reinicie a API.
Durante o desenvolvimento, use `IMAP_SYNC_ON_BOOT=false` para evitar
sincronização de emails a cada reinício do modo watch.

Consulte o [guia de problemas comuns](docs/guia-de-uso.md#problemas-comuns)
e os READMEs do [backend](recruiter-backend/README.md) e do
[frontend](recruiter-frontend/README.md).

## Licença

Este projeto usa a [licença MIT](LICENSE). Você pode usar, copiar, modificar e distribuir o código, desde que mantenha o aviso de copyright e a licença.
