# Candidatura por e-mail nas vagas selecionadas

**Estado em 21/12/2026** — Implementação em andamento, ver o quadro na seção 5. Plano escrito sobre `main` em `bee351c`; implementação a partir de `80d3562`. Referência funcional em `devscout-sol-analise.pdf`, versão 1, páginas 1–3. O documento é suficiente para iniciar sem acesso ao DevScout.

**Objetivo** — O usuário analisa as vagas, marca as desejadas, revisa os e-mails e confirma uma vez. O Job Tracker envia uma mensagem individual por vaga autorizada, anexa o currículo escolhido e registra o resultado. Marcar, filtrar, atingir uma pontuação ou salvar uma vaga nunca dispara um e-mail.

## 1. Viabilidade e prioridades

| Decisão | Escopo e justificativa |
|---|---|
| Implementar agora | Seleção na busca, identificação do destinatário, modelos reutilizáveis, assinatura, PDF por modelo, prévia por vaga, confirmação do lote, envio, histórico, limite diário e prevenção de duplicidade. |
| Viável sob condição | A vaga precisa indicar um endereço para candidatura. Medir a cobertura por fonte antes de ampliar o crawler. O envio exige uma conta configurada e o backend local em execução. |
| Adiar | Agendamento de lotes já aprovados, múltiplas contas, carta anexa, reescrita opcional com IA, notificações e métricas de resposta. |
| Fora do escopo | Escolher vagas pelo usuário, adivinhar e-mails, automatizar LinkedIn, submeter formulários de portais ou prometer que o recrutador abriu a mensagem. Vagas exclusivas de formulário mantêm o link original. |

O Sol abriu as 15 seções do DevScout. Observou revisão com caixas de seleção, filtros e contador, modelo em português, prévia, assinatura e anexos. O Explorer amplia volume e duração da sessão. O Master anuncia agendamento, múltiplas contas e análises avançadas. A conta observada bloqueava algumas opções, como teto configurável e assunto individual. O comportamento após o envio, a deduplicação interna e os demais idiomas não foram testados. Esses limites comerciais não definem o produto.

## 2. Fluxo da primeira entrega

1. **Configurar.** Em Configurações → Candidaturas por e-mail, escolher remetente, assinatura e teto diário. Cadastrar modelos por função e idioma com nome, assunto, corpo e um PDF. Permitir duplicar, editar e pré-visualizar. Exemplo de assunto — `Candidatura para {job_title} — {sender_name}`.
2. **Identificar.** Mostrar o selo “Aceita candidatura por e-mail” e um filtro correspondente. Exigir instrução explícita no anúncio e mostrar o trecho de origem. E-mail genérico no rodapé, contatos ambíguos, vaga encerrada ou instruções conflitantes impedem o envio automático. Permitir conferir o anúncio original.
3. **Selecionar.** Iniciar sem marcações. “Selecionar todas as elegíveis desta página” informa a quantidade. Preservar seleção ao paginar, exibir itens ocultos por filtros na revisão e limpar ao trocar perfil. Em cards agrupados, selecionar o anúncio específico. Nunca incluir automaticamente as outras URLs.
4. **Revisar.** Aplicar um modelo ao lote e permitir exceções por vaga. Exibir empresa, cargo, endereço, remetente, assunto, corpo final, assinatura e PDF. Respeitar o assunto exigido no anúncio. Variáveis ausentes, PDF inválido ou instrução obrigatória pendente bloqueiam o item. Permitir corrigir ou remover antes de confirmar.
5. **Confirmar.** Exibir “Enviar N candidaturas”, quantidade bloqueada e saldo diário. Se 10 vagas foram marcadas e 3 estão bloqueadas, listar os motivos e pedir confirmação explícita para as 7 restantes. Se faltar saldo, pedir redução da seleção. Nunca agendar o excedente sozinho.
6. **Acompanhar.** Mostrar progresso por vaga e permitir cancelar os itens ainda na fila. Uma falha não apaga os sucessos. Reabrir a tela recupera o lote. O fluxo manual permanece disponível sem Gmail, IA, Muse ou Claude.

## 3. Contratos técnicos propostos

**Integração.** Next.js chama NestJS pelo servidor. Manter acesso local e validação Zod em `packages/shared`. Hoje `job.ts` não fornece destinatário e a descrição pode ser nula. Preservar compatibilidade com fontes antigas. Associar a cada anúncio uma evidência com URL, trecho, endereço, assunto obrigatório quando conhecido e data da verificação. Revalidar disponibilidade e instruções na fonte permitida antes de enviar. Se a evidência mudar ou não puder ser confirmada, suspender o item.

