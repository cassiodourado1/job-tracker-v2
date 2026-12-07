import { describe, expect, it } from "vitest";
import { emptyResume, type Resume, type StoredJobFit } from "@recruit/shared";
import { matchByCode, matchFromStored, resumeIsFilled } from "./match";

/** Currículo SINTÉTICO: só o resumo e as habilidades importam para o match. */
function resume(summary: string | null, skills: string[] = []): Resume {
  return { ...emptyResume, summary, skills };
}

describe("matchByCode: porcentagem pela stack da vaga", () => {
  it("dá 100% quando o currículo cita todas as tecnologias da vaga", () => {
    const cv = resume("Desenvolvi interfaces em React e TypeScript nos últimos anos.");

    expect(matchByCode(["React", "TypeScript"], cv)).toBe(100);
  });

  it("dá 0% quando o currículo não cita nenhuma tecnologia da vaga", () => {
    const cv = resume("Atendimento ao cliente e planejamento de produto.");

    expect(matchByCode(["Go", "Rust"], cv)).toBe(0);
  });

  it("dá a meio-termo quando cita metade das tecnologias", () => {
    const cv = resume("Construí painéis em React. Usei Python em scripts.");

    // React e Python achados; Go e Rust faltam: 2 de 4.
    expect(matchByCode(["React", "Go", "Rust", "Python"], cv)).toBe(50);
  });

  it("arredonda a proporção quando não fecha em número redondo", () => {
    const cv = resume("Trabalhei com React no front.");

    // 1 de 3 tecnologias: 33%.
    expect(matchByCode(["React", "Go", "Rust"], cv)).toBe(33);
  });

  it("devolve null para vaga sem tecnologia reconhecível", () => {
    const cv = resume("Desenvolvi interfaces em React.");

    expect(matchByCode([], cv)).toBeNull();
  });

  it("devolve null quando o currículo está vazio, porque não há o que comparar", () => {
    expect(matchByCode(["React"], emptyResume)).toBeNull();
  });

  it("devolve null para perfil não preenchido, mesmo com data de nascimento", () => {
    // Data de nascimento não é conteúdo profissional: não conta como preenchido.
    const cv = { ...emptyResume, birthDate: "1990-01-01" };

    expect(matchByCode(["React"], cv)).toBeNull();
  });

  it("não conta tecnologia que aparece só na lista de habilidades, nem a favor nem contra", () => {
    const cv = resume("Desenvolvi interfaces em React.", ["Go"]);

    // Go está só nas habilidades: sai da conta. Sobra React, achado: 100%.
    expect(matchByCode(["React", "Go"], cv)).toBe(100);
  });

  it("devolve null quando toda a stack está só nas habilidades", () => {
    const cv = resume("Atendimento ao cliente.", ["Go"]);

    expect(matchByCode(["Go"], cv)).toBeNull();
  });

  it("não aceita palavra solta como prova, como o veredito por código", () => {
    const cv = resume("React.");

    // Uma palavra só não sustenta a tecnologia: vira lacuna.
    expect(matchByCode(["React"], cv)).toBe(0);
  });

  it("casa por palavra inteira: React não casa dentro de Reactive", () => {
    const cv = resume("Migrei um sistema Reactive em produção.");

    expect(matchByCode(["React"], cv)).toBe(0);
  });

  it("reconhece nomes com ponto, como Node.js", () => {
    const cv = resume("Mantive APIs em Node.js com Express.");

    expect(matchByCode(["Node.js"], cv)).toBe(100);
  });
});

describe("matchFromStored: porcentagem da análise guardada", () => {
  function stored(
    strengths: { verified: boolean }[],
    gaps: number,
  ): Pick<StoredJobFit, "strengths" | "gaps"> {
    return {
      strengths: strengths.map((item, index) => ({
        requirement: `Requisito sintético ${index}`,
        evidence: "Trecho sintético do currículo.",
        verified: item.verified,
      })),
      gaps: Array.from({ length: gaps }, (_, index) => ({
        requirement: `Lacuna sintética ${index}`,
        severity: "detalhe" as const,
        howToAddress: "Texto sintético.",
      })),
    };
  }

  it("dá 100% quando não há lacuna e todos os pontos fortes estão verificados", () => {
    expect(matchFromStored(stored([{ verified: true }, { verified: true }], 0))).toBe(100);
  });

  it("dá 0% quando só há lacunas", () => {
    expect(matchFromStored(stored([], 3))).toBe(0);
  });

  it("dá a meio-termo: verificados sobre verificados + lacunas", () => {
    expect(matchFromStored(stored([{ verified: true }, { verified: true }], 2))).toBe(50);
  });

  it("não conta a favor ponto forte que o servidor não confirmou no currículo", () => {
    expect(matchFromStored(stored([{ verified: true }, { verified: false }], 0))).toBe(100);
  });

  it("devolve null quando a análise não tem nem pontos fortes verificados nem lacunas", () => {
    expect(matchFromStored(stored([], 0))).toBeNull();
  });
});

describe("resumeIsFilled: perfil preenchido o bastante", () => {
  it("é falso para currículo vazio e para só data de nascimento", () => {
    expect(resumeIsFilled(emptyResume)).toBe(false);
    expect(resumeIsFilled({ ...emptyResume, birthDate: "1990-01-01" })).toBe(false);
  });

  it("é verdadeiro com resumo, cargo, projeto ou habilidade", () => {
    expect(resumeIsFilled(resume("Desenvolvi interfaces."))).toBe(true);
    expect(resumeIsFilled(resume(null, ["React"]))).toBe(true);
  });
});
