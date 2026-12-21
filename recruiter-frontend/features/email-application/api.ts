import "server-only";
import {
  emailSettingsSchema,
  emailSetupSchema,
  emailTemplateSchema,
  resumeFileSchema,
  templatePreviewSchema,
} from "@recruit/shared";
import type {
  EmailSettings,
  EmailSetup,
  EmailTemplate,
  PreviewTemplateInput,
  ResumeFile,
  SaveEmailSettingsInput,
  SaveEmailTemplateInput,
  TemplatePreview,
  UploadResumeFileInput,
} from "@recruit/shared";
import { ApiError } from "@/features/profile/api";
import { env } from "@/lib/env";

const BASE = "/email-application";

function call(path: string, init?: RequestInit): Promise<Response> {
  return fetch(`${env.API_URL}${BASE}${path}`, {
    ...init,
    headers: { "Content-Type": "application/json", ...init?.headers },
    cache: "no-store",
  });
}

async function request(path: string, init?: RequestInit): Promise<unknown> {
  const response = await call(path, init);
  const body: unknown = await response.json().catch(() => null);

  if (!response.ok) {
    const detail = body as {
      message?: string;
      issues?: { field: string; message: string }[];
    } | null;

    throw new ApiError(
      detail?.message ?? `Falha na requisição (${response.status})`,
      response.status,
      detail?.issues,
    );
  }

  return body;
}

const owner = (profileId: string) =>
  `profileId=${encodeURIComponent(profileId)}`;

const path = (id: string) => encodeURIComponent(id);

export async function getEmailSetup(profileId: string): Promise<EmailSetup> {
  return emailSetupSchema.parse(await request(`/setup?${owner(profileId)}`));
}

export async function saveEmailSettings(
  input: SaveEmailSettingsInput,
): Promise<EmailSettings> {
  return emailSettingsSchema.parse(
    await request("/settings", { method: "PUT", body: JSON.stringify(input) }),
  );
}

/** Sem `id` cria; com `id` altera. */
export async function saveEmailTemplate(
  id: string | null,
  input: SaveEmailTemplateInput,
): Promise<EmailTemplate> {
  return emailTemplateSchema.parse(
    await request(id ? `/templates/${path(id)}` : "/templates", {
      method: id ? "PATCH" : "POST",
      body: JSON.stringify(input),
    }),
  );
}

export async function duplicateEmailTemplate(
  id: string,
  profileId: string,
): Promise<EmailTemplate> {
  return emailTemplateSchema.parse(
    await request(`/templates/${path(id)}/duplicate`, {
      method: "POST",
      body: JSON.stringify({ profileId }),
    }),
  );
}

export async function deleteEmailTemplate(
  id: string,
  profileId: string,
): Promise<void> {
  await request(`/templates/${path(id)}?${owner(profileId)}`, {
    method: "DELETE",
  });
}

export async function previewEmailTemplate(
  input: PreviewTemplateInput,
): Promise<TemplatePreview> {
  return templatePreviewSchema.parse(
    await request("/templates/preview", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  );
}

export async function uploadResumeFile(
  input: UploadResumeFileInput,
): Promise<ResumeFile> {
  return resumeFileSchema.parse(
    await request("/resume-files", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  );
}

/** Os bytes guardados, ou `null` quando o PDF não é deste perfil. */
export async function getResumeFileContent(
  id: string,
  profileId: string,
): Promise<ArrayBuffer | null> {
  const response = await call(
    `/resume-files/${path(id)}/content?${owner(profileId)}`,
  );

  return response.ok ? response.arrayBuffer() : null;
}
