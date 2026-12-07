"use client";

import { useEffect, useRef, useState } from "react";
import {
  BRAZIL_STATES,
  CONTRACT_TYPES,
  DEFAULT_LINKEDIN_MAX_AGE_DAYS,
  LINKEDIN_AGE_OPTIONS,
  LINKEDIN_MAX_AGE_LIMIT,
  LOCATION_SCOPES,
  MAX_COMPANY_PAGES,
  MAX_SEARCH_TERMS,
  WATCHED_PLATFORM_LABELS,
  watchedCompanyFromUrl,
  SENIORITIES,
  STACK_LABELS,
  WORK_MODELS,
  type DiscoverResult,
  type JobPreferences,
  type LocationScope,
  type StackLabel,
  type StateFilter,
} from "@recruit/shared";

/**
 * O filtro da descoberta.
 *
 * Tudo aqui corta: escopo, modalidade, contrato, senioridade e stack — esta
 * por "ou", basta a vaga citar uma das marcadas. O texto da stack avisa que
 * vaga sem descrição só revela a tecnologia pelo título.
 *
 * Nada é aplicado enquanto você marca — só ao confirmar. Marcar dispara busca
 * a cada clique seria uma rodada nos portais por caixinha.
 */

interface FiltersModalProps {
  open: boolean;
  preferences: JobPreferences;
  pending: boolean;
  /** Vagas por estado na última busca; vazio antes da primeira. */
  stateCounts: DiscoverResult["byState"];
  /** Aderência mínima atual (0 = qualquer). Não vai para o perfil. */
  minMatch: number;
  /** Só há porcentagem para calcular com o currículo preenchido. */
  matchEnabled: boolean;
  onCancel: () => void;
  onConfirm: (preferences: JobPreferences, minMatch: number) => void;
}

