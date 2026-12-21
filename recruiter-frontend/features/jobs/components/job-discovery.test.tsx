import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import {
  defaultJobPreferences,
  emptyResume,
  type DiscoverResult,
  type DiscoveredJob,
} from "@recruit/shared";
import * as jobActions from "@/features/jobs/actions";
import { JobDiscovery } from "./job-discovery";

vi.mock("@/features/jobs/actions", () => ({
  discoverAction: vi.fn(),
  extractJobAction: vi.fn(),
}));
vi.mock("@/features/profile/actions", () => ({
  saveProfileAction: vi.fn(),
}));
vi.mock("@/features/email-application/components/batch-review", () => ({
  BatchReview: () => null,
}));

/** Anúncio SINTÉTICO. `eligible` é o que o servidor calcula para o selo. */
function job(n: number, eligible: boolean): DiscoveredJob {
  return {
    company: `Empresa ${n}`,
    title: "Dev sintético",
    url: `https://vagas.example/${n}`,
    source: "crawler-solides",
    description: null,
    stack: [],
    requirements: [],
    benefits: [],
    seniority: null,
    workModel: null,
    contractType: null,
    location: "Brasil",
    salaryMin: null,
    salaryMax: null,
    salaryCurrency: null,
    weeklyHours: null,
    postedAt: null,
    others: [],
    acceptsEmail: eligible,
  };
}

function resultOf(items: DiscoveredJob[]): DiscoverResult {
  return {
    items,
    nextCursor: null,
    total: items.length,
    exhausted: null,
    failedSources: [],
    byState: [],
  } as unknown as DiscoverResult;
}

const discover = vi.mocked(jobActions.discoverAction);

beforeEach(() => {
  vi.resetAllMocks();
  window.sessionStorage.clear();
  // A lista pede o lote seguinte ao chegar no fim; aqui não há próximo lote.
  globalThis.IntersectionObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof IntersectionObserver;
});

function renderDiscovery() {
  return render(
    <JobDiscovery
      profileId="perfil-sintetico"
      query=""
      preferences={defaultJobPreferences}
      resume={emptyResume}
      savedUrls={[]}
      savedCount={0}
      drill={{}}
    />,
  );
}

describe("JobDiscovery: candidatura por email", () => {
  it("põe o selo só no anúncio elegível e mantém a seleção numa nova busca", async () => {
    discover.mockResolvedValue({
      status: "success",
      result: resultOf([job(1, true), job(2, false)]),
    });
    renderDiscovery();

    fireEvent.click(screen.getByRole("button", { name: "Buscar" }));

    expect(await screen.findAllByText("Aceita candidatura por email")).toHaveLength(1);

    const boxes = await screen.findAllByRole("checkbox", {
      name: "Candidatar por email",
    });

    // Todo card tem o checkbox, elegível ou não: a regra de envio é a revisão.
    expect(boxes).toHaveLength(2);
    fireEvent.click(boxes[0]);
    fireEvent.click(boxes[1]);
    expect(
      screen.getByText("2 vagas marcadas para candidatura por email."),
    ).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Buscar" }));

    await waitFor(() => expect(discover).toHaveBeenCalledTimes(2));
    await screen.findAllByText("Aceita candidatura por email");
    expect(
      screen.getByText("2 vagas marcadas para candidatura por email."),
    ).toBeTruthy();
    for (const box of await screen.findAllByRole("checkbox", {
      name: "Candidatar por email",
    })) {
      expect((box as HTMLInputElement).checked).toBe(true);
    }
    // Fluxo inteiro com consultas por papel no DOM da tela: lento no jsdom.
  }, 30_000);

  it("a marcação sobrevive a recarregar a página", async () => {
    discover.mockResolvedValue({
      status: "success",
      result: resultOf([job(1, true)]),
    });
    const first = renderDiscovery();

    fireEvent.click(screen.getByRole("button", { name: "Buscar" }));
    fireEvent.click(
      await screen.findByRole("checkbox", { name: "Candidatar por email" }),
    );
    first.unmount();
    renderDiscovery();

    expect(
      screen.getByText("1 vaga marcada para candidatura por email."),
    ).toBeTruthy();
  }, 30_000);

  it("o filtro pede só os que aceitam email ao servidor, sem tirar as marcações", async () => {
    discover.mockResolvedValue({
      status: "success",
      result: resultOf([job(1, true), job(2, false)]),
    });
    renderDiscovery();

    fireEvent.click(screen.getByRole("button", { name: "Buscar" }));
    const boxes = await screen.findAllByRole("checkbox", {
      name: "Candidatar por email",
    });

    fireEvent.click(boxes[1]);
    expect(
      screen.getByText("1 vaga marcada para candidatura por email."),
    ).toBeTruthy();

    discover.mockResolvedValue({
      status: "success",
      result: resultOf([job(1, true)]),
    });
    fireEvent.click(screen.getByRole("checkbox", { name: "Só as que aceitam email" }));

    await waitFor(() =>
      expect(discover).toHaveBeenLastCalledWith(
        expect.objectContaining({ emailOnly: true }),
      ),
    );
    // Só o elegível aparece; a marcação da vaga escondida continua contada.
    await waitFor(() =>
      expect(
        screen.queryAllByRole("checkbox", { name: "Candidatar por email" }),
      ).toHaveLength(1),
    );
    expect(
      screen.getByText("1 vaga marcada para candidatura por email."),
    ).toBeTruthy();
  }, 30_000);
});
