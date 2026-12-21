"use client";

import { useState, useTransition } from "react";
import type { EmailTemplate, ResumeFile } from "@recruit/shared";
import {
  deleteTemplateAction,
  duplicateTemplateAction,
  type ActionResult,
} from "@/features/email-application/actions";
import {
  FeedbackLine,
  type Feedback,
} from "@/features/email-application/components/feedback";
import {
  card,
  primaryButton,
  secondaryButton,
} from "@/features/email-application/components/styles";
import { TemplateEditor } from "@/features/email-application/components/template-editor";
import { LANGUAGE_LABELS } from "@/features/email-application/labels";

export function TemplateList({
  profileId,
  templates,
  files,
}: {
  profileId: string;
  templates: EmailTemplate[];
  files: ResumeFile[];
}) {
  /** Id do modelo aberto, "novo", ou nada aberto. */
  const [editing, setEditing] = useState<string | null>(null);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<Feedback>(null);
  const [pending, startTransition] = useTransition();

  const run = (work: () => Promise<ActionResult>, done: string) =>
    startTransition(async () => {
      const result = await work();

      setConfirmingId(null);
      setFeedback(
        result.status === "error"
          ? { tone: "error", text: result.message }
          : { tone: "ok", text: done },
      );
    });

  const close = () => setEditing(null);
  const fileOf = (id: string | null) => files.find((file) => file.id === id);

  return (
    <section aria-labelledby="modelos" className={card}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="modelos" className="text-lg font-semibold">
          Modelos de mensagem
        </h2>
        {editing !== "novo" && (
          <button
            type="button"
            onClick={() => setEditing("novo")}
            className={primaryButton}
          >
            Novo modelo
          </button>
        )}
      </div>
      <FeedbackLine feedback={feedback} />

      {editing === "novo" && (
        <TemplateEditor
          profileId={profileId}
          template={null}
          files={files}
          onDone={close}
        />
      )}

      {templates.length === 0 && editing !== "novo" && (
        <p className="text-sm text-zinc-500 dark:text-zinc-400">
          Nenhum modelo ainda. Salvar o remetente cria um modelo padrão, que
          você pode editar ou duplicar.
        </p>
      )}

      <ul className="flex flex-col gap-3">
        {templates.map((template) => {
          const file = fileOf(template.resumeFileId);

          return (
            <li key={template.id}>
              {editing === template.id ? (
                <TemplateEditor
                  profileId={profileId}
                  template={template}
                  files={files}
                  onDone={close}
                />
              ) : (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-zinc-200 p-4 dark:border-zinc-800">
                  <div className="flex min-w-0 flex-col gap-0.5">
                    <p className="font-medium break-words">{template.name}</p>
                    <p className="text-sm break-words text-zinc-500 dark:text-zinc-400">
                      {template.role}, {LANGUAGE_LABELS[template.language]}.{" "}
                      {file
                        ? `Anexa ${file.fileName}, versão ${file.version}`
                        : "Sem PDF"}
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      aria-label={`Editar ${template.name}`}
                      onClick={() => setEditing(template.id)}
                      className={secondaryButton}
                    >
                      Editar
                    </button>
                    <button
                      type="button"
                      aria-label={`Duplicar ${template.name}`}
                      disabled={pending}
                      onClick={() =>
                        run(
                          () => duplicateTemplateAction(template.id, profileId),
                          "Modelo duplicado.",
                        )
                      }
                      className={secondaryButton}
                    >
                      Duplicar
                    </button>
                    {confirmingId === template.id ? (
                      <button
                        type="button"
                        aria-label={`Confirmar: apagar ${template.name}`}
                        disabled={pending}
                        autoFocus
                        onBlur={() => setConfirmingId(null)}
                        onClick={() =>
                          run(
                            () => deleteTemplateAction(template.id, profileId),
                            "Modelo apagado.",
                          )
                        }
                        className={`${secondaryButton} text-red-600 dark:text-red-400`}
                      >
                        Apagar mesmo?
                      </button>
                    ) : (
                      <button
                        type="button"
                        aria-label={`Apagar ${template.name}`}
                        onClick={() => setConfirmingId(template.id)}
                        className={secondaryButton}
                      >
                        Apagar
                      </button>
                    )}
                  </div>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
