"use client";

import { useRef } from "react";
import type { EmailVariable } from "@recruit/shared";
import { Field } from "@/components/field";
import { VARIABLE_LABELS } from "@/features/email-application/labels";

/**
 * Campo de texto com um botão por variável, que a insere onde está o cursor.
 * Quem escreve o modelo não precisa decorar nem digitar `{job_title}`.
 */
export function VariableField({
  label,
  value,
  onValueChange,
  variables,
  error,
  multiline,
}: {
  label: string;
  value: string;
  onValueChange: (value: string) => void;
  variables: readonly EmailVariable[];
  error?: string;
  multiline?: boolean;
}) {
  const wrapper = useRef<HTMLDivElement>(null);
  /** Campo nunca focado não tem cursor escolhido: a variável vai para o fim. */
  const visited = useRef(false);

  const control = () =>
    wrapper.current?.querySelector<HTMLInputElement | HTMLTextAreaElement>(
      "input, textarea",
    ) ?? null;

  const insert = (name: EmailVariable) => {
    const field = control();
    const token = `{${name}}`;
    const cursor = visited.current ? field : null;
    const from = cursor?.selectionStart ?? value.length;
    const to = cursor?.selectionEnd ?? from;

    onValueChange(value.slice(0, from) + token + value.slice(to));
    visited.current = true;

    // Depois do render, que joga o cursor para o fim do texto.
    requestAnimationFrame(() => {
      field?.focus();
      field?.setSelectionRange(from + token.length, from + token.length);
    });
  };

  return (
    <div ref={wrapper} className="flex flex-col gap-2">
      <div
        onFocus={() => {
          visited.current = true;
        }}
      >
        <Field
          label={label}
          multiline={multiline}
          value={value}
          onValueChange={onValueChange}
          error={error}
        />
      </div>
      <div
        role="group"
        aria-label={`Inserir variável em ${label}`}
        className="flex flex-wrap gap-1.5"
      >
        {variables.map((name) => (
          <button
            key={name}
            type="button"
            title={`{${name}}`}
            onClick={() => insert(name)}
            className="cursor-pointer rounded-full border border-zinc-300 px-2.5 py-1 text-xs transition hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-900"
          >
            + {VARIABLE_LABELS[name]}
          </button>
        ))}
      </div>
    </div>
  );
}
