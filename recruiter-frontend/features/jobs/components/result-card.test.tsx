import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { emptyResume, type JobSearchResult, type Resume } from "@recruit/shared";
import { ResultCard } from "./result-card";

// As actions chamam a API no servidor; o card só precisa renderizar.
vi.mock("@/features/jobs/actions", () => ({
  dismissJobAction: vi.fn(),
  markAppliedAction: vi.fn(),
  saveJobAction: vi.fn(),
  undismissJobAction: vi.fn(),
}));

// Tilt só anima o cartão; o teste não precisa do movimento.
vi.mock("@/components/motion", () => ({
  Tilt: ({ children }: { children: React.ReactNode }) => children,
}));

/** Vaga SINTÉTICA, no formato que o card recebe da busca. */
function job(stack: string[]): JobSearchResult {
  return {
    company: "Empresa Exemplo",
    title: "Vaga sintética avaliada",
    url: "https://exemplo.example/vaga/1",
    source: "github-velrino",
    description: null,
    stack,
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
    postedAt: null,
  };
}

/** Currículo SINTÉTICO com uma tecnologia citada. */
const cv: Resume = {
  ...emptyResume,
  summary: "Desenvolvi interfaces em React nos últimos anos.",
};

function renderCard(stack: string[], resume: Resume | null | undefined) {
  return render(
    <ResultCard
      profileId="perfil-exemplo"
      item={{ result: job(stack), saved: false }}
      resume={resume}
    />,
  );
}

describe("ResultCard: porcentagem de match por código", () => {
  it("mostra a porcentagem com o rótulo 'por código' quando dá para calcular", () => {
    // React achado, Go faltando: 1 de 2.
    renderCard(["React", "Go"], cv);

    expect(screen.getByText("50% de match · por código")).toBeTruthy();
  });

  it("mostra 100% quando o currículo cita toda a stack", () => {
    renderCard(["React"], cv);

    expect(screen.getByText("100% de match · por código")).toBeTruthy();
  });

  it("não mostra porcentagem quando a vaga não tem tecnologia reconhecível", () => {
    renderCard([], cv);

    expect(screen.queryByText(/de match/)).toBeNull();
  });

  it("não mostra porcentagem enquanto o perfil não está preenchido", () => {
    renderCard(["React"], emptyResume);

    expect(screen.queryByText(/de match/)).toBeNull();
  });

  it("não mostra porcentagem quando o card não recebe currículo, como na vaga colada por link", () => {
    renderCard(["React"], undefined);

    expect(screen.queryByText(/de match/)).toBeNull();
  });
});

describe("ResultCard: data de publicação", () => {
  it("vaga sem data aparece na busca com 'Data não informada'", () => {
    renderCard([], cv);

    expect(screen.getByText("Data não informada")).toBeTruthy();
    expect(screen.queryByText(/publicada/)).toBeNull();
  });

  it("vaga com data mostra a publicação, sem o rótulo de sem data", () => {
    render(
      <ResultCard
        profileId="perfil-exemplo"
        item={{
          result: { ...job([]), postedAt: new Date().toISOString() },
          saved: false,
        }}
        resume={cv}
      />,
    );

    expect(screen.getByText("publicada hoje")).toBeTruthy();
    expect(screen.queryByText("Data não informada")).toBeNull();
  });
});

describe("ResultCard: candidatura por email", () => {
  const show = (acceptsEmail: boolean) => {
    const picker = {
      isPicked: () => false,
      onToggle: vi.fn(),
      onApply: vi.fn(),
    };

    render(
      <ResultCard
        profileId="perfil-exemplo"
        item={{ result: job([]), saved: false, acceptsEmail }}
        picker={picker}
      />,
    );

    return picker;
  };

  it("mostra o selo e candidata direto, sem salvar", () => {
    const picker = show(true);

    expect(screen.getByText("Aceita candidatura por email")).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Candidatar só a esta vaga" }),
    );
    expect(picker.onApply).toHaveBeenCalledWith({
      jobUrl: "https://exemplo.example/vaga/1",
      company: "Empresa Exemplo",
      title: "Vaga sintética avaliada",
      source: "github-velrino",
    });
    expect(picker.onToggle).not.toHaveBeenCalled();
  });

  it("o checkbox de marcação continua em todo card; sem selo, sem candidatura direta", () => {
    const picker = show(false);

    expect(screen.queryByText("Aceita candidatura por email")).toBeNull();
    expect(screen.queryByRole("button", { name: "Candidatar só a esta vaga" })).toBeNull();

    fireEvent.click(screen.getByRole("checkbox", { name: "Candidatar por email" }));
    expect(picker.onToggle).toHaveBeenCalledTimes(1);
  });
});