**Modelos.** Aceitar `{job_title}`, `{company}`, `{sender_name}`, `{contact_info}` e, somente no corpo ou assinatura, `{whatsapp_link}`, `{linkedin_link}`, `{github_link}`, `{portfolio}`. Renderizar texto simples sem executar instruções do anúncio. Rejeitar quebras de linha nos cabeçalhos, múltiplos destinatários e variáveis desconhecidas. Preservar o PDF exato aprovado, com versão e verificação de integridade. A importação atual de texto do currículo não garante que o arquivo original esteja disponível.

**API local.** Os nomes abaixo são propostas. Usar o prefixo e o padrão de erro existentes.

| Operação | Contrato |
|---|---|
| `POST /application-batches/preview` | Recebe perfil, anúncios selecionados, modelos e ajustes. Devolve lote, revisão, mensagens renderizadas, bloqueios e saldo. Nenhum envio. |
| `POST /application-batches/:id/confirm` | Recebe revisão, IDs aprovados e chave de idempotência. O servidor revalida perfil, conteúdo, saldo e duplicidade. Mudanças exigem nova revisão. Repetir a confirmação devolve o lote existente. |
| `GET /application-batches/:id` | Retorna contagens, estados e motivos por item do perfil. |
| `POST /application-batches/:id/cancel` | Cancela somente itens que ainda não começaram a sair. |

**Envio.** Começar com um adaptador Gmail isolado do IMAP, que hoje apenas lê mensagens. Credenciais ficam no backend local, fora do Git e dos logs. Usar PostgreSQL e processamento sequencial no NestJS, sem serviço novo. Reservar saldo e chave por perfil e vaga em transação antes do envio. Um clique duplo ou duas instâncias não podem gerar duas mensagens. Cada envio tem um destinatário, sem CC ou CCO.

**Histórico.** Consultar `application/sent.ts`, candidaturas existentes e importações pendentes do DevScout. Reutilizar rascunhos. Bloquear vaga já enviada. Empresa e título iguais em URLs distintas pedem revisão, pois podem representar posições diferentes. Só após aceite do provedor registrar `aplicado`, `appliedAt`, `StatusEvent`, versão efetiva do currículo e identificador da mensagem. Aceite não comprova entrega. Se houver interrupção após o disparo sem confirmação persistida, marcar “resultado incerto” e conferir Enviados antes de qualquer nova tentativa. Não repetir automaticamente.

## 4. Ordem de execução e responsáveis

Os agentes apoiam o desenvolvimento. Nenhum deles é dependência de execução. Testar com endereços sintéticos, banco descartável e provedor simulado. Sem disparos reais ou alterações em produção.

| ID | Responsável | Depende de | Entrega verificável |
|---|---|---|---|
| M1 | Muse / Sol | — | Auditar, em leitura, vagas recentes por fonte. Reportar período, total de anúncios únicos, descrições ausentes, e-mails explícitos, ambíguos, formulários e cobertura. Entregar exemplos anonimizados. |
| C1 | Claude Code | — | Definir contratos, estados e persistência de modelo, PDF, lote e itens. Criar migration e adaptador simulado. Garantir funcionamento sem conta configurada. |
| C2 | Claude Code | C1, M1 | Implementar extração nas fontes confirmadas, filtro e bloqueios. Testar falsos positivos com exemplos sintéticos. |
| C3 | Claude Code | C1 | Implementar configurações, modelos, assinatura, anexos e prévia. Conferir isolamento por perfil. |
| C4 | Claude Code | C2, C3 | Integrar seleção e revisão em `recruiter-frontend/features/jobs/components/job-discovery.tsx`, confirmação e acompanhamento com o simulador. |
| C5 | Claude Code | C4 | Integrar Gmail, reserva transacional, teto diário, cancelamento, histórico e recuperação de falhas. Documentar configuração e desativação no guia do projeto. |
| M2 | Muse / Sol | C4 e novamente após C5 | Homologar localmente com provedor simulado. Entregar tabela de esperado, observado, evidência e falhas por cenário. |
| C6 | Claude Code | M2 final | Corrigir falhas, rodar verificações e preparar revisão do diff com instruções de rollback. |

## 5. Aceite e retomada