export function FiltersModal({
  open,
  preferences,
  pending,
  stateCounts,
  minMatch,
  matchEnabled,
  onCancel,
  onConfirm,
}: FiltersModalProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [draft, setDraft] = useState<JobPreferences>(preferences);
  const [draftMatch, setDraftMatch] = useState(minMatch);

  // Abre e fecha pelo método nativo: `open` como atributo renderiza sem
  // backdrop e sem prender o foco.
  useEffect(() => {
    const node = dialog.current;

    if (!node) {
      return;
    }

    if (open && !node.open) {
      setDraft(preferences);
      setDraftMatch(minMatch);
      node.showModal();
    }

    if (!open && node.open) {
      node.close();
    }
  }, [open, preferences, minMatch]);

  // O Esc fecha o <dialog> por fora do React; sem isto o estado do pai
  // continuaria achando que está aberto.
  useEffect(() => {
    const node = dialog.current;

    if (!node) {
      return;
    }

    const handler = () => onCancel();

    node.addEventListener("close", handler);

    return () => node.removeEventListener("close", handler);
  }, [onCancel]);

  const patch = (changes: Partial<JobPreferences>) =>
    setDraft((current) => ({ ...current, ...changes }));

  const toggleIn = <T,>(list: readonly T[], value: T): T[] =>
    list.includes(value)
      ? list.filter((item) => item !== value)
      : [...list, value];

  const marked = countMarked(draft) + (draftMatch > 0 ? 1 : 0);

  return (
    <dialog
      ref={dialog}
      className="m-auto w-[min(46rem,92vw)] rounded-2xl bg-white p-0 text-zinc-900 backdrop:bg-black/40 dark:bg-zinc-950 dark:text-zinc-100"
    >
      <div className="flex max-h-[80vh] flex-col">
        <header className="flex items-baseline justify-between gap-4 border-b border-zinc-200 px-5 py-4 dark:border-zinc-800">
          <h2 className="text-base font-semibold">Filtros da busca</h2>
          <span className="text-xs text-zinc-500 dark:text-zinc-400">
            {marked === 0
              ? "Nenhum filtro — busca ampla"
              : `${marked} ${marked === 1 ? "critério" : "critérios"}`}
          </span>
        </header>

        <div className="flex flex-col gap-6 overflow-y-auto px-5 py-5">
          <Group
            title="Termos de busca"
            hint={`O que a Gupy e os portais brasileiros procuram quando a caixa de busca está vazia. Decide o que CHEGA: sem "front-end" aqui, vaga de front-end nem entra na lista. Até ${MAX_SEARCH_TERMS}.`}
          >
            <KeywordList
              values={draft.searchTerms}
              max={MAX_SEARCH_TERMS}
              min={1}
              placeholder="ex.: front-end"
              onChange={(searchTerms) => patch({ searchTerms })}
            />
          </Group>

          <Group
            title="Aderência mínima"
            hint={
              matchEnabled
                ? "Porcentagem de match por código (sem IA) que a vaga precisa ter para aparecer. Filtra só as vagas que já chegaram; vaga sem porcentagem calculável some quando há um mínimo."
                : "Preencha o seu currículo no perfil para usar. Sem ele não há porcentagem para calcular."
            }
          >
            <div className="flex w-full items-center gap-3">
              <input
                type="range"
                min={0}
                max={100}
                step={5}
                value={draftMatch}
                disabled={!matchEnabled}
                onChange={(event) => setDraftMatch(Number(event.target.value))}
                aria-label="Aderência mínima"
                className="w-full cursor-pointer accent-zinc-900 disabled:cursor-not-allowed disabled:opacity-40 dark:accent-zinc-100"
              />
              <span className="w-20 shrink-0 text-right text-sm tabular-nums">
                {draftMatch > 0 ? `${draftMatch}%` : "qualquer"}
              </span>
            </div>
          </Group>

          <Group
            title="Empresas acompanhadas"
            hint="Cole o endereço da página de vagas da empresa: traz TODAS as vagas dela, não só as que casam com os termos. Funciona com empresas na Gupy, InHire, Greenhouse, Lever e Ashby — ex.: empresa.gupy.io, empresa.inhire.app, jobs.lever.co/empresa."
          >
            <CompanyPagesList
              values={draft.companyPages}
              onChange={(companyPages) => patch({ companyPages })}
            />
          </Group>

          <Group
            title="Título precisa conter"
            hint="Uma destas basta. Corta o que chegou. Vazio = qualquer título."
          >
            <KeywordList
              values={draft.titleIncludes}
              max={30}
              placeholder="ex.: frontend"
              onChange={(titleIncludes) => patch({ titleIncludes })}
            />
          </Group>

          <Group
            title="Título não pode conter"
            hint="Vence a lista acima: título com qualquer uma destas some."
          >
            <KeywordList
              values={draft.titleExcludes}
              max={30}
              placeholder="ex.: estágio"
              onChange={(titleExcludes) => patch({ titleExcludes })}
            />
          </Group>

          <Group
            title="Localização"
            hint="Marcar uma desmarca a outra."
          >
            <AllChip
              label="todas"
              active={draft.scope === null}
              onClick={() => patch({ scope: null })}
            />
            {LOCATION_SCOPES.map((scope) => (
              <Chip
                key={scope}
                label={scope === "brasil" ? "Brasil" : "Internacional"}
                active={draft.scope === scope}
                onClick={() =>
                  patch({
                    scope: draft.scope === scope ? null : (scope as LocationScope),
                  })
                }
              />
            ))}
          </Group>

          <Group
            title="Estado"
            hint="Marque um ou mais. Com estado marcado, some a vaga que não diz onde é (só “Brasil” ou “Remoto”); para vê-las, marque também “não informa”. Os números são da última busca."
          >
            <AllChip
              label="todos"
              active={draft.states.length === 0}
              onClick={() => patch({ states: [] })}
            />
            {stateChips(stateCounts, draft.states).map(({ state, count }) => (
              <Chip
                key={state}
                keepCase
                label={`${state === "nao-informa" ? "não informa" : BRAZIL_STATES[state]}${count === null ? "" : ` (${count})`}`}
                active={draft.states.includes(state)}
                onClick={() =>
                  patch({ states: toggleIn(draft.states, state) })
                }
              />
            ))}
          </Group>

          <Group title="Modalidade" hint="A modalidade vem da fonte ou do título da vaga. Vaga que não informa continua aparecendo, a menos que você marque abaixo.">
            <AllChip
              label="todas"
              active={draft.workModels.length === 0}
              onClick={() => patch({ workModels: [] })}
            />
            {WORK_MODELS.map((model) => (
              <Chip
                key={model}
                label={model === "hibrido" ? "híbrido" : model}
                active={draft.workModels.includes(model)}
                onClick={() =>
                  patch({ workModels: toggleIn(draft.workModels, model) })
                }
              />
            ))}
            <label className="mt-1 flex w-full cursor-pointer items-center gap-2 text-xs text-zinc-600 dark:text-zinc-300">
              <input
                type="checkbox"
                checked={draft.hideUndeclaredWorkModel}
                disabled={draft.workModels.length === 0}
                onChange={(event) =>
                  patch({ hideUndeclaredWorkModel: event.target.checked })
                }
                className="size-4 cursor-pointer accent-zinc-900 disabled:cursor-not-allowed disabled:opacity-40 dark:accent-zinc-100"
              />
              Esconder vagas que não informam a modalidade
            </label>
          </Group>

          <Group
            title="Contrato"
            hint="Só a Gupy declara isso de forma confiável; as demais deixam em branco."
          >
            <AllChip
              label="todos"
              active={draft.contractTypes.length === 0}
              onClick={() => patch({ contractTypes: [] })}
            />
            {CONTRACT_TYPES.map((type) => (
              <Chip
                key={type}
                label={type.toUpperCase()}
                active={draft.contractTypes.includes(type)}
                onClick={() =>
                  patch({ contractTypes: toggleIn(draft.contractTypes, type) })
                }
              />
            ))}
          </Group>

          <Group
            title="Senioridade"
            hint="Deduzida do título — nenhum portal declara este campo."
          >
            <AllChip
              label="todas"
              active={draft.seniorities.length === 0}
              onClick={() => patch({ seniorities: [] })}
            />
            {SENIORITIES.map((level) => (
              <Chip
                key={level}
                label={level}
                active={draft.seniorities.includes(level)}
                onClick={() =>
                  patch({ seniorities: toggleIn(draft.seniorities, level) })
                }
              />
            ))}
          </Group>

          <Group
            title="Vagas do LinkedIn"
            hint="Os alertas do LinkedIn não dizem se a vaga ainda aceita candidatura, e o app não abre o site para conferir. Vaga de alerta antigo é a que mais costuma estar fechada: escolha até quantos dias ela ainda aparece."
          >
            {LINKEDIN_AGE_OPTIONS.map((days) => (
              <Chip
                key={days}
                // O teto é tudo o que a fonte lê da caixa: acima dele não há
                // vaga de alerta para mostrar, então "todas" é exato.
                label={
                  days === LINKEDIN_MAX_AGE_LIMIT
                    ? `todas (até ${days} dias)`
                    : `até ${days} dias`
                }
                active={draft.linkedinMaxAgeDays === days}
                onClick={() => patch({ linkedinMaxAgeDays: days })}
              />
            ))}
          </Group>

          <Group
            title="Tecnologias"
            hint="Mostra só as vagas que citam pelo menos uma das marcadas: Drupal e WordPress traz quem pede uma ou outra. Vaga sem descrição só revela a tecnologia pelo título."
          >
            <AllChip
              label="todas"
              active={draft.stacks.length === 0}
              onClick={() => patch({ stacks: [] })}
            />
            {STACK_LABELS.map((label) => (
              <Chip
                key={label}
                label={label}
                active={draft.stacks.includes(label)}
                onClick={() =>
                  patch({ stacks: toggleIn(draft.stacks, label as StackLabel) })
                }
              />
            ))}
          </Group>
        </div>

        <footer className="flex items-center justify-between gap-3 border-t border-zinc-200 px-5 py-4 dark:border-zinc-800">
          <button
            type="button"
            onClick={() => {
              setDraft({
                ...draft,
                scope: null,
                states: [],
                workModels: [],
                contractTypes: [],
                seniorities: [],
                stacks: [],
                linkedinMaxAgeDays: DEFAULT_LINKEDIN_MAX_AGE_DAYS,
              });
              setDraftMatch(0);
            }}
            className="cursor-pointer text-sm text-zinc-500 underline underline-offset-4 transition hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100"
          >
            Limpar
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onCancel}
              className="cursor-pointer rounded-lg border border-zinc-300 px-4 py-2 text-sm font-medium transition hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-900"
            >
              Cancelar
            </button>
            <button
              type="button"
              onClick={() => onConfirm(draft, draftMatch)}
              disabled={pending}
              className="cursor-pointer rounded-lg bg-zinc-900 px-4 py-2 text-sm font-medium text-white transition hover:bg-zinc-700 disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-300"
            >
              {pending ? "Salvando…" : "Aplicar filtros"}
            </button>
          </div>
        </footer>
      </div>
    </dialog>
  );
}

