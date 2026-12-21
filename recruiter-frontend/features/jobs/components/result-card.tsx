"use client";

import { useMemo, useState, useTransition } from "react";
import Link from "next/link";
import { IconBookmark, IconExternalLink, IconX } from "@/components/icons";
import { matchByCode } from "@/features/job-fit/match";
import { Tilt } from "@/components/motion";
import {
  dismissJobAction,
  markAppliedAction,
  saveJobAction,
  undismissJobAction,
} from "@/features/jobs/actions";
import {
  JobTags,
  StackTags,
  formatSalary,
} from "@/features/jobs/components/job-meta";
import type { JobSearchResult, JobVariant } from "@/features/jobs/types";
import { openableJobUrl, type Resume } from "@recruit/shared";
import type { SelectedAd } from "@/features/email-application/selection";
import { safeExternalUrl } from "@/lib/safe-url";

/**
 * O card de uma vaga externa.
 *
 * Vive fora do `job-search` porque tem três consumidores: a descoberta, a
 * extração por link e, na fase 2, a revisão de descartadas. Os três recebem o
 * mesmo `JobSearchResult`, e é isso que faz uma vaga extraída seguir pelo
 * mesmo caminho de salvar que uma vaga descoberta.
 */

export interface SearchResultItem {
  result: JobSearchResult;
  /** Já está em "Minhas vagas" — casado por URL no servidor. */
  saved: boolean;
  /**
   * Outros anúncios da mesma vaga (mesma empresa e título). Fora do `result`
   * de propósito: o que se salva é o anúncio do card, exatamente como antes.
   */
  others?: JobVariant[];
  /** O anúncio pede candidatura por email. Só a descoberta informa. */
  acceptsEmail?: boolean;
}

/**
 * Marcação por ANÚNCIO para a candidatura por email. Só a descoberta liga; em
 * "Minhas vagas" e na vaga colada por link não há marcação.
 */
export interface AdPicker {
  isPicked: (jobUrl: string) => boolean;
  onToggle: (ad: SelectedAd) => void;
  /** Abre a revisão só com este anúncio, sem mexer nos marcados. */
  onApply: (ad: SelectedAd) => void;
}

/**
 * Nome da fonte como você a reconhece, não como o código a chama.
 *
 * `linkedin-alerts` diz de onde a vaga veio de um jeito que importa: ela
 * chegou no SEU email, escolhida pelo LinkedIn para o seu perfil — é um sinal
 * de aderência que a pontuação não calcula.
 */
const SOURCE_LABELS: Record<string, string> = {
  "linkedin-alerts": "alerta LinkedIn",
  catho: "Catho",
  greenhouse: "Greenhouse",
  ashby: "Ashby",
  lever: "Lever",
  gupy: "Gupy",
  remoteok: "RemoteOK",
  remotive: "Remotive",
  remotar: "Remotar",
  programathor: "Programathor",
  geekhunter: "GeekHunter",
  nerdin: "Nerdin",
  empresas: "empresa acompanhada",
  "portais-br": "portais BR",
  rebase: "Rebase Jobs",
  "github-velrino": "velrino/jobs",
  jobradar: "JobRadar",
  cwi: "CWI",
  tessa: "Tessa Talent",
  vibecoders: "Vibe Coders",
  smartrecruiters: "SmartRecruiters",
  getonbrd: "Get on Board",
};

const WORK_MODEL_LABELS: Record<string, string> = {
  remoto: "remoto",
  hibrido: "híbrido",
  presencial: "presencial",
};

function sourceLabel(source: string): string {
  return SOURCE_LABELS[source] ?? source;
}

