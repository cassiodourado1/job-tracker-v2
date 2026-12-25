"use client";

import { useState, useTransition } from "react";
import { BODY_VARIABLES, MAX_DAILY_LIMIT } from "@recruit/shared";
import type {
  DailyBalance,
  EmailSettings,
  EmailTransportMode,
} from "@recruit/shared";
import { Field } from "@/components/field";
import { saveSettingsAction } from "@/features/email-application/actions";
import {
  FeedbackLine,
  type Feedback,
} from "@/features/email-application/components/feedback";
import {
  card,
  primaryButton,
} from "@/features/email-application/components/styles";
import { VariableField } from "@/features/email-application/components/variable-field";
import { transportModeText } from "@/features/email-application/labels";

export function SettingsForm({
  profileId,
  profileName,
  settings,
  balance,
  transportMode,
}: {
  profileId: string;
  profileName: string;
  settings: EmailSettings | null;
  balance: DailyBalance;
  transportMode?: EmailTransportMode;
}) {
  const [senderName, setSenderName] = useState(
    settings?.senderName ?? profileName,
  );
  const [senderAddress, setSenderAddress] = useState(
    settings?.senderAddress ?? "",
  );
  const [signature, setSignature] = useState(
    settings?.signature ?? "{sender_name}\n{contact_info}",
  );
  const [dailyLimit, setDailyLimit] = useState(
    String(settings?.dailyLimit ?? 10),
  );
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [feedback, setFeedback] = useState<Feedback>(null);
  const [pending, startTransition] = useTransition();

  const save = () =>
    startTransition(async () => {
      const result = await saveSettingsAction({
        profileId,
        senderName,
        senderAddress: senderAddress.trim(),
        signature,
        // Vazio vira NaN, que o contrato recusa; `Number("")` seria zero.
        dailyLimit: dailyLimit.trim() === "" ? NaN : Number(dailyLimit),
      });

      setErrors(
        result.status === "error" ? (result.fieldErrors ?? {}) : {},
      );
      setFeedback(
        result.status === "error"
          ? { tone: "error", text: result.message }
          : { tone: "ok", text: "Remetente salvo." },
      );
    });

  return (
    <section
      data-tour="remetente"
      aria-labelledby="remetente"
      className={card}
    >
      <div className="flex flex-col gap-1">
        <h2 id="remetente" className="text-lg font-semibold">
          Remetente
        </h2>
        <p className="text-sm text-zinc-500 dark:text-zinc-400">
          {settings
            ? `Saldo de hoje: ${balance.remaining} de ${balance.limit}. ${transportModeText(transportMode)}`
            : "Nenhuma conta é conectada aqui. Estes dados só montam a mensagem."}
        </p>
      </div>

      <form action={save} className="flex flex-col gap-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            label="Nome"
            value={senderName}
            onValueChange={setSenderName}
            error={errors.senderName}
          />
          <Field
            label="Email"
            type="email"
            value={senderAddress}
            onValueChange={setSenderAddress}
            error={errors.senderAddress}
          />
        </div>
        <VariableField
          label="Assinatura"
          variables={BODY_VARIABLES}
          multiline
          value={signature}
          onValueChange={setSignature}
          error={errors.signature}
        />
        <Field
          label={`Máximo de emails por dia (1 a ${MAX_DAILY_LIMIT})`}
          type="number"
          value={dailyLimit}
          onValueChange={setDailyLimit}
          error={errors.dailyLimit}
        />
        <div className="flex flex-wrap items-center gap-3">
          <button type="submit" disabled={pending} className={primaryButton}>
            {pending ? "Salvando…" : "Salvar remetente"}
          </button>
          <FeedbackLine feedback={feedback} />
        </div>
      </form>
    </section>
  );
}