function Group({
  title,
  hint,
  children,
}: {
  title: string;
  hint: string;
  children: React.ReactNode;
}) {
  return (
    <section className="flex flex-col gap-2">
      <div className="flex flex-col gap-0.5">
        <h3 className="text-sm font-medium">{title}</h3>
        <p className="text-xs text-zinc-500 dark:text-zinc-400">{hint}</p>
      </div>
      <div className="flex flex-wrap gap-1.5">{children}</div>
    </section>
  );
}

function Chip({
  label,
  active,
  onClick,
  keepCase = false,
}: {
  label: string;
  active: boolean;
  onClick: () => void;
  /** Nome próprio: `capitalize` escreveria "Rio De Janeiro". */
  keepCase?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={`cursor-pointer rounded-full border px-3 py-1 text-xs font-medium transition ${keepCase ? "" : "capitalize"} ${
        active
          ? "border-zinc-900 bg-zinc-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-900"
          : "border-zinc-300 text-zinc-600 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-900"
      }`}
    >
      {label}
    </button>
  );
}

/**
 * Lista de palavras editável: cada uma vira um chip removível, e Enter
 * acrescenta a digitada.
 *
 * O schema limpa espaços e corta em 40 caracteres; aqui a tela só evita
 * repetir palavra (sem diferenciar maiúscula) e respeita o mínimo e o máximo,
 * para o "Aplicar" nunca esbarrar num 400 por algo que dava para impedir.
 */