export function ResultCard({
  index = 0,
  profileId,
  item,
  dismissible = false,
  resume = null,
  picker,
}: {
  /** Posição na grade, para a cascata de entrada. */
  index?: number;
  profileId: string;
  item: SearchResultItem;
  /**
   * Currículo do perfil, para a porcentagem de match por código. Sem ele (a
   * vaga colada por link), o card não mostra porcentagem nenhuma.
   */
  resume?: Resume | null;
  /**
   * Descartar só faz sentido na descoberta. Numa vaga que você mesmo colou o
   * link, recusar seria recusar a própria escolha.
   */
  dismissible?: boolean;
  /** Marcação para candidatura por email. Ausente, o card não mostra nada. */
  picker?: AdPicker;
}) {
  const { result } = item;
  const others = item.others ?? [];
  // Descartar o card descarta o grupo: com só o primeiro descartado, o
  // anúncio seguinte assumiria o card na próxima busca e a vaga voltaria.
  const group = [
    result,
    ...others.map((other) => ({ ...result, url: other.url, source: other.source })),
  ];
  const [dismissed, setDismissed] = useState(false);
  // Estado local, e não só a prop: depois de salvar, o card confirma na hora,
  // sem depender de a página inteira revalidar.
  const [saved, setSaved] = useState(item.saved);
  const [applied, setApplied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const salary = formatSalary(result);
  const portalUrl = safeExternalUrl(openableJobUrl(result.url, result.title));
  // Na hora, sem IA e sem gravar: a conta é barata, mas a grade tem centenas de
  // cards e o currículo não muda entre um render e outro.
  const match = useMemo(
    () => (resume ? matchByCode(result.stack, resume) : null),
    [result.stack, resume],
  );

  const save = () => {
    setError(null);
    startTransition(async () => {
      const outcome = await saveJobAction(profileId, result);

      if (outcome.status === "error") {
        setError(outcome.message);

        return;
      }

      setSaved(true);
      setDismissed(false);
    });
  };

  // Salva e registra a candidatura como "aplicado", num clique: é o que se
  // faz logo depois de enviar no site da empresa.
  const markApplied = () => {
    setError(null);
    startTransition(async () => {
      const outcome = await markAppliedAction(profileId, result);

      if (outcome.status === "error") {
        setError(outcome.message);

        return;
      }

      setSaved(true);
      setApplied(true);
    });
  };

  const run = (action: () => Promise<{ status: string; message?: string }>) => {
    setError(null);
    startTransition(async () => {
      const outcome = await action();

      if (outcome.status === "error") {
        setError(outcome.message ?? "Algo deu errado.");
      }
    });
  };

  /** Uma ação por anúncio do grupo, em sequência; para no primeiro erro. */
  const runForGroup = (
    action: (job: JobSearchResult) => Promise<{ status: string; message?: string }>,
  ) =>
    run(async () => {
      for (const job of group) {
        const outcome = await action(job);

        if (outcome.status === "error") {
          return outcome;
        }
      }

      return { status: "success" };
    });

  // O card não some da grade: sumir reflui as quatro colunas inteiras a cada
  // clique, e o desfazer teria que morar em outro lugar. Ele encolhe e fica.
  if (dismissed) {
    return (
      <li className="flex h-full flex-col justify-center gap-2 rounded-2xl border border-dashed border-white/10 p-5 text-sm text-zinc-400">
        <span className="line-clamp-2">
          Descartada — {result.company}: {result.title}
          {others.length > 0 && ` (${group.length} anúncios)`}
        </span>
        <button
          type="button"
          onClick={() => {
            setDismissed(false);
            runForGroup((job) => undismissJobAction(profileId, job.url));
          }}
          disabled={pending}
          className="cursor-pointer self-start text-sm font-medium underline underline-offset-4 transition hover:text-zinc-900 disabled:opacity-50 dark:hover:text-zinc-100"
        >
          Desfazer
        </button>
        {error && (
          <p role="alert" className="text-sm text-red-600 dark:text-red-400">
            {error}
          </p>
        )}
      </li>
    );
  }

  return (
    <li
      className="cine-reveal"
      // A cascata recomeça a cada lote de 40 da rolagem infinita: sem o
      // módulo, o lote novo entraria inteiro de uma vez, no atraso máximo.
      style={{ ["--i" as string]: index % 40 }}
    >
      <Tilt className="h-full rounded-2xl">
        <div className="cine-glass flex h-full flex-col gap-3 rounded-2xl p-5">
          <div className="flex items-start justify-between gap-2">
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              {/* Leva às vagas só desta empresa, com o mesmo recorte que o
                  painel usa — nada é gravado nos filtros. */}
              <Link
                href={`/vagas?${new URLSearchParams({ empresa: result.company }).toString()}`}
                className="line-clamp-2 break-words font-[family-name:var(--font-display)] text-base font-semibold underline-offset-4 transition hover:text-accent hover:underline"
                title={`Ver as vagas de ${result.company}`}
              >
                {result.company}
              </Link>
              {/* Duas linhas no máximo: sem isto cada card da grade tem uma altura
                  diferente, porque os títulos variam de 3 a 12 palavras. */}
              <span
                className="line-clamp-2 text-sm text-zinc-500 dark:text-zinc-400"
                title={result.title}
              >
                {result.title}
              </span>
            </div>
            <span
              className="shrink-0 rounded-full bg-zinc-100 px-2 py-0.5 text-xs text-zinc-500 dark:bg-zinc-800 dark:text-zinc-400"
              title={`Origem: ${sourceLabel(result.source)}`}
            >
              {sourceLabel(result.source)}
            </span>
          </div>

          <JobTags job={result} />
          <StackTags stack={result.stack} max={4} />

          {match !== null && (
            <span
              className="text-sm font-medium text-sky-700 dark:text-sky-400"
              title="Calculado por código, sem IA: conta as tecnologias da vaga que o seu currículo cita. É aproximado: não entende nível nem tempo de experiência."
            >
              {match}% de match · por código
            </span>
          )}

          {salary && (
            <span className="text-sm font-medium text-emerald-700 dark:text-emerald-400">
              {salary}
            </span>
          )}

          {item.acceptsEmail && (
            <span
              className="self-start rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-medium text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300"
              title="O anúncio pede para enviar o currículo a um endereço de email."
            >
              Aceita candidatura por email
            </span>
          )}

          {picker && (
            <PickRow
              ad={{
                jobUrl: result.url,
                company: result.company,
                title: result.title,
                source: result.source,
              }}
              picker={picker}
              eligible={item.acceptsEmail === true}
            />
          )}

          {others.length > 0 && (
            <OtherPostings
              others={others}
              title={result.title}
              company={result.company}
              picker={picker}
            />
          )}

          {error && (
            <p role="alert" className="text-sm text-red-600 dark:text-red-400">
              {error}
            </p>
          )}

          {/* mt-auto: data e ações encostam no rodapé, então os cards da linha
              terminam alinhados mesmo com conteúdos de tamanhos diferentes. A
              data (ou "Data não informada") é o penúltimo item, logo acima
              dos botões. */}
          <PostedAt postedAt={result.postedAt} source={result.source} />

          <div className="flex flex-wrap items-center gap-1.5">
            {portalUrl && (
              <a
                href={portalUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-zinc-300 px-2.5 py-1.5 text-sm font-medium transition hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-900"
              >
                <IconExternalLink />
                Ver
              </a>
            )}

            {dismissible && !saved && (
              <button
                type="button"
                onClick={() => {
                  setDismissed(true);
                  runForGroup((job) => dismissJobAction(profileId, job));
                }}
                disabled={pending}
                title={
                  others.length > 0
                    ? `Descartar os ${group.length} anúncios — não aparecem mais na busca`
                    : "Descartar — não aparece mais na busca"
                }
                aria-label="Descartar vaga"
                className="flex cursor-pointer items-center rounded-lg border border-zinc-300 px-2 py-1.5 text-sm font-medium text-zinc-500 transition hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:text-zinc-400 dark:hover:bg-zinc-900"
              >
                <IconX />
              </button>
            )}

            {/* Os quatro numa linha só (flex-nowrap): Ver, descartar, "Já me
                candidatei" como penúltimo, e salvar só com o ícone, por último.
                Espaçamentos enxutos para caber no card da grade de 4 colunas. */}
            {applied ? (
              <Link
                href="/candidaturas"
                className="flex items-center whitespace-nowrap rounded-lg px-2.5 py-1.5 text-sm font-medium text-emerald-700 underline underline-offset-4 transition hover:bg-emerald-50 dark:text-emerald-400 dark:hover:bg-emerald-950"
              >
                Candidatura registrada
              </Link>
            ) : (
              <button
                type="button"
                onClick={markApplied}
                disabled={pending}
                title="Já enviei a candidatura no site da empresa: salva a vaga e registra como aplicado, com a data de hoje"
                className="cursor-pointer whitespace-nowrap rounded-lg border border-zinc-300 px-2.5 py-1.5 text-sm font-medium transition hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:hover:bg-zinc-900"
              >
                Já me candidatei
              </button>
            )}

            {saved ? (
              <Link
                href="/vagas/salvas"
                title="Salva — ver em Minhas vagas"
                aria-label="Vaga salva — ver em Minhas vagas"
                className="flex items-center rounded-lg border border-zinc-900 bg-zinc-900 px-2 py-1.5 text-white transition hover:bg-zinc-700 dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-300"
              >
                <IconBookmark />
              </Link>
            ) : (
              <button
                type="button"
                onClick={save}
                disabled={pending}
                title="Salvar — vai para Minhas vagas"
                aria-label="Salvar vaga"
                className="flex cursor-pointer items-center rounded-lg border border-zinc-300 px-2 py-1.5 text-zinc-500 transition hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:text-zinc-400 dark:hover:bg-zinc-900"
              >
                <IconBookmark />
              </button>
            )}
          </div>
        </div>
      </Tilt>
    </li>
  );
}

/**
 * Marcar para o lote, em todo card (como antes). Nos que aceitam email, também
 * a candidatura só a esta vaga. As duas passam pela revisão antes do envio.
 */
function PickRow({
  ad,
  picker,
  eligible,
}: {
  ad: SelectedAd;
  picker: AdPicker;
  eligible: boolean;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-zinc-700 dark:text-zinc-300">
      <label className="flex cursor-pointer items-center gap-2">
        <input
          type="checkbox"
          checked={picker.isPicked(ad.jobUrl)}
          onChange={() => picker.onToggle(ad)}
          className="size-4 cursor-pointer accent-zinc-900 dark:accent-zinc-100"
        />
        Candidatar por email
      </label>
      {eligible && (
        <button
          type="button"
          onClick={() => picker.onApply(ad)}
          className="cursor-pointer font-medium underline underline-offset-4"
        >
          Candidatar só a esta vaga
        </button>
      )}
    </div>
  );
}

/**
 * Os outros anúncios da mesma vaga, fechados por padrão: o card continua do
 * tamanho dos outros, e quem quer se candidatar a mais de um abre a lista.
 *
 * `title`: anúncio igual é da mesma vaga, então o nome do link é o mesmo.
 */
function OtherPostings({
  others,
  title,
  company,
  picker,
}: {
  others: JobVariant[];
  title: string;
  company: string;
  picker?: AdPicker;
}) {
  return (
    <details className="group text-sm">
      <summary className="cursor-pointer list-none text-zinc-500 underline-offset-4 transition hover:text-zinc-900 hover:underline dark:text-zinc-400 dark:hover:text-zinc-100">
        +{others.length} {others.length === 1 ? "anúncio igual" : "anúncios iguais"} nesta empresa
      </summary>
      <ul className="mt-2 flex flex-col gap-1.5">
        {others.map((other) => {
          const url = safeExternalUrl(openableJobUrl(other.url, title));
          const details = [
            other.location,
            other.workModel ? WORK_MODEL_LABELS[other.workModel] : null,
            validDate(other.postedAt)?.toLocaleDateString("pt-BR") ??
              NO_DATE_LABEL,
            sourceLabel(other.source),
          ].filter(Boolean);

          return (
            <li key={other.url} className="flex items-center justify-between gap-2">
              {picker && (
                <input
                  type="checkbox"
                  aria-label={`Candidatar por email ao anúncio de ${sourceLabel(other.source)}`}
                  checked={picker.isPicked(other.url)}
                  onChange={() =>
                    picker.onToggle({
                      jobUrl: other.url,
                      company,
                      title,
                      source: other.source,
                    })
                  }
                  className="size-4 shrink-0 cursor-pointer accent-zinc-900 dark:accent-zinc-100"
                />
              )}
              <span className="truncate text-xs text-zinc-500 dark:text-zinc-400" title={details.join(" · ")}>
                {details.join(" · ")}
              </span>
              {url && (
                <a
                  href={url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex shrink-0 items-center gap-1 text-xs font-medium underline underline-offset-4"
                >
                  <IconExternalLink />
                  abrir
                </a>
              )}
            </li>
          );
        })}
      </ul>
    </details>
  );
}

/**
 * Quando a vaga foi publicada, em tempo relativo — "há 3 dias" diz mais numa
 * lista que "04/10/2026" — com a data exata ao passar o mouse.
 *
 * Vaga nova tem menos gente concorrendo, então até três dias ganha destaque.
 * Sem data (a fonte não informa), diz "Data não informada" em vez de
 * inventar: nenhuma data de coleta entra no lugar da publicação.
 *
 * No alerta do LinkedIn a data é a do PRIMEIRO alerta em que a vaga apareceu,
 * não a da publicação: o rótulo diz isso.
 */
function PostedAt({
  postedAt,
  source,
}: {
  postedAt: string | null;
  source: string;
}) {
  // "Agora" capturado uma vez, na montagem: ler o relógio a cada render faria
  // o texto mudar sozinho entre renders.
  const [now] = useState(() => Date.now());

  const date = validDate(postedAt);

  if (!date) {
    return (
      <span className="mt-auto text-xs text-zinc-500 dark:text-zinc-400">
        {NO_DATE_LABEL}
      </span>
    );
  }

  const days = Math.floor((now - date.getTime()) / (24 * 60 * 60 * 1000));
  const fresh = days <= 3;
  const verb = source === "linkedin-alerts" ? "no alerta" : "publicada";

  return (
    <span
      className={`mt-auto text-xs ${fresh ? "font-medium text-emerald-700 dark:text-emerald-400" : "text-zinc-500 dark:text-zinc-400"}`}
      title={date.toLocaleString("pt-BR", { dateStyle: "long", timeStyle: "short" })}
    >
      {verb} {relativeDays(days)}
    </span>
  );
}

/** Rótulo da vaga sem data de publicação conhecida. */
const NO_DATE_LABEL = "Data não informada";

function validDate(value: string | null): Date | null {
  if (!value) {
    return null;
  }

  const date = new Date(value);

  return Number.isNaN(date.getTime()) ? null : date;
}

function relativeDays(days: number): string {
  if (days <= 0) return "hoje";
  if (days === 1) return "ontem";
  if (days < 14) return `há ${days} dias`;
  if (days < 60) return `há ${Math.floor(days / 7)} semanas`;

  return `há ${Math.floor(days / 30)} meses`;
}

