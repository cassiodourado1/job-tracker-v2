# Tour guiado do primeiro acesso

Uma camada sobre o app que ensina a jornada em oito etapas: boas-vindas,
perfil, busca, compatibilidade, organização, candidatura por email,
resultados e o primeiro passo em Vagas, onde o tour termina. Não muda nenhuma tela, não grava nada no servidor e não usa IA.

## Como se comporta

- Abre sozinho no primeiro acesso de cada navegador. Concluir, **Pular** ou Esc
  gravam `tour:primeiro-acesso` no `localStorage`, e ele não volta sozinho. Com
  o armazenamento bloqueado, não abre sozinho.
- Para rever: **Configurações** (ícone no topo) > **Rever o tour do Job
  Tracker**. O app não tem menu de ajuda.
- Sem perfil escolhido, o tour mostra as boas-vindas, dá lugar ao modal de
  perfil e continua da etapa 2 quando houver um.
- Cada etapa abre a tela dela. Se o elemento ainda não carregou, o balão fica no
  centro e o destaque aparece quando ele chegar; se não chegar, o tour segue.
- Teclado: Tab entre os botões, setas para avançar e voltar, Esc para sair. O
  resto da tela fica inerte, então o tour não aciona nada por engano.

## Onde mexer

Tudo em `recruiter-frontend/features/onboarding/`:

| Para | Arquivo |
|---|---|
| Mudar texto, ordem, tela ou destaque de uma etapa | `steps.ts` |
| Destacar outro elemento | `data-tour="nome"` nele, e o nome em `target` |
| Posição do balão | `placement.ts` |
| Diálogo, foco e navegação | `components/guided-tour.tsx` |

`steps.test.tsx` monta cada tela sem dado nenhum e falha se o elemento da etapa
sumir.

## Decisões

- **Sem biblioteca.** O `<dialog>` modal já dá foco preso, fundo inerte e Esc, e
  o app já usa `<dialog>` nos modais. Sobrava posicionar o balão.
- **Por navegador, não por perfil.** É preferência de tela; não pede migration.
- **Tema.** O app é escuro fixo. O balão traz também as classes do claro, como
  os outros componentes, mas não há como escolher o tema claro hoje.
