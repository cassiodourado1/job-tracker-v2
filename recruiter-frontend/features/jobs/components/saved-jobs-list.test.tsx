import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import type { SavedJob } from "@recruit/shared";
import { SavedJobsList } from "./saved-jobs-list";

// As actions chamam a API no servidor; a lista só precisa renderizar.
vi.mock("@/features/jobs/actions", () => ({
  applyToJobAction: vi.fn(),
  fillFormAction: vi.fn(),
  unsaveJobAction: vi.fn(),
}));

// Tilt só anima o cartão; o teste não precisa do movimento.
vi.mock("@/components/motion", () => ({
  Tilt: ({ children }: { children: React.ReactNode }) => children,
}));

/** Vaga SINTÉTICA, no formato que a lista recebe. */
function savedJob(
  id: string,
  title: string,
  origin: SavedJob["origin"],
  fitOrigin: SavedJob["origin"] | null,
): SavedJob {
  return {
    jobId: id,
    savedAt: "2026-12-07T12:00:00.000Z",
    origin,
    application: null,
    tailored: false,
    fit: fitOrigin
      ? {
          verdict: "boa",
          summary: "Resumo sintético da análise.",
          analyzedAt: "2026-12-07T12:00:00.000Z",
          origin: fitOrigin,
        }
      : null,
    job: {
      id,
      company: "Empresa Exemplo",
      title,
      url: `https://exemplo.example/vaga/${id}`,
      source: "sol",
      description: null,
      stack: [],
      requirements: [],
      benefits: [],
      seniority: null,
      workModel: null,
      contractType: null,
      location: null,
      salaryMin: null,
      salaryMax: null,
      salaryCurrency: null,
      weeklyHours: null,
      extractedAt: null,
      createdAt: "2026-12-07T12:00:00.000Z",
      updatedAt: "2026-12-07T12:00:00.000Z",
    },
  };
}

describe("SavedJobsList: origem sol no grupo do agente", () => {
  it("mostra a vaga do Sol na Seleção do agente, junto com a do agente", () => {
    render(
      <SavedJobsList
        profileId="perfil-exemplo"
        saved={[
          savedJob("1", "Vaga do Sol sintética", "sol", "sol"),
          savedJob("2", "Vaga do agente sintética", "agente", "agente"),
          savedJob("3", "Vaga minha sintética", "tela", "tela"),
        ]}
      />,
    );

    // A Seleção abre sozinha quando há vagas do agente ou do Sol.
    expect(screen.getByText("Vaga do Sol sintética")).toBeTruthy();
    expect(screen.getByText("Vaga do agente sintética")).toBeTruthy();
    expect(screen.queryByText("Vaga minha sintética")).toBeNull();
  });

  it("mostra o selo 'Sol' no cartão da análise feita pelo Sol", () => {
    render(
      <SavedJobsList
        profileId="perfil-exemplo"
        saved={[savedJob("1", "Vaga do Sol sintética", "sol", "sol")]}
      />,
    );

    expect(screen.getByText("Sol", { exact: true })).toBeTruthy();
    expect(screen.getByText(/pelo Sol/)).toBeTruthy();
  });

  it("não mostra o selo Sol quando a análise é do agente", () => {
    render(
      <SavedJobsList
        profileId="perfil-exemplo"
        saved={[savedJob("2", "Vaga do agente sintética", "agente", "agente")]}
      />,
    );

    expect(screen.queryByText("Sol", { exact: true })).toBeNull();
    expect(screen.getByText(/pelo agente/)).toBeTruthy();
  });

  it("mostra a vaga com análise por código na Seleção, com o selo 'Código'", () => {
    render(
      <SavedJobsList
        profileId="perfil-exemplo"
        saved={[
          savedJob("4", "Vaga sintética avaliada", "codigo", "codigo"),
          savedJob("3", "Vaga minha sintética", "tela", "tela"),
        ]}
      />,
    );

    expect(screen.getByText("Vaga sintética avaliada")).toBeTruthy();
    expect(screen.queryByText("Vaga minha sintética")).toBeNull();
    expect(screen.getByText("Código", { exact: true })).toBeTruthy();
    expect(screen.getByText(/por código/)).toBeTruthy();
  });
});

describe("SavedJobsList: candidatura do DevScout", () => {
  it("mostra o selo DevScout, a candidatura via DevScout e o botão de acompanhar", () => {
    const item = savedJob("5", "Vaga sintética do DevScout", "tela", null);
    render(
      <SavedJobsList
        profileId="perfil-exemplo"
        saved={[
          {
            ...item,
            application: { status: "aplicado" } as SavedJob["application"],
            job: { ...item.job, source: "devscout", url: null },
          },
        ]}
      />,
    );

    expect(screen.getByText("DevScout", { exact: true })).toBeTruthy();
    expect(
      screen.getByText(/Candidatura: aplicado · via DevScout/),
    ).toBeTruthy();
    expect(screen.getByText("Acompanhar candidatura")).toBeTruthy();
    // Sem o selo cru em minúsculas e sem o botão de candidatar de novo.
    expect(screen.queryByText("devscout", { exact: true })).toBeNull();
    expect(screen.queryByText("Já me candidatei")).toBeNull();
  });
});
