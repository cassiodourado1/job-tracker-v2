import { emailSubjectSchema, singleEmailAddressSchema } from '@recruit/shared';
import type { EmailBlock } from '@recruit/shared';
import { fold } from '../job/discovery/normalize';

/**
 * O que o texto de um anúncio diz sobre candidatura por email.
 *
 * Regra de fundo: o anúncio é CONTEÚDO NÃO CONFIÁVEL. Daqui sai um endereço só
 * quando há uma frase que pede, em linguagem de candidatura, para mandar o
 * currículo àquele endereço. Endereço solto no rodapé nunca vira destinatário.
 * Em dúvida, bloqueia: um envio a menos é recuperável, um envio errado não é.
 *
 * Sem banco e sem rede. Quem chama fornece o texto já lido.
 */
export interface InstructionReading {
  /** O único endereço que o anúncio pede, quando há exatamente um. */
  address: string | null;
  /** A frase do anúncio que pede o envio, como publicada, sem controles. */
  excerpt: string | null;
  /** Assunto que o anúncio exige, lido literalmente. */
  requiredSubject: string | null;
  blocks: EmailBlock[];
}

export const EXCERPT_MAX = 500;

const EMPTY: InstructionReading = {
  address: null,
  excerpt: null,
  requiredSubject: null,
  blocks: [],
};

/** Verbos de envio, já sem acento. "Envie", "envíe", "send", "postule". */
const SEND_VERB =
  /\b(envie|enviem|enviar|envia|mande|mandem|mandar|send|submit|apply|encaminhe|postule|candidate-se|candidatar-se|candidatar|candidatese)\b/;

/** O que se envia: o currículo ou a candidatura em si. */
const APPLICATION_OBJECT =
  /\b(curriculo|curriculos|cv|cvs|candidatura|candidaturas|resume|resumes|curriculum|application|applications|postulacion|postulaciones)\b/;

/** Negação colada ao verbo: "não envie", "não aceitamos", "no enviar". */
const NEGATED_VERB =
  /\b(nao|no|not|never|nunca)\s+(?:\S+\s+){0,2}?(envie|enviem|enviar|envia|mande|send|submit|apply|postule|candidate|candidatar|aceitamos|recebemos|aceptamos|accept|receive|acepta)\b/;

const EMAIL_WORD = /\b(e-?mail|correio)\b/;

/**
 * Meio exclusivo de candidatura. "Somente pelo formulário", "apenas pelo
 * LinkedIn". Com endereço pedido ao mesmo tempo, é contradição.
 */
const PORTAL_ONLY =
  /\b(somente|apenas|exclusivamente|unicamente|only|solamente|exclusively)\b[^.;\n]{0,50}\b(formulario|portal|site|link|plataforma|form|website|pagina|sitio|platform|linkedin|gupy)\b/;

/** Candidatura feita num formulário ou portal, sem endereço nenhum. */
const PORTAL_HINT =
  /\b(formulario|portal|plataforma|application form|pelo site|no site|pelo link|atraves do link|atraves do site|candidate-se no|candidate-se pelo|candidate-se em|apply (?:on|at|through|via) (?:our|the|their)? ?(?:website|site|portal|form|link))\b/;

/** Vaga que já não aceita candidatura. Heurística: em dúvida, bloqueia. */
const CLOSED =
  /\b(vaga (?:encerrada|fechada|preenchida)|processo seletivo encerrado|inscricoes encerradas|nao esta mais disponivel|job (?:is )?closed|position (?:is )?closed|no longer (?:accepting|available|open)|vacancy (?:is )?closed|vacante cerrada|ya no esta disponible)\b/;

/** Endereço que não é de candidatura: privacidade, suporte, vendas, ruído. */
const NON_RECRUITING_LOCAL =
  /^(privacidade|privacy|dpo|lgpd|suporte|support|noreply|no-reply|donotreply|comercial|sac|financeiro|marketing|imprensa|press|ouvidoria|newsletter|faleconosco|comunicacao|admin|webmaster|atendimento|hello|ola)$/;

/** Endereço genérico de contato. Sozinho no rodapé não pede candidatura. */
const GENERIC_CONTACT_LOCAL = /^(contato|contact|info|contatos)$/;

/**
 * Contexto que mostra que o endereço não é para candidatura: acomodação e
 * acessibilidade, privacidade e LGPD, dúvidas, exemplo ou alerta antifraude,
 * acompanhamento depois de enviar. Dentro da janela do endereço, bloqueia.
 */