- [ ] Marcar duas de cinco vagas produz exatamente dois e-mails individuais no simulador após confirmação. Cancelar na prévia produz zero.
- [ ] Alterar modelo, PDF, perfil, destinatário ou seleção invalida a aprovação anterior.
- [ ] Verificar duplicidade, vaga fechada, ausência de saldo, arquivo ausente e caracteres inválidos. Nenhum item bloqueado sai.
- [ ] Simular concorrência, reinício, recusa e perda de resposta do provedor. Conferir histórico e ausência de reenvio indevido.
- [ ] Confirmar navegação por teclado, contador acessível, PDF correto por vaga e fluxo manual sem credenciais.

**Retomada.** Começar por M1 e C1 em paralelo. Consultar o `AGENTS.md` local e o do frontend. Em banco descartável, validar a migration. Executar `npm run build:shared`, `npm test -w recruiter-backend`, `npm test -w recruiter-frontend`, `npm run test:agente`, `npm run lint` e `npm run build`. Registrar falhas preexistentes separadamente.

Ao encerrar uma sessão, atualizar o quadro abaixo com a última evidência concreta. O próximo agente confere o Git e continua a primeira tarefa desbloqueada. Não marcar como concluído sem evidência.

| Estado | Tarefa | Branch e commit | Evidência | Próxima ação |
|---|---|---|---|---|
| Feito | C1 | `claude/project-thread-kls2kp`, base `80d3562` | Migration aplicada em Postgres 16 descartável, sem diferença para o schema. 18 testes com Prisma real e provedor simulado (duas de cinco vagas, cancelamento, clique duplo, duas instâncias, resposta perdida, processo morto, isolamento por perfil) e 26 de unidade | |
| Feito | C3 | mesma branch | Configuração, modelos, PDF versionado e prévia, na API e na tela `/candidaturas/por-email`. 24 testes com Prisma real (alterações que derrubam a aprovação, duplicidade com DevScout, isolamento por perfil), mais os de unidade e de tela. API e tela conferidas no ar com banco descartável | Conferir à mão o envio de um PDF pela tela |
| Feito | C2 | `claude/project-thread-kls2kp`, commit `e6856db`, sobre `1bf3f11` | Extrator `ad-instruction.ts`: verbo de envio e objeto de candidatura a até 160 caracteres do endereço, com bloqueio de contexto que não é candidatura (acomodação, privacidade, dúvida, exemplo antifraude, acompanhamento). `StoredJobEmailAdSource` lê a descrição já guardada, com data de leitura, e sem descrição não há anúncio. `CONFIRMED_EMAIL_SOURCES` = `crawler-github-vagas` e `crawler-solides`, os valores gravados em `Job.source`. Suíte padrão do backend verde (78 suítes, 921 testes; a config padrão exclui os specs `-prisma`); no commit C2 isolado, typecheck verde e 42 testes `-prisma` de C1/C3 verdes; lint verde na árvore completa | Nenhuma nesta fase. Conferir no banco real a leitura dos 5 casos da M1 |
| Feito | C4 | `claude/project-thread-kls2kp`, commit `2244c15`, sobre `e6856db` | Rotas `POST /application-batches/:id/confirm` e `/cancel`; `EmailDispatchService` só com o simulador (`EMAIL_TRANSPORT_FACTORY`); seleção por anúncio em `job-discovery.tsx`; revisão, exceções, contador, confirmação com chave por prévia e cancelamento em `batch-review.tsx`. Testes: `email-dispatch-prisma.spec.ts` (Prisma real) e `selection.test.ts`; frontend 61 testes verdes | Tela manual com provedor simulado, em M2 |
| Feito | C5 | `claude/project-thread-kls2kp`, commit `076d480`, sobre `6b92d6d` | Adaptador Gmail em `transport/gmail-*.ts` e `mime.ts`, desligado por `CANDIDATURA_GMAIL_ENABLED`. Sem a flag, a fábrica entrega só o simulador, que não registra candidatura (`registersApplication=false`). Com a flag e configuração incompleta, falha fechada. Nenhuma conta conectada, nenhum envio real. Revalidação dentro da transação que tira o item de `na_fila`: anúncio sumido ou que passou a bloquear, instrução alterada, duplicidade (inclusive DevScout) e teto reduzido suspendem como `cancelado` com motivo. Aceite registra `aplicado`, `appliedAt`, `StatusEvent` com a versão do PDF, idempotente. Recusa libera; incerto mantém a reserva e não reenvia. Recuperação de `enviando` na inicialização. Verificação: `npm run test:prisma` com 62 testes em 4 suítes (59 de candidatura) em Postgres 16 descartável sem volume, removido depois; suíte padrão do backend com 79 suítes e 939 testes passando; transporte com fetch falso (25 testes); frontend 61; lint, typecheck, `build:shared` e `build` com `API_URL` local | M2 repetido pela Sol, com a tabela de cenários e a tela manual conferida. Depois C6 |
| Feito (resumo recebido na conversa, não reexecutado) | M1 | | 2171 anúncios únicos recentes. Instrução explícita verificada em 5 (0,2%): `github-vagas` 4 explícitas e 1 ambígua, que o extrator bloqueia; `solides` 1 explícita. Regras aplicadas no extrator | Decidir a continuidade (ver abaixo) e iniciar M2 |

