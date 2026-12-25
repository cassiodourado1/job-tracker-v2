import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { EmailBatchItem, EmailSetup } from "@recruit/shared";
import * as actions from "@/features/email-application/actions";
import { BatchReview } from "./batch-review";

vi.mock("@/features/email-application/actions", () => ({
  loadEmailSetupAction: vi.fn(),
  previewBatchAction: vi.fn(),
  confirmBatchAction: vi.fn(),
  cancelBatchAction: vi.fn(),
  getBatchAction: vi.fn(),
}));

const balance = { limit: 10, used: 0, remaining: 10 };

/** Configuração SINTÉTICA. */
const setup: EmailSetup = {
  settings: {
    senderName: "Pessoa Exemplo",
    senderAddress: "pessoa@remetente.example",
    signature: "",
    dailyLimit: 10,
  },
  balance,
  templates: [
    {
      id: "pt",
      name: "Front PT",
      role: "Front-end",
      language: "pt",
      subject: "Candidatura",
      body: "Olá",
      resumeFileId: "pdf-1",
      updatedAt: "2026-12-21T12:00:00.000Z",
    },
    {
      id: "en",
      name: "Back EN",
      role: "Backend",
      language: "en",
      subject: "Application",
      body: "Hello",
      resumeFileId: null,
      updatedAt: "2026-12-21T12:00:00.000Z",
    },
  ],
  resumeFiles: [
    {
      id: "pdf-1",
      version: 1,
      fileName: "curriculo.pdf",
      sizeBytes: 10,
      sha256: "x",
      createdAt: "2026-12-21T12:00:00.000Z",
    },
    {
      id: "pdf-2",
      version: 2,
      fileName: "resume.pdf",
      sizeBytes: 10,
      sha256: "y",
      createdAt: "2026-12-21T12:00:00.000Z",
    },
  ],
};

const ads = [1, 2].map((n) => ({
  jobUrl: `https://vagas.example/${n}`,
  company: `Empresa ${n}`,
  title: "Dev",
  source: "x",
}));

const item = (n: number, change: Partial<EmailBatchItem>): EmailBatchItem => ({
  id: `item-${n}`,
  state: "pronto",
  blocks: [],
  jobUrl: `https://vagas.example/${n}`,
  company: `Empresa ${n}`,
  title: "Dev",
  evidence: null,
  templateId: "pt",
  senderName: "Pessoa Exemplo",
  senderAddress: "pessoa@remetente.example",
  recipient: `vagas${n}@empresa.example`,
  subject: "Candidatura",
  body: "Olá",
  resume: null,
  providerMessageId: null,
  failure: null,
  finishedAt: null,
  ...change,
});

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(actions.loadEmailSetupAction).mockResolvedValue({
    status: "ok",
    data: setup,
  });
});

describe("BatchReview", () => {
  it("com o Gmail ligado, a revisão diz que o envio é real, não simulado", async () => {
    vi.mocked(actions.loadEmailSetupAction).mockResolvedValue({
      status: "ok",
      data: { ...setup, transportMode: "gmail" },
    });
    render(
      <BatchReview
        profileId="perfil"
        ads={ads}
        onRemove={vi.fn()}
        onSent={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(await screen.findByText(/Envio real pelo Gmail/)).toBeTruthy();
    expect(screen.queryByText(/Envio simulado/)).toBeNull();
  });

  it("usa o modelo do lote, salvo na vaga em que você escolheu outro", async () => {
    vi.mocked(actions.previewBatchAction).mockResolvedValue({
      status: "ok",
      data: {
        id: "lote",
        profileId: "perfil",
        status: "previa",
        revision: "r",
        items: [
          item(1, {
            subject: "Vaga 1",
            evidence: {
              address: "vagas1@empresa.example",
              excerpt: "Envie o CV",
              sourceUrl: "https://vagas.example/1",
              requiredSubject: "Vaga 1",
              checkedAt: "2026-12-21T12:00:00.000Z",
            },
          }),
          item(2, {
            state: "bloqueado",
            templateId: "en",
            body: "Hello [falta: link do portfólio]",
            blocks: [{ reason: "variavel_ausente", detail: "portfolio" }],
          }),
        ],
        balance,
        finished: false,
        createdAt: "2026-12-21T12:00:00.000Z",
        confirmedAt: null,
      },
    });
    render(
      <BatchReview
        profileId="perfil"
        ads={ads}
        onRemove={vi.fn()}
        onSent={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    fireEvent.change(await screen.findByLabelText("Modelo para Empresa 2, Dev"), {
      target: { value: "en" },
    });
    fireEvent.change(screen.getByLabelText("Currículo para Empresa 2, Dev"), {
      target: { value: "pdf-2" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Ver prévia de 2 vagas" }));

    await waitFor(() =>
      expect(actions.previewBatchAction).toHaveBeenCalledWith({
        profileId: "perfil",
        items: [
          { jobUrl: ads[0].jobUrl, templateId: "pt", adjustments: {} },
          {
            jobUrl: ads[1].jobUrl,
            templateId: "en",
            adjustments: { resumeFileId: "pdf-2" },
          },
        ],
      }),
    );
    expect(await screen.findByText(/exigido pelo anúncio/)).toBeTruthy();
    expect(screen.getByText("Modelo: Back EN")).toBeTruthy();
    expect(
      screen.getByText("Falta preencher no perfil: link do portfólio"),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Enviar 1 candidatura" }),
    ).toBeTruthy();
    expect(actions.confirmBatchAction).not.toHaveBeenCalled();
  });
});