function KeywordList({
  values,
  max,
  min = 0,
  placeholder,
  onChange,
}: {
  values: string[];
  max: number;
  min?: number;
  placeholder: string;
  onChange: (values: string[]) => void;
}) {
  const [text, setText] = useState("");
  const full = values.length >= max;

  const add = () => {
    const word = text.trim().slice(0, 40);

    if (
      word &&
      !full &&
      !values.some((value) => value.toLowerCase() === word.toLowerCase())
    ) {
      onChange([...values, word]);
    }

    setText("");
  };

  return (
    <>
      {values.map((value) => (
        <span
          key={value}
          className="flex items-center gap-1 rounded-full border border-zinc-900 bg-zinc-900 py-1 pl-3 pr-1.5 text-xs font-medium text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-900"
        >
          {value}
          <button
            type="button"
            aria-label={`Remover ${value}`}
            disabled={values.length <= min}
            onClick={() => onChange(values.filter((item) => item !== value))}
            className="cursor-pointer rounded-full px-1 leading-none opacity-70 transition hover:opacity-100 disabled:cursor-not-allowed disabled:opacity-30"
          >
            ×
          </button>
        </span>
      ))}
      <input
        value={text}
        disabled={full}
        placeholder={full ? `máximo de ${max}` : placeholder}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          // Enter dentro do <dialog> não pode submeter nem fechar nada.
          if (event.key === "Enter") {
            event.preventDefault();
            add();
          }
        }}
        onBlur={add}
        className="min-w-32 flex-1 rounded-full border border-dashed border-zinc-300 bg-transparent px-3 py-1 text-xs outline-none transition focus:border-zinc-900 disabled:opacity-50 dark:border-zinc-700 dark:focus:border-zinc-100"
      />
    </>
  );
}

/**
 * Endereços de páginas de vagas, cada um com a plataforma que se reconheceu.
 *
 * O reconhecimento é o mesmo que a busca usa (`watchedCompanyFromUrl`), e
 * aparece na hora de colar: endereço que não se reconhece fica marcado em vez
 * de a empresa simplesmente não trazer vaga nenhuma sem explicação.
 */