**Lacunas após C5.** (1) Vaga só da descoberta, ainda não salva, sai bloqueada como `anuncio_indisponivel`: a evidência é lida da descrição guardada em `Job`. Fica para depois do M2. (2) O selo e o filtro “aceita candidatura por email” não existem na descoberta. (3) A revisão escolhe um modelo para o lote, antes da prévia, e tira vagas. Não há exceção de assunto ou corpo por vaga, nem modelo diferente em cada vaga. (4) Fechada na C5: aceite registra `aplicado`, `appliedAt`, `StatusEvent` e versão do PDF, com `Job` criado se faltar. Restrições: o simulador do app não registra candidatura; se a vaga já tiver candidatura ativa fora de rascunho, o item fica `aceito` sem novo registro. (5) Fechada na C5: revalidação antes de sair e recuperação de `enviando` na inicialização. Restrições: a leitura do anúncio e a reserva não formam um único retrato; a janela é curta, mas existe. `na_fila` depois de reinício não sai sozinho: sai no próximo envio do mesmo remetente. A serialização vale por processo; entre duas instâncias, a trava por item impede envio em dobro, mas a ordem não é garantida. Um `enviando` de outra instância viva é marcado `incerto` no boot; o aceite posterior corrige. (6) Fechada na C5 localmente: `npm run test:prisma` e o passo do CI com `transformIgnorePatterns`. A execução do GitHub Actions não foi feita aqui. (7) Gmail real nunca foi conectado: o formato da API foi conferido só por teste com fetch falso. A primeira ligação real é homologação com a conta do usuário, fora desta sessão. (8) A tela manual com o simulador ainda não foi conferida pela Sol (M2).

## 6. Instruções para iniciar em paralelo

**Muse / Sol · M1.** Use os últimos 30 dias por data de publicação, com vagas ativas e URLs normalizadas. Separe anúncios sem data e não confunda última coleta com publicação. Por fonte, calcule a cobertura dividindo anúncios únicos com e-mail explícito de candidatura pelo total de anúncios únicos recentes, inclusive os sem descrição. Informe também o resultado no recorte do perfil. Valide uma amostra manual e reporte quantos contatos detectados eram de suporte, privacidade ou outra finalidade. Se não houver acesso aos dados, identifique a limitação e não extrapole. Não altere a coleta. Entregue ao Claude somente regras e exemplos sintéticos.

**Claude Code · C1.** Confira a base atual antes de criar a branch. Comece com um teste de ponta a ponta usando cinco vagas sintéticas, duas marcadas e transporte falso. Trabalhe em `packages/shared/src/job.ts`, `recruiter-backend/prisma/schema.prisma` e no módulo de envio. Confira `application/application.service.ts`, `application/sent.ts`, `job/discovery/pending-devscout-keys.ts` e `scripts/devscout-import.mjs` antes de conectar o histórico. Não altere a regra de unicidade de candidaturas apagadas para resolver concorrência de envio.

**Estados por item.** Prévia → bloqueado ou pronto → na fila após confirmação → enviando → aceito, recusado ou incerto. Cancelamento só antes de enviar. Uma recusa definitiva libera a reserva e permite nova revisão. Resultado incerto mantém a reserva até conferência. Alterações no perfil ou no modelo depois da confirmação nunca substituem o conteúdo aprovado. Aplique a trava de envio no banco mesmo quando duas máquinas compartilham o perfil. Cada máquina só processa lotes para os quais possui o remetente e o PDF aprovados.

**Decisão de continuidade.** Se M1 encontrar poucas vagas elegíveis, priorizar fontes que publicam instruções de candidatura ou permitir informar o destinatário com evidência do anúncio e nova revisão. Esta segunda opção é uma proposta posterior. Não transformar formulários obrigatórios em envios de e-mail.
