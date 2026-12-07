import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import type { StoredJobFit } from "@recruit/shared";
import { FitPanel } from "./fit-panel";

// As actions chamam a API no servidor; o teste só renderiza o painel.
vi.mock("@/features/job-fit/actions", () => ({
  analyzeJobFitAction: vi.fn(),
}));

/** Análise SINTÉTICA. */
function fit(origin: StoredJobFit["origin"]): StoredJobFit {
  return {
    verdict: "boa",
    summary: "Cobre o núcleo da vaga sintética.",
    strengths: [],
    gaps: [],
    analyzedAt: "2026-12-07T12:00:00.000Z",
    origin,
  };
}

function renderPanel(origin: StoredJobFit["origin"]) {
  return render(
    <FitPanel profileId="perfil-exemplo" jobId="vaga-exemplo" initial={fit(origin)} />,
  );
}

describe("FitPanel: quem fez a análise", () => {
  it("diz 'Analisada pelo Sol' quando a origem é sol", () => {
    renderPanel("sol");

    expect(screen.getByText(/Analisada pelo Sol/)).toBeTruthy();
  });

  it("não diz 'Sol' quando a origem é tela", () => {
    renderPanel("tela");

    expect(screen.getByText(/Analisada/)).toBeTruthy();
    expect(screen.queryByText(/Analisada pelo Sol/)).toBeNull();
  });

  it("mantém o texto do agente diário para a origem agente", () => {
    renderPanel("agente");

    expect(screen.getByText(/Analisada pelo agente diário/)).toBeTruthy();
    expect(screen.queryByText(/Analisada pelo Sol/)).toBeNull();
  });

  it("diz 'Analisada por código (sem IA)' quando a origem é codigo", () => {
    renderPanel("codigo");

    expect(screen.getByText(/Analisada por código \(sem IA\)/)).toBeTruthy();
    expect(screen.queryByText(/Analisada pelo Sol/)).toBeNull();
  });
});
