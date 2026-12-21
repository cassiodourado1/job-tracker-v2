import { z } from 'zod';
import { externalUrlSchema } from './job';

/**
 * Candidatura por email nas vagas que VOCÊ marcou. Plano em
 * `docs/candidatura-por-email.md`.
 *
 * Nada aqui escolhe vaga, e nada sai sem duas coisas: um anúncio que peça
 * candidatura por email e a sua confirmação do lote, já revisado.
 */

// ---------------------------------------------------------------------------
// Estados
// ---------------------------------------------------------------------------

/** Estado de um item do lote. Espelha o enum EmailItemState do Prisma. */
export const emailItemStateSchema = z.enum([
  'bloqueado',
  'pronto',
  'na_fila',
  'enviando',
  'aceito',
  'recusado',
  'incerto',
  'cancelado',
]);

export type EmailItemState = z.infer<typeof emailItemStateSchema>;

/**
 * As únicas mudanças de estado que existem.
 *
 * Duas ausências são a regra, não esquecimento: de `enviando` não se cancela
 * (a mensagem pode já ter saído) e de `incerto` não se volta para a fila
 * (reenviar sem saber é como se manda a mesma candidatura duas vezes).
 */
export const EMAIL_ITEM_TRANSITIONS: Record<
  EmailItemState,
  readonly EmailItemState[]
> = {
  bloqueado: ['cancelado'],
  pronto: ['na_fila', 'cancelado'],
  na_fila: ['enviando', 'cancelado'],
  enviando: ['aceito', 'recusado', 'incerto'],
  incerto: ['aceito', 'recusado'],
  aceito: [],
  recusado: [],
  cancelado: [],
};

export function canMoveEmailItem(
  from: EmailItemState,
  to: EmailItemState,
): boolean {
  return EMAIL_ITEM_TRANSITIONS[from].includes(to);
}

/** Estados que consomem o teto diário e seguram a vaga contra outro envio. */
export const RESERVED_EMAIL_ITEM_STATES: readonly EmailItemState[] = [
  'na_fila',
  'enviando',
  'aceito',
  'incerto',
];

/**
 * Estado do lote. "Terminou" não está aqui: é consequência dos itens, e
 * gravá-lo criaria um segundo lugar para a mesma verdade.
 *
 * `substituido` é a prévia que perdeu a vez para outra mais nova.
 */
export const emailBatchStatusSchema = z.enum([
  'previa',
  'confirmado',
  'cancelado',
  'substituido',
]);

export type EmailBatchStatus = z.infer<typeof emailBatchStatusSchema>;

/** Por que um item não pode sair. Vocabulário fechado: a tela traduz. */
export const emailBlockReasonSchema = z.enum([
  // Sobre o anúncio.
  'anuncio_indisponivel',
  'sem_instrucao',
  'endereco_ambiguo',
  'contato_generico',
  'exclusiva_de_portal',
  'vaga_encerrada',
  'instrucoes_conflitantes',
  'instrucao_pendente',
  // Sobre a sua configuração.
  'remetente_ausente',
  'variavel_ausente',
  'variavel_malformada',
  'conteudo_invalido',
  'assunto_exigido_ausente',
  'pdf_ausente',
  'pdf_invalido',
  // Sobre o histórico.
  'ja_enviada',
  'em_outro_lote',
  'possivel_duplicada',
]);

export type EmailBlockReason = z.infer<typeof emailBlockReasonSchema>;

export const emailBlockSchema = z.object({
  reason: emailBlockReasonSchema,
  /** Complemento curto, ex.: o nome da variável que falta. */
  detail: z.string().nullable(),
});

export type EmailBlock = z.infer<typeof emailBlockSchema>;

// ---------------------------------------------------------------------------
// Destinatário e cabeçalhos
// ---------------------------------------------------------------------------

/**
 * Tudo que uma linha de cabeçalho não pode ter: controle (CR e LF inclusive,
 * que abririam um cabeçalho novo), separadores Unicode de linha e marcas
 * invisíveis, que fazem o texto exibido diferir do enviado.
 */
const HEADER_UNSAFE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

export function isHeaderSafe(value: string): boolean {
  return !HEADER_UNSAFE.test(value);
}

/**
 * UM endereço, e só. `z.email()` já recusa vírgula, ponto e vírgula, espaço e
 * a forma "Nome <a@b>", que são as maneiras de esconder um segundo
 * destinatário no mesmo campo.
 */
export const singleEmailAddressSchema = z
  .email('Informe um único endereço de email')
  .max(254, 'Máximo de 254 caracteres');

