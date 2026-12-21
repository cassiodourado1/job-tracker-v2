import {
  BODY_VARIABLES,
  EMAIL_VARIABLE_PATTERN,
  emailBodySchema,
  emailSubjectSchema,
  isHeaderSafe,
} from '@recruit/shared';
import type {
  EmailBlock,
  EmailSettings,
  EmailVariable,
  ProfileLinks,
} from '@recruit/shared';

/**
 * Modelo + vaga + perfil = o texto que a empresa recebe. Sem banco e sem
 * rede: a prévia do modelo, a do lote e a conferência na confirmação passam
 * todas por aqui, e por isso mostram a mesma coisa.
 */

export interface SenderProfile {
  email: string | null;
  phone: string | null;
  links: ProfileLinks;
}

export interface ContentInput {
  job: { title: string; company: string };
  subject: string;
  body: string;
  settings: EmailSettings | null;
  profile: SenderProfile;
  /** Texto literal do anúncio: não é modelo, e variável ali não é trocada. */
  requiredSubject: string | null;
  /** Você escreveu um assunto para esta vaga. */
  subjectAdjusted: boolean;
}

export interface ComposedContent {
  subject: string;
  body: string;
  blocks: EmailBlock[];
}

export function composeContent(input: ContentInput): ComposedContent {
  const { settings, requiredSubject } = input;
  const blocks: EmailBlock[] = [];
  const values = valuesFor(input);
  const missing = new Set<string>();
  const render = (text: string) => renderTemplate(text, values, missing);

  if (!settings) {
    blocks.push({ reason: 'remetente_ausente', detail: null });
  }

  // O assunto exigido pelo anúncio vence o do modelo: é por ele que a empresa
  // separa as candidaturas. O que você escreveu para a vaga vence os dois,
  // desde que ainda contenha o exigido.
  const subject =
    requiredSubject && !input.subjectAdjusted
      ? requiredSubject
      : render(input.subject);

  if (requiredSubject && !includesText(subject, requiredSubject)) {
    blocks.push({
      reason: 'assunto_exigido_ausente',
      detail: requiredSubject,
    });
  }

  const signature = settings?.signature ? render(settings.signature) : '';
  const body = [render(input.body), signature].filter(Boolean).join('\n\n');

  for (const name of missing) {
    // Nome de quem envia falta só sem remetente, que já é um bloqueio.
    if (name !== 'sender_name') {
      blocks.push({ reason: 'variavel_ausente', detail: name });
    }
  }

  // Um título de vaga enorme estoura o assunto mesmo com o modelo válido.
  if (!emailSubjectSchema.safeParse(subject).success) {
    blocks.push({ reason: 'conteudo_invalido', detail: 'assunto' });
  }

  if (!emailBodySchema.safeParse(body).success) {
    blocks.push({ reason: 'conteudo_invalido', detail: 'mensagem' });
  }

  return { subject, body, blocks };
}

/**
 * Troca cada `{variável}` numa passada só. Com trocas em sequência, uma
 * empresa chamada "{contact_info}" receberia o seu contato no lugar do nome.
 *
 * O que falta fica visível no texto, para a prévia mostrar onde.
 */
export function renderTemplate(
  text: string,
  values: Partial<Record<EmailVariable, string>>,
  missing: Set<string>,
): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(EMAIL_VARIABLE_PATTERN, (placeholder, name: string) => {
      const value = isVariable(name) ? values[name] : undefined;

      if (!value) {
        missing.add(name);
        return placeholder;
      }

      return value;
    });
}

function isVariable(name: string): name is EmailVariable {
  return (BODY_VARIABLES as readonly string[]).includes(name);
}

function valuesFor({
  job,
  settings,
  profile,
}: ContentInput): Partial<Record<EmailVariable, string>> {
  return {
    job_title: oneLine(job.title),
    company: oneLine(job.company),
    sender_name: settings?.senderName,
    contact_info: [profile.email ?? settings?.senderAddress, profile.phone]
      .filter((part): part is string => Boolean(part))
      .map(oneLine)
      .join(' | '),
    whatsapp_link: whatsappLink(profile.phone) ?? undefined,
    linkedin_link: profile.links.linkedin ?? undefined,
    github_link: profile.links.github ?? undefined,
    portfolio: profile.links.website ?? undefined,
  };
}

/**
 * Texto de fora numa linha só. Título de vaga é escolhido por terceiros e vai
 * para o assunto: uma quebra de linha ali abriria outro cabeçalho.
 */
export function oneLine(text: string): string {
  return [...text]
    .map((char) => (isHeaderSafe(char) ? char : ' '))
    .join('')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * `wa.me` pede o número com país. Sem `+`, 10 ou 11 dígitos é número
 * brasileiro com DDD; qualquer outra coisa é ambígua, e um link para o
 * telefone de um estranho é pior que variável em falta.
 */
export function whatsappLink(phone: string | null): string | null {
  const digits = phone?.replace(/\D/g, '') ?? '';

  if (phone?.trim().startsWith('+')) {
    return digits.length >= 8 && digits.length <= 15
      ? `https://wa.me/${digits}`
      : null;
  }

  if (digits.length === 10 || digits.length === 11) {
    return `https://wa.me/55${digits}`;
  }

  return /^55\d{10,11}$/.test(digits) ? `https://wa.me/${digits}` : null;
}

function includesText(text: string, expected: string): boolean {
  return text.toLowerCase().includes(expected.toLowerCase());
}
