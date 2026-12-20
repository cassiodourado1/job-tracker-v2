# Coleta progressiva das fontes centrais

Fontes: APinfo, GeekHunter, GitHub (frontendbr, backend-br, velrino) e
ProgramaThor. Migration `004_cursor_paginacao.sql`.

## Como uma rodada funciona
- Lê a **página 1** (vagas novas) e continua de `crawler.sources.pagina_cursor`,
  até o orçamento de páginas da rodada (APinfo 20, GeekHunter 4, GitHub 2,
  ProgramaThor 5).
- O cursor só é salvo junto com as vagas, na mesma transação. Falha ou bloqueio
  não move o cursor.
- Memória por rodada: no máximo orçamento × tamanho de página.

## Quando a rodada é completa
Só com fim confiável e começando do início: APinfo com total de páginas
alcançado, GitHub com página menor que 100 (API), ProgramaThor com cards e
sem link da próxima página. GeekHunter não tem marcador de fim confiável e
nunca completa. Pagina sem cards, 404 ou HTML quebrado **não** é fim: no
máximo reinicia o cursor ou repete a página, e a rodada fica parcial.
GeekHunter não tem teto total de páginas: o único limite é o orçamento da
rodada, e o cursor segue adiante (a página 21 é lida como qualquer outra).
Página vazia, 404 ou repetida da anterior reinicia o cursor na página 2,
sempre parcial. Erro de banco na revalidação só pula a revalidação da rodada
(rollback, sem fechar nada).

## Fechamento de vagas
- Rodada parcial não fecha vaga por ausência.
- Revalidação só no GitHub, pela API da issue, e só em rodada parcial. Prova
  aceita: `state` da issue com o mesmo `number` (open confirma, closed fecha).
  404 conta uma ausência e só fecha após 3 rodadas. HTML 200 genérico,
  redirecionamento ou aviso não provam nada.
- APinfo, GeekHunter e ProgramaThor não fazem HTTP extra nas vagas antigas.
  Por isso, nesses casos, vaga encerrada só sai quando a varredura completa
  (hoje, nenhuma delas é completa com o volume atual).

## Datas
- GeekHunter: "Publicada há X" vira data cortada para o dia (UTC). A primeira
  data conhecida fica. "Atualizada" nunca vira publicação.
- Demais fontes: a data da fonte corrige a anterior. Data nula não apaga a
  conhecida.

## Filtros e discover
- Issues fixas de regras das comunidades não são vagas: título `[EN-US]/[PT-BR]
  - Rules/Regras`, `ATENÇÃO: Leia nossas regras` ou label `⚠️ Avisos`.
- Velrino: o prefixo `[Empresa]` é a empresa. Região só quando a própria
  fonte escreveu (`- USA / Remote`); internacionais são preservadas.
- `discover`: ordena as sementes pela última checagem (nunca checadas
  primeiro). O corte `CRAWLER_MAX_COMPANIES_PER_RUN` não repete as mesmas.

## Expirar na busca x encerrar
- **Expirar na busca**: a vaga some da tela de descoberta porque o tracker só
  lê vagas com `last_seen_at` dentro da janela (`DISCOVERY_CRAWLER_WINDOW_DAYS`).
  É visual; a vaga continua `active` no crawler. Vale também para fontes HTML
  sem prova, que não recebem HTTP extra.
- **Encerrar**: `state='closed'` no crawler. Só acontece com prova específica
  (API do GitHub `closed`) ou após 3 rodadas de 404 na revalidação. Ausência
  em rodada parcial nunca encerra.
