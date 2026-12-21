"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import type {
  EmailBatch,
  EmailBatchItem,
  EmailSetup,
} from "@recruit/shared";
import {
  cancelBatchAction,
  confirmBatchAction,
  getBatchAction,
  loadEmailSetupAction,
  previewBatchAction,
} from "@/features/email-application/actions";
import {
  blockText,
  progressText,
  stateText,
  templateSummary,
} from "@/features/email-application/labels";
import type { SelectedAd } from "@/features/email-application/selection";

/** Quanto o andamento do lote é consultado enquanto a fila anda. */
const POLL_MS = 2000;

interface BatchReviewProps {
  profileId: string;
  /** O que está marcado agora. Pode incluir vagas que o filtro esconde. */
  ads: SelectedAd[];
  /** Tirar vagas da seleção. A revisão anterior deixa de valer. */
  onRemove: (jobUrls: string[]) => void;
  /** Vagas que entraram na fila: saem da seleção. As bloqueadas ficam. */
  onSent: (jobUrls: string[]) => void;
  onClose: () => void;
}

/**
 * Revisão e envio de um lote de candidaturas por email.
 *
 * Nada aqui envia sem o clique em "Enviar". O envio é SIMULADO: as mensagens
 * não saem deste computador, e a tela diz isso em todas as fases.
 */
