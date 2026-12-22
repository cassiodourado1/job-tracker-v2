import { z } from 'zod';
import {
  dailyBalanceSchema,
  emailBlockSchema,
  isHeaderSafe,
  MAX_BATCH_ITEMS,
  singleEmailAddressSchema,
} from './email-application';
import { externalUrlSchema } from './job';

/**
 * O que você configura para se candidatar por email: remetente, teto diário,
 * modelos e PDFs. Tudo por perfil, e tudo opcional para o resto do app.
 */

// ---------------------------------------------------------------------------
// Variáveis
// ---------------------------------------------------------------------------

/** Cabem no assunto, que é uma linha curta. */
export const SUBJECT_VARIABLES = [
  'job_title',
  'company',
  'sender_name',
  'contact_info',
] as const;

/** Links só cabem no corpo e na assinatura. */
export const BODY_VARIABLES = [
  ...SUBJECT_VARIABLES,
  'whatsapp_link',
  'linkedin_link',
  'github_link',
  'portfolio',
] as const;

export type EmailVariable = (typeof BODY_VARIABLES)[number];

/** Qualquer `{palavra}`: `{Empresa}` tem de ser acusada, não enviada assim. */
export const EMAIL_VARIABLE_PATTERN = /\{([\p{L}\p{N}_]+)\}/gu;

export function variablesIn(text: string): string[] {
  return [
    ...new Set(
      [...text.matchAll(EMAIL_VARIABLE_PATTERN)].map((match) => match[1]),
    ),
  ];
}

/**
 * Chave que não faz parte de uma variável: `{{company}}`, `{ company }`,
 * `{job-title}`. Nada a trocaria, e a empresa receberia o texto cru.
 */
export function hasStrayBraces(text: string): boolean {
  return /[{}]/.test(text.replace(EMAIL_VARIABLE_PATTERN, ''));
}

function noStrayBraces(text: string, ctx: z.RefinementCtx) {
  if (hasStrayBraces(text)) {
    ctx.addIssue({
      code: 'custom',
      message: 'Há chaves que não formam uma variável. Use só as da lista',
    });
  }
}

function onlyVariables(allowed: readonly string[], where: string) {
  return (text: string, ctx: z.RefinementCtx) => {
    const wrong = variablesIn(text).filter((name) => !allowed.includes(name));

    if (wrong.length > 0) {
      ctx.addIssue({
        code: 'custom',
        message: `Variável que não existe ${where}: ${wrong
          .map((name) => `{${name}}`)
          .join(', ')}`,
      });
    }
  };
}

export const templateSubjectSchema = z
  .string()
  .trim()
  .min(1, 'Informe o assunto')
  .max(200, 'Máximo de 200 caracteres')
  .refine(isHeaderSafe, 'O assunto não pode ter quebra de linha')
  .superRefine(onlyVariables(SUBJECT_VARIABLES, 'no assunto'))
  .superRefine(noStrayBraces);

export const templateBodySchema = z
  .string()
  .trim()
  .min(1, 'Escreva a mensagem')
  .max(8000, 'Máximo de 8.000 caracteres')
  .superRefine(onlyVariables(BODY_VARIABLES, 'na mensagem'))
  .superRefine(noStrayBraces);

// ---------------------------------------------------------------------------
// Remetente
// ---------------------------------------------------------------------------

/**
 * Teto do teto. O Gmail pessoal aceita bem mais, mas candidatura revisada uma
 * a uma não chega a isto, e o número baixo limita o estrago de um engano.
 */
export const MAX_DAILY_LIMIT = 50;

export const emailSettingsSchema = z.object({
  senderName: z
    .string()
    .trim()
    .min(1, 'Informe o nome de quem envia')
    .max(80, 'Máximo de 80 caracteres')
    .refine(isHeaderSafe, 'O nome não pode ter quebra de linha'),
  senderAddress: singleEmailAddressSchema,
  signature: z
    .string()
    .trim()
    .max(1000, 'Máximo de 1.000 caracteres')
    .superRefine(onlyVariables(BODY_VARIABLES, 'na assinatura')),
  dailyLimit: z
    .number({ error: 'Informe um número' })
    .int('Use um número inteiro')
    .min(1, 'O mínimo é 1')
    .max(MAX_DAILY_LIMIT, `O máximo é ${MAX_DAILY_LIMIT}`),
});

