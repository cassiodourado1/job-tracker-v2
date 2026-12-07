import type { JobFit } from '@recruit/shared';
import { stackLabelsIn } from '../job/discovery/normalize';
import { jobHasSubstance, type FitJob } from './fit-plan';

/**
 * Veredito por código: um sinal APROXIMADO, calculado sem IA.
 *
 * Não é uma análise de IA e não a substitui. A função só responde se as
 * tecnologias que a vaga cita aparecem no currículo, pelo vocabulário fechado
 * de tecnologias do projeto (`stackLabelsIn`). Ela não entende nível, tempo de
 * experiência, projeto nem contexto: "React" no currículo conta, mesmo que
 * tenha sido um curso. Para uma avaliação de verdade, use a análise por Claude.
 *
 * Regras:
 * - Pontos fortes: tecnologias da vaga que o currículo cita. O trecho é a frase
 *   real do currículo que a cita. Nunca é texto inventado.
 * - Lacunas: tecnologias da vaga que o currículo não cita. A gravidade é
 *   'importante' quando a vaga pede a tecnologia (título, stack ou requisitos),
 *   e 'detalhe' quando ela só aparece na descrição.
 * - Sem frase citável, a tecnologia não entra nem como força nem como lacuna:
 *   não se afirma que você tem nem que não tem o que o texto não diz.
 * - Recusa, sem veredito, quando a vaga não tem substância (mesmo critério da
 *   análise por Claude) ou quando nenhuma tecnologia da vaga pode ser checada.
 * - Veredito: 80% ou mais das tecnologias encontradas é 'forte'; 50% ou mais,
 *   'boa'; 25% ou mais, 'parcial'; abaixo disso, 'fraca'. Com menos de três
 *   tecnologias checadas, o máximo é 'boa': base pequena não dá 'forte'.
 *
 * Arquivo puro, sem Nest nem SDK.
 */

const MAX_EVIDENCE = 200;
const MAX_ITEMS = 12;

export interface CodeFitInput {
  job: FitJob;
  resumeText: string;
  skills: string[];
}

export type CodeFitResult =
  { ok: true; fit: JobFit } | { ok: false; reason: string };

/** Frase do currículo que cita a tecnologia, cortada em palavra inteira. */
function evidenceFor(label: string, resumeText: string): string | null {
  const sentences = resumeText
    // O ponto só separa frases quando vem antes de espaço ou do fim: não corta
    // "Node.js", "Next.js" nem "Vue.js" no meio.
    .split(/[\n;!?]+|\.(?=\s|$)/)
    .map((sentence) => sentence.trim())
    .filter(Boolean);

  for (const sentence of sentences) {
    if (!stackLabelsIn(sentence).includes(label)) {
      continue;
    }

    const cut =
      sentence.length > MAX_EVIDENCE
        ? sentence.slice(0, MAX_EVIDENCE).replace(/\s+\S*$/, '')
        : sentence;

    // Um trecho de uma palavra só não sustenta a conferência do servidor.
    if (cut.split(/\s+/).length >= 2) {
      return cut;
    }
  }

  return null;
}

function verdictFor(strengths: number, total: number): JobFit['verdict'] {
  const ratio = strengths / total;
  const byRatio: JobFit['verdict'] =
    ratio >= 0.8
      ? 'forte'
      : ratio >= 0.5
        ? 'boa'
        : ratio >= 0.25
          ? 'parcial'
          : 'fraca';

  // Base pequena não sustenta "forte": uma tecnologia encontrada não prova nada.
  if (byRatio === 'forte' && total < 3) {
    return 'boa';
  }

  return byRatio;
}

export function fitByCode({
  job,
  resumeText,
  skills,
}: CodeFitInput): CodeFitResult {
  if (!jobHasSubstance(job)) {
    return {
      ok: false,
      reason:
        'A vaga quase não tem descrição: sem texto, o veredito por código não tem o que comparar.',
    };
  }

  // Tecnologias que a vaga pede: título, stack e requisitos. As que aparecem
  // só na descrição pesam menos.
  const required = stackLabelsIn(
    job.title,
    job.requirements.join(' '),
    ...job.stack,
  );
  const described = stackLabelsIn(job.description).filter(
    (label) => !required.includes(label),
  );

  const checks = [
    ...required.map((label) => ({ label, severity: 'importante' as const })),
    ...described.map((label) => ({ label, severity: 'detalhe' as const })),
  ];

  const strengths: JobFit['strengths'] = [];
  const gaps: JobFit['gaps'] = [];
  const skillLabels = stackLabelsIn(...skills);

  for (const { label, severity } of checks) {
    const evidence = evidenceFor(label, resumeText);

    if (evidence) {
      strengths.push({ requirement: label, evidence, verified: true });
      continue;
    }

    // Citada na lista de habilidades, mas sem frase citável: não entra em
    // nenhum dos lados. Declarar lacuna aqui seria afirmar o que não se sabe.
    if (skillLabels.includes(label)) {
      continue;
    }

    gaps.push({
      requirement: label,
      severity,
      howToAddress: `O currículo não cita ${label}. Se você tem essa experiência, inclua-a no currículo; se não tem, trate como lacuna na entrevista.`,
    });
  }

  const total = strengths.length + gaps.length;

  if (total === 0) {
    return {
      ok: false,
      reason:
        'Nenhuma tecnologia da vaga pôde ser comparada com o currículo: sem veredito por código.',
    };
  }

  const names = (items: { requirement: string }[]) =>
    items.map((item) => item.requirement).join(', ');

  const summary = [
    `Encontrei ${strengths.length} de ${total} tecnologias da vaga citadas no currículo${strengths.length ? `: ${names(strengths)}` : ''}.`,
    gaps.length
      ? `Não encontrei: ${names(gaps)}.`
      : 'Nenhuma tecnologia da vaga ficou de fora.',
    'Veredito aproximado, por código, sem IA.',
  ].join(' ');

  return {
    ok: true,
    fit: {
      verdict: verdictFor(strengths.length, total),
      summary,
      strengths: strengths.slice(0, MAX_ITEMS),
      gaps: gaps.slice(0, MAX_ITEMS),
    },
  };
}