export function BatchReview({
  profileId,
  ads,
  onRemove,
  onSent,
  onClose,
}: BatchReviewProps) {
  const [setup, setSetup] = useState<EmailSetup | null>(null);
  const [setupError, setSetupError] = useState<string | null>(null);
  const [templateId, setTemplateId] = useState<string | null>(null);
  /** O que você trocou em cada vaga, por link. O resto segue o lote. */
  const [exceptions, setExceptions] = useState<Record<string, AdChoice>>({});
  /** Currículo do lote. Vazio: cada modelo leva o PDF dele. */
  const [resumeFileId, setResumeFileId] = useState("");
  const [batch, setBatch] = useState<EmailBatch | null>(null);
  // Uma chave por prévia: o clique repetido em "Enviar" reencontra o mesmo
  // lote no servidor, e uma prévia nova não herda a chave de outra.
  const [idempotencyKey, setIdempotencyKey] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;

    void (async () => {
      const outcome = await loadEmailSetupAction(profileId);

      if (cancelled) {
        return;
      }

      if (outcome.status === "error") {
        setSetupError(outcome.message);

        return;
      }

      setSetup(outcome.data);
      setTemplateId(outcome.data.templates[0]?.id ?? null);
    })();

    return () => {
      cancelled = true;
    };
  }, [profileId]);

  // Consulta o andamento enquanto há item na fila. Para sozinha quando o lote
  // termina; reabrir a tela recupera o lote pelo que o servidor guardou.
  const batchId = batch?.id ?? null;
  const polling = batch?.status === "confirmado" && !batch.finished;

  useEffect(() => {
    if (!batchId || !polling) {
      return;
    }

    let cancelled = false;
    const timer = window.setInterval(() => {
      void (async () => {
        const outcome = await getBatchAction(batchId, profileId);

        if (!cancelled && outcome.status === "ok") {
          setBatch(outcome.data);
        }
      })();
    }, POLL_MS);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [batchId, polling, profileId]);

  const items = batch?.items ?? [];
  const ready = items.filter((item) => item.state === "pronto");
  const blocked = items.filter((item) => item.state === "bloqueado");
  const template = setup?.templates.find((t) => t.id === templateId) ?? null;
  const noSender = setup !== null && setup.settings === null;
  const noTemplate = setup !== null && setup.templates.length === 0;
  const setupReady = !noSender && !noTemplate && setup !== null;

  const templateOptions = (setup?.templates ?? []).map((option) => ({
    id: option.id,
    text: templateSummary(option, setup?.resumeFiles ?? []),
  }));
  const fileOptions = (setup?.resumeFiles ?? []).map((file) => ({
    id: file.id,
    text: `${file.fileName} (v${file.version})`,
  }));
  const setException = (jobUrl: string, change: AdChoice) =>
    setExceptions((current) => ({
      ...current,
      [jobUrl]: { ...current[jobUrl], ...change },
    }));

  const preview = () => {
    if (!templateId || ads.length === 0) {
      return;
    }

    setError(null);
    setBusy(true);

    void (async () => {
      const outcome = await previewBatchAction({
        profileId,
        items: ads.map((ad) => {
          const own = exceptions[ad.jobUrl];
          const file = own?.resumeFileId || resumeFileId;

          return {
            jobUrl: ad.jobUrl,
            templateId: own?.templateId || templateId,
            adjustments: file ? { resumeFileId: file } : {},
          };
        }),
      });

      setBusy(false);

      if (outcome.status === "error") {
        setError(outcome.message);

        return;
      }

      setBatch(outcome.data);
      setIdempotencyKey(globalThis.crypto.randomUUID());
    })();
  };

  const confirm = () => {
    if (!batch || !idempotencyKey || busy || ready.length === 0) {
      return;
    }

    const sentUrls = ready.map((item) => item.jobUrl);

    setError(null);
    setBusy(true);

    void (async () => {
      const outcome = await confirmBatchAction(batch.id, {
        profileId,
        revision: batch.revision,
        itemIds: ready.map((item) => item.id),
        idempotencyKey,
      });

      setBusy(false);

      if (outcome.status === "error") {
        // Não sabemos se o servidor chegou a gravar: a mesma chave é segura
        // para tentar de novo, porque ele devolve o lote que já existe.
        setError(outcome.message);

        return;
      }

      setBatch(outcome.data);
      onSent(sentUrls);
    })();
  };

  const cancelQueued = () => {
    if (!batch || busy) {
      return;
    }

    setError(null);
    setBusy(true);

    void (async () => {
      const outcome = await cancelBatchAction(batch.id, profileId);

      setBusy(false);

      if (outcome.status === "error") {
        setError(outcome.message);

        return;
      }

      setBatch(outcome.data);
    })();
  };

  const removeOne = (jobUrl: string) => {
    onRemove([jobUrl]);
    setBatch(null);
    setIdempotencyKey(null);
  };

  const templateName = (item: EmailBatchItem) =>
    setup?.templates.find(({ id }) => id === item.templateId)?.name ?? null;

  const balance = batch?.balance ?? null;
  const overBalance = balance !== null && ready.length > balance.remaining;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="batch-review-title"
      onKeyDown={(event) => {
        if (event.key === "Escape" && !busy) {
          onClose();
        }
      }}
      className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/60 p-4"
    >
      <div className="cine-glass my-8 flex w-full max-w-3xl flex-col gap-4 rounded-2xl p-6">
        <header className="flex items-start justify-between gap-4">
          <div className="flex flex-col gap-1">
            <h2 id="batch-review-title" className="text-lg font-semibold">
              Candidatura por email
            </h2>
            <p className="text-xs text-zinc-500 dark:text-zinc-400">
              Envio simulado: nenhuma mensagem sai deste computador. Nada é
              enviado antes do botão de envio, e o simulado não gasta o limite
              do dia.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            className="cursor-pointer rounded-lg border border-zinc-300 px-3 py-1.5 text-sm font-medium transition hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:hover:bg-zinc-900"
          >
            Fechar
          </button>
        </header>

        {setupError && (
          <p role="alert" className="text-sm text-red-600 dark:text-red-400">
            {setupError}
          </p>
        )}

        {noSender && (
          <p className="text-sm text-zinc-700 dark:text-zinc-300">
            Falta o remetente.{" "}
            <Link href="/candidaturas/por-email" className="underline">
              Configure em Candidaturas por email
            </Link>{" "}
            antes de revisar.
          </p>
        )}

        {noTemplate && !noSender && (
          <p className="text-sm text-zinc-700 dark:text-zinc-300">
            Nenhum modelo de mensagem.{" "}
            <Link href="/candidaturas/por-email" className="underline">
              Crie um modelo
            </Link>{" "}
            para revisar.
          </p>
        )}

        {setup !== null && setupReady && !batch && (
          <section aria-labelledby="batch-pick-title" className="flex flex-col gap-3">
            <h3 id="batch-pick-title" className="text-sm font-semibold">
              Escolha o modelo e o currículo
            </h3>
            <label className="flex flex-col gap-1 text-sm">
              Modelo do lote
              <select
                value={templateId ?? ""}
                onChange={(event) => setTemplateId(event.target.value)}
                disabled={busy}
                className="rounded-lg border border-zinc-300 bg-transparent px-3 py-2 dark:border-zinc-700"
              >
                {templateOptions.map(({ id, text }) => (
                  <option key={id} value={id} className="text-zinc-900">
                    {text}
                  </option>
                ))}
              </select>
            </label>
            {fileOptions.length > 0 && (
              <label className="flex flex-col gap-1 text-sm">
                Currículo do lote
                <select
                  value={resumeFileId}
                  onChange={(event) => setResumeFileId(event.target.value)}
                  disabled={busy}
                  className="rounded-lg border border-zinc-300 bg-transparent px-3 py-2 dark:border-zinc-700"
                >
                  <option value="" className="text-zinc-900">
                    O associado a cada modelo
                  </option>
                  {fileOptions.map(({ id, text }) => (
                    <option key={id} value={id} className="text-zinc-900">
                      {text}
                    </option>
                  ))}
                </select>
              </label>
            )}

            <ul className="flex flex-col gap-1.5 text-sm">
              {ads.map((ad) => (
                <li key={ad.jobUrl} className="flex flex-wrap items-center justify-between gap-2">
                  <span className="min-w-0 flex-1 truncate">
                    {ad.company} · {ad.title}
                  </span>
                  {setup.templates.length > 1 && (
                    <AdSelect
                      label={`Modelo para ${ad.company}, ${ad.title}`}
                      value={exceptions[ad.jobUrl]?.templateId}
                      fallback="Modelo do lote"
                      options={templateOptions}
                      disabled={busy}
                      onChange={(chosen) =>
                        setException(ad.jobUrl, { templateId: chosen })
                      }
                    />
                  )}
                  {setup.resumeFiles.length > 1 && (
                    <AdSelect
                      label={`Currículo para ${ad.company}, ${ad.title}`}
                      value={exceptions[ad.jobUrl]?.resumeFileId}
                      fallback="Currículo do lote"
                      options={fileOptions}
                      disabled={busy}
                      onChange={(chosen) =>
                        setException(ad.jobUrl, { resumeFileId: chosen })
                      }
                    />
                  )}
                  <button
                    type="button"
                    onClick={() => onRemove([ad.jobUrl])}
                    aria-label={`Tirar ${ad.company} da seleção`}
                    className="shrink-0 cursor-pointer text-xs underline underline-offset-4"
                  >
                    tirar
                  </button>
                </li>
              ))}
            </ul>

            <button
              type="button"
              onClick={preview}
              disabled={busy || !template || ads.length === 0}
              className="cursor-pointer self-start rounded-lg bg-zinc-900 px-4 py-2 text-sm font-medium text-white transition hover:bg-zinc-700 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900"
            >
              Ver prévia de {ads.length} {ads.length === 1 ? "vaga" : "vagas"}
            </button>
          </section>
        )}

        {batch && (
          <section aria-labelledby="batch-items-title" className="flex flex-col gap-3">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h3 id="batch-items-title" className="text-sm font-semibold">
                {batch.status === "previa" ? "Revisão" : "Andamento"}
              </h3>
              {/* Contador lido por leitor de tela a cada mudança. */}
              <p role="status" aria-live="polite" className="text-xs text-zinc-600 dark:text-zinc-300">
                {batch.status === "previa"
                  ? `${ready.length} ${ready.length === 1 ? "pronta" : "prontas"} · ${blocked.length} bloqueada${blocked.length === 1 ? "" : "s"}`
                  : progressText(items)}
                {balance && ` · saldo de hoje: ${balance.remaining} de ${balance.limit}`}
              </p>
            </div>

            {batch.status === "previa" && blocked.length > 0 && (
              <div className="flex flex-col gap-1 text-sm">
                <p className="font-medium">Não saem (ajuste ou tire da seleção):</p>
                <ul className="flex flex-col gap-1.5">
                  {blocked.map((item) => (
                    <ItemLine
                      key={item.id}
                      item={item}
                      templateName={templateName(item)}
                      onRemove={removeOne}
                    />
                  ))}
                </ul>
              </div>
            )}

            {batch.status === "previa" && ready.length > 0 && (
              <ul className="flex flex-col gap-2">
                {ready.map((item) => (
                  <ReadyItem
                    key={item.id}
                    item={item}
                    templateName={templateName(item)}
                    onRemove={removeOne}
                  />
                ))}
              </ul>
            )}

            {batch.status !== "previa" && (
              <ul className="flex flex-col gap-1.5">
                {items.map((item) => (
                  <ItemLine key={item.id} item={item} onRemove={removeOne} />
                ))}
              </ul>
            )}

            {batch.status === "previa" && overBalance && (
              <p role="alert" className="text-sm text-red-600 dark:text-red-400">
                O saldo de hoje é {balance?.remaining}. Tire{" "}
                {ready.length - (balance?.remaining ?? 0)} da seleção antes de
                enviar.
              </p>
            )}

            {batch.status === "previa" && (
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={confirm}
                  disabled={busy || ready.length === 0 || overBalance}
                  aria-busy={busy}
                  className="cursor-pointer rounded-lg bg-gradient-to-r from-accent to-accent-2 px-4 py-2 text-sm font-medium text-zinc-950 transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  Enviar {ready.length}{" "}
                  {ready.length === 1 ? "candidatura" : "candidaturas"}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setBatch(null);
                    setIdempotencyKey(null);
                  }}
                  disabled={busy}
                  className="cursor-pointer text-sm underline underline-offset-4 disabled:opacity-50"
                >
                  Voltar e trocar modelos
                </button>
              </div>
            )}

            {batch.status === "confirmado" && items.some((i) => i.state === "na_fila") && (
              <button
                type="button"
                onClick={cancelQueued}
                disabled={busy}
                className="cursor-pointer self-start rounded-lg border border-zinc-300 px-4 py-2 text-sm font-medium transition hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:hover:bg-zinc-900"
              >
                Cancelar as que ainda estão na fila
              </button>
            )}

            {(batch.status === "cancelado" || batch.status === "substituido") && (
              <p className="text-sm text-zinc-600 dark:text-zinc-300">
                Esta prévia não vale mais. Feche e escolha as vagas de novo.
              </p>
            )}
          </section>
        )}

        {error && (
          <p role="alert" className="text-sm text-red-600 dark:text-red-400">
            {error}
          </p>
        )}

        {template && !batch && (
          <p className="text-xs text-zinc-500 dark:text-zinc-400">
            A prévia mostra o texto exato de cada vaga antes de qualquer envio.{" "}
            <Link href="/candidaturas/por-email" className="underline">
              Criar ou editar modelos
            </Link>
          </p>
        )}
      </div>
    </div>
  );
}