export type EmailSettings = z.infer<typeof emailSettingsSchema>;

export const saveEmailSettingsSchema = z.strictObject({
  profileId: z.string().min(1),
  ...emailSettingsSchema.shape,
  // Só ao salvar: a leitura aceita o que já estava gravado, para a tela abrir
  // e você poder corrigir. A montagem da mensagem bloqueia do mesmo jeito.
  signature: emailSettingsSchema.shape.signature.superRefine(noStrayBraces),
});

export type SaveEmailSettingsInput = z.infer<typeof saveEmailSettingsSchema>;

// ---------------------------------------------------------------------------
// PDF
// ---------------------------------------------------------------------------

export const MAX_RESUME_FILE_BYTES = 5 * 1024 * 1024;

/** O arquivo, sem os bytes. */
export const resumeFileSchema = z.object({
  id: z.string(),
  version: z.number().int().positive(),
  fileName: z.string(),
  sizeBytes: z.number().int().positive(),
  sha256: z.string(),
  createdAt: z.iso.datetime(),
});

export type ResumeFile = z.infer<typeof resumeFileSchema>;

/**
 * Em base64 dentro do JSON, e não multipart: a API só aceita escrita em JSON,
 * e essa é uma das barreiras do §2.
 */
export const uploadResumeFileSchema = z.strictObject({
  profileId: z.string().min(1),
  /** A empresa vê este nome no anexo. */
  fileName: z
    .string()
    .trim()
    .max(120, 'O nome do arquivo passa de 120 caracteres')
    .regex(/^[^/\\:*?"<>|]+\.pdf$/i, 'Envie um arquivo .pdf')
    .refine(isHeaderSafe, 'O nome do arquivo tem caracteres inválidos'),
  contentBase64: z
    .string()
    .min(1, 'O arquivo está vazio')
    .max(Math.ceil(MAX_RESUME_FILE_BYTES / 3) * 4, 'O PDF passa de 5 MB'),
});

export type UploadResumeFileInput = z.infer<typeof uploadResumeFileSchema>;

// ---------------------------------------------------------------------------
// Modelos
// ---------------------------------------------------------------------------

export const templateLanguageSchema = z.enum(['pt', 'en', 'es']);

export type TemplateLanguage = z.infer<typeof templateLanguageSchema>;

/**
 * Texto com que se começa: o modelo criado junto com o remetente e o
 * formulário de modelo novo. Só usa o que toda vaga elegível tem, então não
 * bloqueia por falta de link no perfil, e não afirma experiência nenhuma.
 */
export const STARTER_TEXT: Record<
  TemplateLanguage,
  { subject: string; body: string }
> = {
  pt: {
    subject: 'Candidatura para {job_title}: {sender_name}',
    body: `Olá, equipe {company}.

Tenho interesse na vaga de {job_title} e envio meu currículo em anexo.

Fico à disposição para conversar.`,
  },
  en: {
    subject: 'Application for {job_title}: {sender_name}',
    body: `Hello, {company} team.

I am interested in the {job_title} position. My resume is attached.

I am available to talk at your convenience.`,
  },
  es: {
    subject: 'Candidatura para {job_title}: {sender_name}',
    body: `Hola, equipo de {company}.

Me interesa la vacante de {job_title} y adjunto mi currículum.

Quedo a disposición para conversar.`,
  },
};

const templateFields = {
  name: z
    .string()
    .trim()
    .min(1, 'Dê um nome ao modelo')
    .max(80, 'Máximo de 80 caracteres'),
  role: z
    .string()
    .trim()
    .min(1, 'Informe a função')
    .max(80, 'Máximo de 80 caracteres'),
  language: templateLanguageSchema,
  subject: templateSubjectSchema,
  body: templateBodySchema,
  /** Nulo enquanto você não escolhe: dá para salvar o texto antes do PDF. */
  resumeFileId: z.string().min(1).nullable(),
};

export const emailTemplateSchema = z.object({
  id: z.string(),
  ...templateFields,
  // Modelo gravado antes de uma regra nova tem de abrir para ser corrigido.
  subject: z.string(),
  body: z.string(),
  updatedAt: z.iso.datetime(),
});

export type EmailTemplate = z.infer<typeof emailTemplateSchema>;

export const saveEmailTemplateSchema = z.strictObject({
  profileId: z.string().min(1),
  ...templateFields,
});

export type SaveEmailTemplateInput = z.infer<typeof saveEmailTemplateSchema>;

/** Para as rotas em que só falta dizer de quem é. */
export const profileScopeSchema = z.strictObject({
  profileId: z.string().min(1),
});

export type ProfileScope = z.infer<typeof profileScopeSchema>;

/** Ver o modelo preenchido com uma vaga de exemplo, sem salvar. */
export const previewTemplateSchema = z.strictObject({
  profileId: z.string().min(1),
  role: templateFields.role,
  subject: templateFields.subject,
  body: templateFields.body,
  resumeFileId: templateFields.resumeFileId,
});

export type PreviewTemplateInput = z.infer<typeof previewTemplateSchema>;

export const templatePreviewSchema = z.object({
  /** "Nome <endereço>", ou nulo sem remetente configurado. */
  from: z.string().nullable(),
  subject: z.string(),
  body: z.string(),
  resumeFileName: z.string().nullable(),
  /** O que impediria o envio de sair assim. */
  blocks: z.array(emailBlockSchema),
});

export type TemplatePreview = z.infer<typeof templatePreviewSchema>;

/**
 * Como o lote sai DESTE backend. A tela tem de dizer a verdade: com o Gmail
 * ligado, "envio simulado" fixo faria a pessoa confirmar achando que nada sai.
 * `gmail_incompleto` é a flag ligada sem todas as credenciais: o envio falha
 * fechado e a vaga fica na fila, nunca cai no simulador.
 */
export const emailTransportModeSchema = z.enum([
  'simulado',
  'gmail',
  'gmail_incompleto',
]);

export type EmailTransportMode = z.infer<typeof emailTransportModeSchema>;

/** Tudo que a tela de configuração mostra. */
export const emailSetupSchema = z.object({
  settings: emailSettingsSchema.nullable(),
  balance: dailyBalanceSchema,
  templates: z.array(emailTemplateSchema),
  resumeFiles: z.array(resumeFileSchema),
  // Opcional só para não quebrar um backend antigo na mesma máquina; o
  // backend atual sempre manda. Ausente, a tela trata como simulado.
  transportMode: emailTransportModeSchema.optional(),
});

export type EmailSetup = z.infer<typeof emailSetupSchema>;

// ---------------------------------------------------------------------------
// Prévia do lote
// ---------------------------------------------------------------------------

/**
 * O que você mudou numa vaga em relação ao modelo. Texto de modelo, com
 * variáveis: a troca passa pela mesma montagem e pelas mesmas travas.
 */
export const emailAdjustmentsSchema = z.strictObject({
  subject: templateSubjectSchema.optional(),
  body: templateBodySchema.optional(),
  resumeFileId: z.string().min(1).optional(),
  /** Você conferiu que não é a mesma vaga de empresa e título iguais. */
  acceptSimilar: z.boolean().optional(),
});

export type EmailAdjustments = z.infer<typeof emailAdjustmentsSchema>;

/**
 * Só o link e as escolhas. Empresa, cargo e destinatário NÃO vêm da tela: o
 * servidor os lê do anúncio (§5, "nunca confiar no frontend").
 */
export const previewEmailBatchSchema = z.strictObject({
  profileId: z.string().min(1),
  items: z
    .array(
      z.strictObject({
        jobUrl: externalUrlSchema,
        templateId: z.string().min(1),
        adjustments: emailAdjustmentsSchema.default({}),
      }),
    )
    .min(1, 'Marque ao menos uma vaga')
    .max(MAX_BATCH_ITEMS, `O máximo é ${MAX_BATCH_ITEMS} vagas por lote`),
});

export type PreviewEmailBatchInput = z.infer<typeof previewEmailBatchSchema>;