const NON_APPLICATION_CONTEXT =
  /\b(acomodac\w*|acessibilidade|privacidade|lgpd|dados pessoais|protecao de dados|duvida\w*|exemplo|fraude\w*|antifraude|golpe\w*|acompanh\w*|pos-candidatura|feedback)\b/;

/** Metade da janela ao redor do endereço em que o verbo e o objeto precisam estar. */
export const INSTRUCTION_WINDOW = 160;

/** Assunto citado que não dá para ler com segurança. */
const ILEGIVEL: unique symbol = Symbol('ilegivel');

const SUBJECT_WORD = /\b(assunto|subject|asunto)\b/;
// Traço só vale colado à palavra: em "assunto Vaga de QA - 123" ele é parte do
// assunto, e ler a partir dele daria "123".
const SUBJECT_CAPTURE =
  /(?:assunto|subject|asunto)(?:[^:\n"“”'«»]{0,25}?:|\s*[-–—])\s*["“'«]?([^"”'»\n.;]{3,200})/i;

/**
 * "…, assunto Angular", sem dois-pontos. Só vale entre aspas, ou indo até o fim
 * da frase com toda palavra em maiúscula, número ou ligação: em "assunto
 * indicado no edital" e "assunto Angular e aguarde" o fim do assunto é um
 * palpite, e palpite bloqueia.
 */
const SUBJECT_QUOTED =
  /(?:assunto|subject|asunto)\s+["“'«]([^"”'»\n]{3,200})["”'»]/i;
