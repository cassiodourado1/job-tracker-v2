import type { Resume, StoredJobFit } from "@recruit/shared";

/**
 * Porcentagem de match. Calculada no front, sem IA e sem gravar nada.
 *
 * Duas fontes, duas contas:
 * - `matchByCode`: o card da busca. Compara a stack da vaga com o currículo do
 *   perfil, na hora. É a mesma ideia do veredito por código
 *   (recruiter-backend/src/job-fit/fit-by-code.ts): a tecnologia conta como
 *   encontrada só quando uma frase do currículo a cita; o que não aparece no
 *   currículo vira lacuna; o que só está na lista de habilidades não entra em
 *   nenhum dos lados.
 * - `matchFromStored`: a análise guardada (painel de aderência da vaga). Pontos fortes
 *   verificados sobre pontos fortes verificados + lacunas.
 *
 * Não reaproveita o código do backend porque o vocabulário de tecnologias
 * (`stackLabelsIn`) mora lá. A stack da vaga já chega no vocabulário fechado,
 * porque o próprio backend a normalizou na busca. Por isso aqui só se confere
 * se cada tecnologia da vaga aparece no currículo, por palavra inteira.
 */

const SENTENCE_SPLIT = /[\n;!?]+|\.(?=\s|$)/;

/**
 * Letra ou dígito colados dos dois lados impedem o casamento: "React" não casa
 * dentro de "Reactive", mas "C#" e "Node.js" casam normalmente.
 */
function mentionPattern(label: string): RegExp {
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

  return new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, "iu");
}

function sentencesOf(text: string): string[] {
  return text
    .split(SENTENCE_SPLIT)
    .map((sentence) => sentence.trim())
    .filter(Boolean);
}

/**
 * O texto profissional do currículo, sem nome, contatos nem data de nascimento.
 * Só entra o que pode provar uma tecnologia: resumo, cargos e projetos.
 */
function professionalTextOf(resume: Resume): string {
  return [
    resume.summary,
    ...resume.experiences.map((experience) =>
      [experience.role, experience.description].filter(Boolean).join("\n"),
    ),
    ...resume.projects.map((project) =>
      [project.name, project.description].filter(Boolean).join("\n"),
    ),
  ]
    .filter(Boolean)
    .join("\n");
}

/**
 * Perfil preenchido o bastante para comparar: há resumo, cargo, projeto ou
 * habilidade. Perfil recém-criado, só com nome e contato, não tem o que casar.
 * Sem esta checagem, ele daria 0% de match, e 0% diz "não tenho nada", não
 * "não sei ainda".
 */
export function resumeIsFilled(resume: Resume): boolean {
  return (
    Boolean(resume.summary?.trim()) ||
    resume.experiences.length > 0 ||
    resume.projects.length > 0 ||
    resume.skills.length > 0
  );
}

/**
 * Porcentagem de tecnologias da vaga que o currículo cita. `null` quando não
 * dá para calcular: vaga sem tecnologia reconhecível, currículo vazio, ou
 * nenhuma tecnologia da vaga ficou de um lado nem do outro.
 */
export function matchByCode(stack: string[], resume: Resume): number | null {
  const labels = [...new Set(stack.map((label) => label.trim()).filter(Boolean))];
  const text = professionalTextOf(resume);
  const sentences = sentencesOf(text);

  if (labels.length === 0 || !resumeIsFilled(resume)) {
    return null;
  }

  let found = 0;
  let missing = 0;

  for (const label of labels) {
    const pattern = mentionPattern(label);
    // Trecho de uma palavra só não prova nada, como no veredito do backend.
    const cited = sentences.some(
      (sentence) =>
        pattern.test(sentence) && sentence.split(/\s+/).length >= 2,
    );

    if (cited) {
      found += 1;
    } else if (!resume.skills.some((skill) => pattern.test(skill))) {
      missing += 1;
    }
  }

  const total = found + missing;

  if (total === 0) {
    return null;
  }

  return Math.round((found * 100) / total);
}

/**
 * Porcentagem da análise guardada: pontos fortes verificados sobre pontos
 * fortes verificados + lacunas. Ponto não verificado (trecho que o servidor não
 * achou no currículo) não conta a favor.
 */
export function matchFromStored(
  fit: Pick<StoredJobFit, "strengths" | "gaps">,
): number | null {
  const verified = fit.strengths.filter((strength) => strength.verified).length;
  const total = verified + fit.gaps.length;

  if (total === 0) {
    return null;
  }

  return Math.round((verified * 100) / total);
}
