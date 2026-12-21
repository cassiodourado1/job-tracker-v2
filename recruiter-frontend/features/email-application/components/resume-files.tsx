"use client";

import { useRef, useState, useTransition } from "react";
import type { ResumeFile } from "@recruit/shared";
import { uploadResumeFileAction } from "@/features/email-application/actions";
import {
  FeedbackLine,
  type Feedback,
} from "@/features/email-application/components/feedback";
import {
  card,
  primaryButton,
} from "@/features/email-application/components/styles";

export function ResumeFiles({
  profileId,
  files,
}: {
  profileId: string;
  files: ResumeFile[];
}) {
  const formRef = useRef<HTMLFormElement>(null);
  const [feedback, setFeedback] = useState<Feedback>(null);
  const [pending, startTransition] = useTransition();

  const upload = (formData: FormData) =>
    startTransition(async () => {
      const result = await uploadResumeFileAction(profileId, formData);

      if (result.status === "ok") {
        formRef.current?.reset();
      }

      setFeedback(
        result.status === "error"
          ? { tone: "error", text: result.message }
          : { tone: "ok", text: `Guardado: ${result.data}.` },
      );
    });

  return (
    <section aria-labelledby="pdfs" className={card}>
      <div className="flex flex-col gap-1">
        <h2 id="pdfs" className="text-lg font-semibold">
          Currículos em PDF
        </h2>
        <p className="text-sm text-zinc-500 dark:text-zinc-400">
          O arquivo vai anexado exatamente como está, com este nome. Cada
          arquivo novo vira uma versão, e as anteriores continuam guardadas.
        </p>
      </div>

      {files.length > 0 && (
        <ul className="flex flex-col gap-2 text-sm">
          {files.map((file) => (
            <li key={file.id} className="flex flex-wrap items-center gap-x-3">
              <a
                href={`/candidaturas/por-email/pdf/${encodeURIComponent(file.id)}`}
                target="_blank"
                rel="noopener noreferrer"
                className="break-all underline underline-offset-2"
              >
                {file.fileName}
              </a>
              <span className="text-zinc-500 dark:text-zinc-400">
                versão {file.version}, {Math.ceil(file.sizeBytes / 1024)} KB,{" "}
                {new Date(file.createdAt).toLocaleDateString("pt-BR", {
                  timeZone: "America/Sao_Paulo",
                })}
              </span>
            </li>
          ))}
        </ul>
      )}

      <form
        ref={formRef}
        action={upload}
        className="flex flex-wrap items-center gap-2"
      >
        <input
          type="file"
          name="file"
          aria-label="PDF do currículo"
          accept=".pdf,application/pdf"
          required
          className="flex-1 cursor-pointer rounded-lg border border-zinc-300 px-3 py-2 text-sm file:mr-3 file:cursor-pointer file:rounded file:border-0 file:bg-zinc-100 file:px-3 file:py-1 file:text-sm dark:border-zinc-700 dark:file:bg-zinc-800 dark:file:text-zinc-100"
        />
        <button type="submit" disabled={pending} className={primaryButton}>
          {pending ? "Enviando…" : "Guardar PDF"}
        </button>
      </form>
      <FeedbackLine feedback={feedback} />
    </section>
  );
}
