"use server";

import { revalidatePath } from "next/cache";
import {
  confirmEmailBatchSchema,
  MAX_RESUME_FILE_BYTES,
  previewEmailBatchSchema,
  previewTemplateSchema,
  saveEmailSettingsSchema,
  saveEmailTemplateSchema,
  uploadResumeFileSchema,
} from "@recruit/shared";
import type {
  ConfirmEmailBatchInput,
  EmailBatch,
  EmailSetup,
  PreviewEmailBatchInput,
  PreviewTemplateInput,
  SaveEmailSettingsInput,
  SaveEmailTemplateInput,
  TemplatePreview,
} from "@recruit/shared";
import type { ZodType } from "zod";
import { ApiError } from "@/features/profile/api";
import {
  cancelEmailBatch,
  confirmEmailBatch,
  deleteEmailTemplate,
  duplicateEmailTemplate,
  getEmailBatch,
  getEmailSetup,
  previewEmailBatch,
  previewEmailTemplate,
  saveEmailSettings,
  saveEmailTemplate,
  uploadResumeFile,
} from "@/features/email-application/api";

export type ActionResult<T = undefined> =
  | { status: "ok"; data: T }
  | { status: "error"; message: string; fieldErrors?: Record<string, string> };

const PAGE = "/candidaturas/por-email";

/**
 * Valida aqui e o Nest valida de novo: esta Server Action é um endpoint HTTP
 * como qualquer outro, e ele não tem como saber que a chamada veio daqui.
 */
async function run<I, T>(
  schema: ZodType<I>,
  input: unknown,
  work: (valid: I) => Promise<T>,
): Promise<ActionResult<T>> {
  const parsed = schema.safeParse(input);

  if (!parsed.success) {
    return {
      status: "error",
      message: "Confira os campos.",
      fieldErrors: byField(
        parsed.error.issues.map((issue) => ({
          field: issue.path.join("."),
          message: issue.message,
        })),
      ),
    };
  }

  return attempt(() => work(parsed.data));
}

async function attempt<T>(work: () => Promise<T>): Promise<ActionResult<T>> {
  try {
    return { status: "ok", data: await work() };
  } catch (error) {
    if (error instanceof ApiError) {
      return {
        status: "error",
        message: error.message,
        fieldErrors: error.issues && byField(error.issues),
      };
    }

    return {
      status: "error",
      message: "Não foi possível falar com a API. Ela está no ar?",
    };
  }
}

function byField(
  issues: { field: string; message: string }[],
): Record<string, string> {
  const errors: Record<string, string> = {};

  for (const issue of issues) {
    errors[issue.field] ??= issue.message;
  }

  return errors;
}

export async function saveSettingsAction(
  input: SaveEmailSettingsInput,
): Promise<ActionResult> {
  return run(saveEmailSettingsSchema, input, async (valid) => {
    await saveEmailSettings(valid);
    revalidatePath(PAGE);

    return undefined;
  });
}

export async function saveTemplateAction(
  id: string | null,
  input: SaveEmailTemplateInput,
): Promise<ActionResult> {
  return run(saveEmailTemplateSchema, input, async (valid) => {
    await saveEmailTemplate(id, valid);
    revalidatePath(PAGE);

    return undefined;
  });
}

export async function duplicateTemplateAction(
  id: string,
  profileId: string,
): Promise<ActionResult> {
  return attempt(async () => {
    await duplicateEmailTemplate(id, profileId);
    revalidatePath(PAGE);

    return undefined;
  });
}

export async function deleteTemplateAction(
  id: string,
  profileId: string,
): Promise<ActionResult> {
  return attempt(async () => {
    await deleteEmailTemplate(id, profileId);
    revalidatePath(PAGE);

    return undefined;
  });
}

export async function previewTemplateAction(
  input: PreviewTemplateInput,
): Promise<ActionResult<TemplatePreview>> {
  return run(previewTemplateSchema, input, previewEmailTemplate);
}

export async function uploadResumeFileAction(
  profileId: string,
  formData: FormData,
): Promise<ActionResult<string>> {
  const file = formData.get("file");

  if (!(file instanceof File) || file.size === 0) {
    return { status: "error", message: "Escolha o PDF do currículo." };
  }

  // Antes de ler: um arquivo enorme viraria base64 na memória só para cair.
  if (file.size > MAX_RESUME_FILE_BYTES) {
    return { status: "error", message: "O PDF passa de 5 MB." };
  }

  const result = await run(
    uploadResumeFileSchema,
    {
      profileId,
      fileName: file.name,
      contentBase64: Buffer.from(await file.arrayBuffer()).toString("base64"),
    },
    async (valid) => {
      const saved = await uploadResumeFile(valid);
      revalidatePath(PAGE);

      return `${saved.fileName}, versão ${saved.version}`;
    },
  );

  // O formulário tem um campo só: o motivo vale mais que "confira os campos".
  return result.status === "error" && result.fieldErrors
    ? {
        status: "error",
        message: Object.values(result.fieldErrors)[0] ?? result.message,
      }
    : result;
}

/** Modelos e remetente para a revisão de um lote. Só leitura. */
export async function loadEmailSetupAction(
  profileId: string,
): Promise<ActionResult<EmailSetup>> {
  return attempt(() => getEmailSetup(profileId));
}

export async function previewBatchAction(
  input: PreviewEmailBatchInput,
): Promise<ActionResult<EmailBatch>> {
  return run(previewEmailBatchSchema, input, previewEmailBatch);
}

/**
 * Confirma o lote revisado. A chave de idempotência vem da tela: repetir o
 * clique manda a mesma, e o servidor devolve o lote que já está na fila.
 */
export async function confirmBatchAction(
  batchId: string,
  input: ConfirmEmailBatchInput,
): Promise<ActionResult<EmailBatch>> {
  return run(confirmEmailBatchSchema, input, (valid) =>
    confirmEmailBatch(batchId, valid),
  );
}

export async function cancelBatchAction(
  batchId: string,
  profileId: string,
): Promise<ActionResult<EmailBatch>> {
  return attempt(() => cancelEmailBatch(batchId, profileId));
}

export async function getBatchAction(
  batchId: string,
  profileId: string,
): Promise<ActionResult<EmailBatch>> {
  return attempt(() => getEmailBatch(batchId, profileId));
}