/** Escolha própria de uma vaga. Vazio segue o lote. */
interface AdChoice {
  templateId?: string;
  resumeFileId?: string;
}

function AdSelect({
  label,
  value,
  fallback,
  options,
  disabled,
  onChange,
}: {
  label: string;
  value: string | undefined;
  fallback: string;
  options: { id: string; text: string }[];
  disabled: boolean;
  onChange: (id: string) => void;
}) {
  return (
    <select
      aria-label={label}
      value={value ?? ""}
      onChange={(event) => onChange(event.target.value)}
      disabled={disabled}
      className="max-w-48 rounded-lg border border-zinc-300 bg-transparent px-2 py-1 text-xs dark:border-zinc-700"
    >
      <option value="" className="text-zinc-900">
        {fallback}
      </option>
      {options.map(({ id, text }) => (
        <option key={id} value={id} className="text-zinc-900">
          {text}
        </option>
      ))}
    </select>
  );
}

function ItemLine({
  item,
  templateName = null,
  onRemove,
}: {
  item: EmailBatchItem;
  templateName?: string | null;
  onRemove: (jobUrl: string) => void;
}) {
  return (
    <li className="flex flex-col gap-0.5 text-sm">
      <span className="flex items-center justify-between gap-2">
        <span className="truncate">
          {item.company} · {item.title}
        </span>
        <span className="shrink-0 text-xs text-zinc-500 dark:text-zinc-400">
          {stateText(item)}
        </span>
      </span>
      {item.blocks.map((block) => (
        <span key={`${block.reason}-${block.detail ?? ""}`} className="text-xs text-amber-700 dark:text-amber-400">
          {blockText(block)}
        </span>
      ))}
      {item.failure && (
        <span className="text-xs text-red-600 dark:text-red-400">{item.failure}</span>
      )}
      {item.state === "bloqueado" && item.subject !== null && (
        <details className="text-xs">
          <summary className="cursor-pointer">Ver como ficaria</summary>
          <MessageLines item={item} templateName={templateName} />
          <MessageBody item={item} />
        </details>
      )}
      {item.state === "bloqueado" && (
        <button
          type="button"
          onClick={() => onRemove(item.jobUrl)}
          className="self-start text-xs underline underline-offset-4"
        >
          tirar da seleção
        </button>
      )}
    </li>
  );
}

