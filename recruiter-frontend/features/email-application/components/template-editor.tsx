"use client";

import { useState, useTransition } from "react";
import {
  BODY_VARIABLES,
  STARTER_TEXT,
  SUBJECT_VARIABLES,
  templateLanguageSchema,
} from "@recruit/shared";
import type {
  EmailTemplate,
  ResumeFile,
  TemplateLanguage,
  TemplatePreview,
} from "@recruit/shared";
import { Field } from "@/components/field";
import {
  previewTemplateAction,
  saveTemplateAction,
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
import { VariableField } from "@/features/email-application/components/variable-field";
import { blockText, LANGUAGE_LABELS } from "@/features/email-application/labels";

/** Criar e editar são o mesmo formulário; `template` nulo é modelo novo. */
export function TemplateEditor({
  profileId,
  template,
  files,
  onDone,
}: {
  profileId: string;
  template: EmailTemplate | null;
  files: ResumeFile[];
  onDone: () => void;
}) {
  const [draft, setDraft] = useState({
    name: template?.name ?? "",
    role: template?.role ?? "",
    language: template?.language ?? ("pt" as TemplateLanguage),
    subject: template?.subject ?? STARTER_TEXT.pt.subject,
    body: template?.body ?? STARTER_TEXT.pt.body,
    resumeFileId: template?.resumeFileId ?? files[0]?.id ?? "",
  });
  const [preview, setPreview] = useState<TemplatePreview | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [feedback, setFeedback] = useState<Feedback>(null);
  const [pending, startTransition] = useTransition();

  // A prévia some ao editar: mostrada ao lado de um texto mais novo, ela
  // afirmaria uma mensagem que não é mais a que sairia.
  const set = (field: keyof typeof draft) => (value: string) => {
    setDraft((current) => ({ ...current, [field]: value }));
    setPreview(null);
  };

  /** O texto inicial acompanha o idioma; o que você já escreveu fica. */
  const setLanguage = (value: string) => {
    const language = templateLanguageSchema.parse(value);

    setDraft((current) => {
      const from = STARTER_TEXT[current.language];
      const to = STARTER_TEXT[language];

      return {
        ...current,
        language,
        subject: current.subject === from.subject ? to.subject : current.subject,
        body: current.body === from.body ? to.body : current.body,
      };
    });
    setPreview(null);
  };

  const fail = (result: {
    message: string;
    fieldErrors?: Record<string, string>;
  }) => {
    setErrors(result.fieldErrors ?? {});
    setFeedback({ tone: "error", text: result.message });
  };

  const resumeFileId = draft.resumeFileId || null;

  const save = () =>
    startTransition(async () => {
      const result = await saveTemplateAction(template?.id ?? null, {
        profileId,
        ...draft,
        resumeFileId,
      });

      if (result.status === "error") {
        fail(result);
      } else {
        onDone();
      }
    });

  const showPreview = () =>
    startTransition(async () => {
      const result = await previewTemplateAction({
        profileId,
        role: draft.role,
        subject: draft.subject,
        body: draft.body,
        resumeFileId,
      });

      if (result.status === "error") {
        setPreview(null);
        fail(result);
      } else {
        setErrors({});
        setFeedback(null);
        setPreview(result.data);
      }
    });

  return (
    <form action={save} className={card}>
      <h3 className="text-base font-semibold">
        {template ? "Editar modelo" : "Novo modelo"}
      </h3>
      <div className="grid gap-4 sm:grid-cols-3">
        <Field
          label="Nome do modelo"
          value={draft.name}
          onValueChange={set("name")}
          error={errors.name}
        />
        <Field
          label="Função"
          value={draft.role}
          onValueChange={set("role")}
          error={errors.role}
        />
        <Field
          label="Idioma"
          value={draft.language}
          onValueChange={setLanguage}
          error={errors.language}
        >
          {templateLanguageSchema.options.map((language) => (
            <option key={language} value={language}>
              {LANGUAGE_LABELS[language]}
            </option>
          ))}
        </Field>
      </div>
      <VariableField
        label="Assunto"
        variables={SUBJECT_VARIABLES}
        value={draft.subject}
        onValueChange={set("subject")}
        error={errors.subject}
      />
      <VariableField
        label="Mensagem"
        variables={BODY_VARIABLES}
        multiline
        value={draft.body}
        onValueChange={set("body")}
        error={errors.body}
      />
      <p className="text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
        As variáveis são trocadas pelos dados de cada vaga e do seu perfil. Os
        contatos e links vêm da tela Currículo. Se faltar um valor, a
        candidatura fica bloqueada em vez de sair incompleta. Quando o anúncio
        exige um assunto, ele substitui o do modelo.
      </p>
      <Field
        label="PDF anexado"
        value={draft.resumeFileId}
        onValueChange={set("resumeFileId")}
        error={errors.resumeFileId}
      >
        <option value="">Nenhum ainda</option>
        {files.map((file) => (
          <option key={file.id} value={file.id}>
            {file.fileName} (versão {file.version})
          </option>
        ))}
      </Field>

      <div className="flex flex-wrap items-center gap-2">
        <button type="submit" disabled={pending} className={primaryButton}>
          Salvar modelo
        </button>
        <button
          type="button"
          onClick={showPreview}
          disabled={pending}
          className={secondaryButton}
        >
          Ver com vaga de exemplo
        </button>
        <button type="button" onClick={onDone} className={secondaryButton}>
          Cancelar
        </button>
        <FeedbackLine feedback={feedback} />
      </div>

      {preview && <PreviewCard preview={preview} />}
    </form>
  );
}

function PreviewCard({ preview }: { preview: TemplatePreview }) {
  return (
    <section
      aria-label="Prévia da mensagem"
      className="flex flex-col gap-3 rounded-xl border border-dashed border-zinc-300 p-4 text-sm dark:border-zinc-700"
    >
      <dl className="grid grid-cols-[5rem_1fr] gap-x-3 gap-y-1">
        <dt className="text-zinc-500 dark:text-zinc-400">De</dt>
        <dd className="break-words">{preview.from ?? "Não configurado"}</dd>
        <dt className="text-zinc-500 dark:text-zinc-400">Assunto</dt>
        <dd className="break-words">{preview.subject}</dd>
        <dt className="text-zinc-500 dark:text-zinc-400">Anexo</dt>
        <dd className="break-all">{preview.resumeFileName ?? "Nenhum"}</dd>
      </dl>
      <p className="whitespace-pre-wrap break-words border-t border-zinc-200 pt-3 dark:border-zinc-800">
        {preview.body}
      </p>
      {preview.blocks.length > 0 && (
        <div className="text-amber-700 dark:text-amber-400">
          <p className="font-medium">Do jeito que está, não poderia sair:</p>
          <ul className="list-disc pl-5">
            {preview.blocks.map((block) => (
              <li key={`${block.reason}-${block.detail}`}>
                {blockText(block)}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
