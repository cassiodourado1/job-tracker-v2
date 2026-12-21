import {
  BODY_VARIABLES,
  EMAIL_VARIABLE_PATTERN,
  emailBodySchema,
  emailSubjectSchema,
  hasStrayBraces,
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
  const { settings } = input;
  const required =
    input.requiredSubject === null
      ? null
      : fillRequiredSubject(input.requiredSubject, settings?.senderName);
  const requiredSubject = required?.subject ?? null;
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

  if (required?.pending) {
    // "Vaga - [sua cidade]": o anúncio pede algo que o app não sabe preencher.
    blocks.push({ reason: 'instrucao_pendente', detail: 'assunto' });
  }

  if (requiredSubject && !includesText(subject, requiredSubject)) {
    blocks.push({
      reason: 'assunto_exigido_ausente',
      detail: requiredSubject,
    });
  }

  const signature = settings?.signature ? render(settings.signature) : '';
  const body = [render(input.body), signature].filter(Boolean).join('\n\n');

  // Conferido no texto do MODELO: chave no nome da empresa é dado, não erro.
  const templateTexts: [string, string][] = [
    ['mensagem', input.body],
    ['assinatura', settings?.signature ?? ''],
  ];

  if (!requiredSubject || input.subjectAdjusted) {
    templateTexts.unshift(['assunto', input.subject]);
  }

  for (const [where, text] of templateTexts) {
    if (hasStrayBraces(text)) {
      blocks.push({ reason: 'variavel_malformada', detail: where });
    }
  }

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

/** "Seu nome", "[Nome]", "(your name)": o anúncio pede o nome de quem envia. */
const NAME_WORDS =
  "(?:seu|teu) nome(?: completo)?|nome completo|nome d[oa](?:\\(a\\))? candidat[oa](?:\\(a\\))?|your (?:full )?name|full name|candidate(?:'s)? name|(?:tu|su) nombre(?: completo)?";
const NAME_PLACEHOLDER = new RegExp(
  [
    `[[{<(]\\s*(?:${NAME_WORDS}|nome|name|nombre)\\s*[\\]}>)]`,
    `(?<!\\p{L})(?:${NAME_WORDS})(?!\\p{L})`,
    // "Angular - nome": sozinho no fim, depois de um separador.
    '(?<=\\s[-–—|/]\\s*)(?:nome|name|nombre)$',
  ].join('|'),
  'giu',
);

/** O que sobra com cara de lacuna a preencher. */
const PENDING_PLACEHOLDER =
  /[{}<>]|(?<!\p{L})(?:seu|sua|your)\s+\p{L}|\[\s*(?:cargo|cidade|city|position|role|telefone|phone|pretens[^\]]*)\s*\]/iu;

/**
 * O assunto exigido, com o seu nome onde o anúncio diz "seu nome". Todo o
 * resto fica ao pé da letra; outra lacuna não é adivinhada, só acusada.
 */
export function fillRequiredSubject(
  required: string,
  senderName: string | undefined,
): { subject: string; pending: boolean } {
  return {
    // Função, e não texto: `$&` num nome seria interpretado pelo replace.
    subject: senderName
      ? required.replace(NAME_PLACEHOLDER, () => senderName)
      : required,
    pending: PENDING_PLACEHOLDER.test(required.replace(NAME_PLACEHOLDER, '')),
  };
}

/**
 * Troca cada `{variável}` numa passada só. Com trocas em sequência, uma
 * empresa chamada "{contact_info}" receberia o seu contato no lugar do nome.
 *
 * O que falta vira uma frase, e não a chave crua: a prévia mostra onde falta
 * sem mandar `{portfolio}` para a tela. O item segue bloqueado.
 */
export function renderTemplate(
  text: string,
  values: Partial<Record<EmailVariable, string>>,
  missing: Set<string>,
): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(EMAIL_VARIABLE_PATTERN, (_placeholder, name: string) => {
      const value = isVariable(name) ? values[name] : undefined;

      if (!value) {
        missing.add(name);
        return `[falta: ${MISSING_TEXT[name as EmailVariable] ?? name}]`;
      }

      return value;
    });
}

/** Como cada variável aparece numa frase, quando falta. */
const MISSING_TEXT: Record<EmailVariable, string> = {
  job_title: 'cargo da vaga',
  company: 'empresa',
  sender_name: 'seu nome',
  contact_info: 'seu email e telefone',
  whatsapp_link: 'link do WhatsApp',
  linkedin_link: 'link do LinkedIn',
  github_link: 'link do GitHub',
  portfolio: 'link do portfólio',
};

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