function CompanyPagesList({
  values,
  onChange,
}: {
  values: string[];
  onChange: (values: string[]) => void;
}) {
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const full = values.length >= MAX_COMPANY_PAGES;

  const add = () => {
    const raw = text.trim();

    if (!raw) {
      return;
    }

    // Sem esquema, como quem copia "empresa.gupy.io" da barra de endereço.
    const url = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;

    try {
      new URL(url);
    } catch {
      setError("Isso não parece um endereço.");

      return;
    }

    if (url.length > 300) {
      setError("Endereço longo demais.");

      return;
    }

    if (!values.includes(url) && !full) {
      onChange([...values, url]);
    }

    setText("");
    setError(null);
  };

  return (
    <div className="flex w-full flex-col gap-2">
      {values.length > 0 && (
        <ul className="flex flex-col gap-1.5">
          {values.map((value) => {
            const company = watchedCompanyFromUrl(value);

            return (
              <li
                key={value}
                className="flex items-center justify-between gap-2 rounded-lg border border-zinc-200 px-3 py-1.5 text-xs dark:border-zinc-800"
              >
                <span className="flex min-w-0 items-center gap-2">
                  <span className="truncate font-medium" title={value}>
                    {company ? company.slug : value}
                  </span>
                  {company ? (
                    <span className="shrink-0 rounded-full bg-emerald-100 px-2 py-0.5 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300">
                      {WATCHED_PLATFORM_LABELS[company.platform]}
                    </span>
                  ) : (
                    <span
                      className="shrink-0 rounded-full bg-amber-100 px-2 py-0.5 text-amber-800 dark:bg-amber-950 dark:text-amber-300"
                      title="Essa página não está numa plataforma que o app sabe ler. As vagas dessa empresa não vão aparecer."
                    >
                      não reconhecido
                    </span>
                  )}
                </span>
                <button
                  type="button"
                  aria-label={`Remover ${value}`}
                  onClick={() => onChange(values.filter((item) => item !== value))}
                  className="cursor-pointer rounded-full px-1.5 leading-none text-zinc-500 transition hover:text-zinc-900 dark:hover:text-zinc-100"
                >
                  ×
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <input
        value={text}
        disabled={full}
        placeholder={
          full
            ? `máximo de ${MAX_COMPANY_PAGES} empresas`
            : "ex.: empresa.gupy.io — Enter para adicionar"
        }
        onChange={(event) => {
          setText(event.target.value);
          setError(null);
        }}
        onKeyDown={(event) => {
          // Enter dentro do <dialog> não pode submeter nem fechar nada.
          if (event.key === "Enter") {
            event.preventDefault();
            add();
          }
        }}
        onBlur={add}
        className="rounded-lg border border-dashed border-zinc-300 bg-transparent px-3 py-1.5 text-xs outline-none transition focus:border-zinc-900 disabled:opacity-50 dark:border-zinc-700 dark:focus:border-zinc-100"
      />
      {error && (
        <p role="alert" className="text-xs text-red-600 dark:text-red-400">
          {error}
        </p>
      )}
    </div>
  );
}

/**
 * "Todas" é o estado vazio do grupo, com nome. Lista vazia já significava
 * "tanto faz" (ver `jobPreferencesSchema`), mas a tela não dizia: com nada
 * marcado, não dava para saber se o grupo estava liberado ou esquecido.
 *
 * Por isso não é um valor a mais no schema: marcar "todas" esvazia a lista, e
 * marcar qualquer opção desmarca "todas" por consequência.
 */
function AllChip(props: { label: string; active: boolean; onClick: () => void }) {
  return <Chip {...props} />;
}

/**
 * Os chips de estado. Com a contagem da última busca, só os estados que têm
 * vaga, do que tem mais para o que tem menos: 27 chips com zero esconderiam
 * os que importam. Antes da primeira busca, todos em ordem alfabética. O que
 * está marcado aparece sempre, mesmo zerado, para dar para desmarcar.
 */
function stateChips(
  counts: DiscoverResult["byState"],
  marked: StateFilter[],
): { state: StateFilter; count: number | null }[] {
  if (counts.length === 0) {
    return [
      ...(Object.keys(BRAZIL_STATES) as (keyof typeof BRAZIL_STATES)[])
        .sort((a, b) => BRAZIL_STATES[a].localeCompare(BRAZIL_STATES[b]))
        .map((state) => ({ state, count: null })),
      { state: "nao-informa", count: null },
    ];
  }

  const missing = marked
    .filter((state) => !counts.some((row) => row.state === state))
    .map((state) => ({ state, count: 0 }));

  return [...counts, ...missing];
}

export function countMarked(preferences: JobPreferences): number {
  return (
    (preferences.scope ? 1 : 0) +
    preferences.states.length +
    preferences.workModels.length +
    preferences.contractTypes.length +
    preferences.seniorities.length +
    preferences.stacks.length
  );
}