function MessageLines({
  item,
  templateName,
}: {
  item: EmailBatchItem;
  templateName: string | null;
}) {
  return (
    <span className="flex flex-col gap-0.5 break-words text-xs text-zinc-600 dark:text-zinc-300">
      {templateName && <span>Modelo: {templateName}</span>}
      <span>
        De:{" "}
        {item.senderAddress
          ? `${item.senderName} <${item.senderAddress}>`
          : "remetente não configurado"}
      </span>
      <span>Para: {item.recipient ?? "sem destinatário"}</span>
      <span>
        Assunto: {item.subject}
        {item.evidence?.requiredSubject && " (exigido pelo anúncio)"}
      </span>
      <span>
        Anexo:{" "}
        {item.resume
          ? `${item.resume.fileName}, versão ${item.resume.version}`
          : "nenhum"}
      </span>
    </span>
  );
}

function MessageBody({ item }: { item: EmailBatchItem }) {
  return (
    <pre className="mt-2 whitespace-pre-wrap font-sans text-zinc-700 dark:text-zinc-200">
      {item.body}
    </pre>
  );
}

/** O que a empresa vai receber, conferível antes do envio. */
function ReadyItem({
  item,
  templateName,
  onRemove,
}: {
  item: EmailBatchItem;
  templateName: string | null;
  onRemove: (jobUrl: string) => void;
}) {
  return (
    <li className="flex flex-col gap-1 rounded-lg border border-zinc-200 p-3 text-sm dark:border-zinc-800">
      <span className="flex items-center justify-between gap-2">
        <span className="font-medium">
          {item.company} · {item.title}
        </span>
        <button
          type="button"
          onClick={() => onRemove(item.jobUrl)}
          aria-label={`Tirar ${item.company} da seleção`}
          className="shrink-0 cursor-pointer text-xs underline underline-offset-4"
        >
          tirar
        </button>
      </span>
      <MessageLines item={item} templateName={templateName} />
      <details className="text-xs">
        <summary className="cursor-pointer">Ver a mensagem completa</summary>
        <MessageBody item={item} />
      </details>
      {item.evidence && (
        <details className="text-xs">
          <summary className="cursor-pointer">Trecho do anúncio</summary>
          <p className="mt-2 text-zinc-700 dark:text-zinc-200">
            “{item.evidence.excerpt}”
          </p>
        </details>
      )}
    </li>
  );
}