/** Assunto já pronto para virar cabeçalho. */
export const emailSubjectSchema = z
  .string()
  .trim()
  .min(1, 'Informe o assunto')
  .max(200, 'Máximo de 200 caracteres')
  .refine(isHeaderSafe, 'O assunto não pode ter quebra de linha');

/** Só texto simples: nada que venha de um anúncio é interpretado. */
export const emailBodySchema = z
  .string()
  .trim()
  .min(1, 'Escreva a mensagem')
  .max(10_000, 'Máximo de 10.000 caracteres');

// ---------------------------------------------------------------------------
// Evidência
// ---------------------------------------------------------------------------

/**
 * A prova de que o anúncio pede candidatura por email. Sem ela não há envio:
 * é o que separa responder a um convite de mandar email para desconhecidos.
 *
 * `excerpt` é CONTEÚDO NÃO CONFIÁVEL (§5): vai à tela como texto, e só.
 */
export const emailEvidenceSchema = z.object({
  address: singleEmailAddressSchema,
  /** O trecho do anúncio com a instrução, como foi publicado. */
  excerpt: z.string().trim().min(1).max(500),
  /** Onde o trecho foi lido. */
  sourceUrl: externalUrlSchema,
  /** O assunto que o anúncio exige, quando exige um. */
  requiredSubject: emailSubjectSchema.nullable(),
  checkedAt: z.iso.datetime(),
});

export type EmailEvidence = z.infer<typeof emailEvidenceSchema>;

// ---------------------------------------------------------------------------
// Lote
// ---------------------------------------------------------------------------

export const MAX_BATCH_ITEMS = 50;

export const emailBatchItemSchema = z.object({
  id: z.string(),
  state: emailItemStateSchema,
  blocks: z.array(emailBlockSchema),
  jobUrl: externalUrlSchema,
  company: z.string(),
  title: z.string(),
  evidence: emailEvidenceSchema.nullable(),
  templateId: z.string().nullable(),
  senderName: z.string().nullable(),
  senderAddress: z.string().nullable(),
  recipient: z.string().nullable(),
  subject: z.string().nullable(),
  /** Corpo final, já com a assinatura: exatamente o que a empresa recebe. */
  body: z.string().nullable(),
  resume: z
    .object({
      id: z.string(),
      fileName: z.string(),
      version: z.number().int().positive(),
      sha256: z.string(),
    })
    .nullable(),
  providerMessageId: z.string().nullable(),
  failure: z.string().nullable(),
  finishedAt: z.iso.datetime().nullable(),
});

export type EmailBatchItem = z.infer<typeof emailBatchItemSchema>;

export const dailyBalanceSchema = z.object({
  limit: z.number().int().nonnegative(),
  used: z.number().int().nonnegative(),
  remaining: z.number().int().nonnegative(),
});

export type DailyBalance = z.infer<typeof dailyBalanceSchema>;

export const emailBatchSchema = z.object({
  id: z.string(),
  profileId: z.string(),
  status: emailBatchStatusSchema,
  /** Impressão digital do que está sendo aprovado. */
  revision: z.string(),
  items: z.array(emailBatchItemSchema),
  balance: dailyBalanceSchema,
  /** Nada mais vai sair deste lote. */
  finished: z.boolean(),
  createdAt: z.iso.datetime(),
  confirmedAt: z.iso.datetime().nullable(),
});

export type EmailBatch = z.infer<typeof emailBatchSchema>;

/**
 * A confirmação diz O QUE foi aprovado, e não só "pode enviar": a revisão que
 * estava na tela e os itens dela. Se algo mudou desde então, o servidor
 * recusa em vez de mandar o que você não viu.
 */
export const confirmEmailBatchSchema = z.strictObject({
  profileId: z.string().min(1),
  revision: z.string().min(1),
  itemIds: z
    .array(z.string().min(1))
    .min(1, 'Escolha ao menos uma vaga')
    .max(MAX_BATCH_ITEMS)
    .refine((ids) => new Set(ids).size === ids.length, 'Item repetido'),
  /** Gerada pela tela por lote: repetir o clique devolve o mesmo resultado. */
  idempotencyKey: z.uuid(),
});

export type ConfirmEmailBatchInput = z.infer<typeof confirmEmailBatchSchema>;

export const cancelEmailBatchSchema = z.strictObject({
  profileId: z.string().min(1),
});

export type CancelEmailBatchInput = z.infer<typeof cancelEmailBatchSchema>;