const SUBJECT_BARE =
  /(?:[Aa]ssunto|ASSUNTO|[Ss]ubject|SUBJECT|[Aa]sunto|ASUNTO)\s+([\p{Lu}\d[#][^\s,;:]*(?:\s+(?:[\p{Lu}\d[#(][^\s,;:]*|de|da|do|nome|name|nombre|completo|[-–—|/]))*)$/u;

const EMAIL_PATTERN = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g;

interface Occurrence {
  address: string;
  start: number;
  end: number;
}

interface Sentence {
  text: string;
  folded: string;
  addresses: string[];
  occurrences: Occurrence[];
}

export function readApplicationInstruction(
  description: string | null,
): InstructionReading {
  if (!description) {
    return { ...EMPTY, blocks: [] };
  }

  const sentences = splitSentences(description);
  const blocks: EmailBlock[] = [];
  const instructions: {
    sentence: number;
    address: string;
    nonApplication: boolean;
  }[] = [];
  let negatesEmail = false;
  let portalOnly = false;

  sentences.forEach((sentence, index) => {
    const negated = NEGATED_VERB.test(sentence.folded);

    if (PORTAL_ONLY.test(sentence.folded)) {
      portalOnly = true;
    }

    if (negated && APPLICATION_OBJECT.test(sentence.folded)) {
      if (EMAIL_WORD.test(sentence.folded) || sentence.addresses.length > 0) {
        negatesEmail = true;
      }

      return;
    }

    if (negated) {
      return;
    }

    // Verbo e objeto de candidatura precisam estar a até 160 caracteres do
    // endereço, na mesma frase. Frase longa com o verbo longe não conta.
    // Contexto nas frases vizinhas: "Dúvidas? Envie sua pergunta para rh@..."
    // separa a dúvida e o envio em duas frases, e a dúvida também conta. O mesmo
    // vale para o que vem depois: "Envie o CV para x. Se precisar de acomodação…".
    const previousTail = (sentences[index - 1]?.text ?? '').slice(
      -INSTRUCTION_WINDOW,
    );
    const nextHead = (sentences[index + 1]?.text ?? '').slice(
      0,
      INSTRUCTION_WINDOW,
    );

    for (const occurrence of sentence.occurrences) {
      const around = fold(
        sentence.text.slice(
          Math.max(0, occurrence.start - INSTRUCTION_WINDOW),
          occurrence.end + INSTRUCTION_WINDOW,
        ),
      );

      if (SEND_VERB.test(around) && APPLICATION_OBJECT.test(around)) {
        instructions.push({
          sentence: index,
          address: occurrence.address,
          nonApplication: NON_APPLICATION_CONTEXT.test(
            fold(`${previousTail} ${around} ${nextHead}`),
          ),
        });
      }
    }
  });

  if (CLOSED.test(fold(description))) {
    blocks.push({ reason: 'vaga_encerrada', detail: null });
  }

  const distinct = [...new Set(instructions.map((i) => i.address))];

  if (distinct.length > 0 && instructions.some((i) => i.nonApplication)) {
    // Envio pedido perto de contexto de privacidade, dúvida ou antifraude:
    // o endereço não é de candidatura. Bloqueia em vez de escolher.
    blocks.push({ reason: 'contato_generico', detail: null });

    return { ...EMPTY, blocks };
  }

  if (distinct.length === 0) {
    const footer = sentences.flatMap((sentence) => sentence.addresses);

    if (portalOnly || PORTAL_HINT.test(fold(description))) {
      blocks.push({ reason: 'exclusiva_de_portal', detail: null });
    } else if (footer.some(isGenericContact)) {
      blocks.push({ reason: 'contato_generico', detail: null });
    }

    // Sem bloco nenhum, quem monta a revisão diz "sem_instrucao".
    return { ...EMPTY, blocks };
  }

  if (distinct.length > 1) {
    blocks.push({ reason: 'endereco_ambiguo', detail: null });

    return { ...EMPTY, blocks };
  }

  if (negatesEmail || portalOnly) {
    blocks.push({ reason: 'instrucoes_conflitantes', detail: null });
  }

  const [address] = distinct;
  const hit = instructions.find((i) => i.address === address);
  const sentence = hit ? sentences[hit.sentence] : undefined;

  if (!sentence) {
    return { ...EMPTY, blocks };
  }

  if (NON_RECRUITING_LOCAL.test(localPart(address))) {
    blocks.push({ reason: 'contato_generico', detail: null });

    return { ...EMPTY, blocks };
  }

  const subject = requiredSubjectNear(sentences, hit?.sentence ?? 0);

  if (subject === ILEGIVEL) {
    blocks.push({ reason: 'instrucao_pendente', detail: 'assunto' });
  }

  return {
    address,
    excerpt: excerptOf(sentence.text),
    requiredSubject: subject === ILEGIVEL ? null : subject,
    blocks,
  };
}

/**
 * Assunto exigido na frase da instrução ou na seguinte. `null` quando a
 * instrução não fala de assunto; 'ilegivel' quando fala e não dá para ler com
 * segurança (o bloqueio é melhor que um assunto chutado).
 */
function requiredSubjectNear(
  sentences: readonly Sentence[],
  index: number,
): string | null | typeof ILEGIVEL {
  const window = [sentences[index], sentences[index + 1]].filter(
    (s): s is Sentence => s !== undefined,
  );
  const mentions = window.some((s) => SUBJECT_WORD.test(s.folded));

  if (!mentions) {
    return null;
  }

  for (const sentence of window) {
    const match =
      SUBJECT_CAPTURE.exec(sentence.text) ??
      SUBJECT_QUOTED.exec(sentence.text) ??
      SUBJECT_BARE.exec(sentence.text);

    if (match) {
      const parsed = emailSubjectSchema.safeParse(
        clean(match[1]).replace(/[."”'»]+$/, ''),
      );

      return parsed.success ? parsed.data : ILEGIVEL;
    }
  }

  return ILEGIVEL;
}

function splitSentences(description: string): Sentence[] {
  return description
    .split(/(?<=[.!?;])\s+|\n+/)
    .map((piece) => clean(piece))
    .filter((text) => text.length > 0)
    .map((text) => {
      const occurrences = occurrencesIn(text);

      return {
        text,
        folded: fold(text),
        addresses: [...new Set(occurrences.map((o) => o.address))],
        occurrences,
      };
    });
}

function occurrencesIn(text: string): Occurrence[] {
  const found: Occurrence[] = [];

  for (const match of text.matchAll(EMAIL_PATTERN)) {
    const parsed = singleEmailAddressSchema.safeParse(match[0].toLowerCase());

    if (parsed.success && match.index !== undefined) {
      found.push({
        address: parsed.data,
        start: match.index,
        end: match.index + match[0].length,
      });
    }
  }

  return found;
}

function isGenericContact(address: string): boolean {
  const local = localPart(address);

  return NON_RECRUITING_LOCAL.test(local) || GENERIC_CONTACT_LOCAL.test(local);
}

function localPart(address: string): string {
  return address.split('@')[0] ?? '';
}

/**
 * Tira controle, separadores Unicode e marcas invisíveis, e colapsa espaço. O
 * trecho vai para a tela como texto: o que o anúncio escondeu não pode ficar.
 */
function clean(text: string): string {
  return text
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function excerptOf(text: string): string {
  return text.length <= EXCERPT_MAX
    ? text
    : `${text.slice(0, EXCERPT_MAX - 1).trimEnd()}…`;
}
