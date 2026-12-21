import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { STARTER_TEXT, type EmailSetup } from "@recruit/shared";
import * as actions from "@/features/email-application/actions";
import { EmailSetupPanel } from "./email-setup-panel";

// As actions chamam a API no servidor; aqui interessa o que a tela pede.
vi.mock("@/features/email-application/actions", () => ({
  saveSettingsAction: vi.fn(),
  saveTemplateAction: vi.fn(),
  duplicateTemplateAction: vi.fn(),
  deleteTemplateAction: vi.fn(),
  previewTemplateAction: vi.fn(),
  uploadResumeFileAction: vi.fn(),
}));

const empty: EmailSetup = {
  settings: null,
  balance: { limit: 0, used: 0, remaining: 0 },
  templates: [],
  resumeFiles: [],
};

/** Configuração SINTÉTICA. */
const configured: EmailSetup = {
  settings: {
    senderName: "Pessoa Exemplo",
    senderAddress: "pessoa@remetente.example",
    signature: "{sender_name}",
    dailyLimit: 10,
  },
  balance: { limit: 10, used: 3, remaining: 7 },
  templates: [
    {
      id: "modelo-1",
      name: "Front-end sênior",
      role: "Front-end",
      language: "pt",
      subject: "Candidatura para {job_title}",
      body: "Olá, {company}.",
      resumeFileId: "pdf-2",
      updatedAt: "2026-12-21T12:00:00.000Z",
    },
  ],
  resumeFiles: [
    {
      id: "pdf-2",
      version: 2,
      fileName: "curriculo.pdf",
      sizeBytes: 2048,
      sha256: "x",
      createdAt: "2026-12-21T12:00:00.000Z",
    },
  ],
};

const show = (setup: EmailSetup) =>
  render(
    <EmailSetupPanel
      profileId="perfil-exemplo"
      profileName="Pessoa Exemplo"
      setup={setup}
    />,
  );

beforeEach(() => {
  vi.resetAllMocks();
});

describe("EmailSetupPanel", () => {
  it("sem configuração, abre com o nome do perfil e sem inventar email", () => {
    show(empty);

    expect(screen.getByLabelText<HTMLInputElement>("Nome").value).toBe(
      "Pessoa Exemplo",
    );
    expect(screen.getByLabelText<HTMLInputElement>("Email").value).toBe("");
    expect(screen.getByText(/Nenhum modelo ainda/)).toBeTruthy();
  });

  it("mostra o saldo e o PDF certo de cada modelo", () => {
    show(configured);

    expect(screen.getByText(/Saldo de hoje: 7 de 10\./)).toBeTruthy();
    expect(screen.getByText(/Anexa curriculo\.pdf, versão 2/)).toBeTruthy();
  });

  it("salva o teto como número e mostra o erro no campo", async () => {
    vi.mocked(actions.saveSettingsAction).mockResolvedValue({
      status: "error",
      message: "Confira os campos.",
      fieldErrors: { dailyLimit: "O máximo é 50" },
    });
    show(configured);

    fireEvent.change(screen.getByLabelText(/Máximo de emails por dia/), {
      target: { value: "80" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Salvar remetente" }));

    expect(await screen.findByText("O máximo é 50")).toBeTruthy();
    expect(actions.saveSettingsAction).toHaveBeenCalledWith(
      expect.objectContaining({ profileId: "perfil-exemplo", dailyLimit: 80 }),
    );
  });

  it("a prévia diz por que não sairia, e some quando o texto muda", async () => {
    vi.mocked(actions.previewTemplateAction).mockResolvedValue({
      status: "ok",
      data: {
        from: "Pessoa Exemplo <pessoa@remetente.example>",
        subject: "Candidatura para Front-end",
        body: "Veja {portfolio}",
        resumeFileName: "curriculo.pdf",
        blocks: [{ reason: "variavel_ausente", detail: "portfolio" }],
      },
    });
    show(configured);

    fireEvent.click(
      screen.getByRole("button", { name: "Editar Front-end sênior" }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Ver com vaga de exemplo" }),
    );
    expect(
      await screen.findByText("Falta preencher no perfil: link do portfólio"),
    ).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Mensagem"), {
      target: { value: "Outro texto" },
    });
    expect(screen.queryByLabelText("Prévia da mensagem")).toBeNull();
    expect(actions.saveTemplateAction).not.toHaveBeenCalled();
  });

  it("insere a variável onde está o cursor, sem digitar chaves", () => {
    show(configured);
    fireEvent.click(
      screen.getByRole("button", { name: "Editar Front-end sênior" }),
    );

    const body = screen.getByLabelText<HTMLTextAreaElement>("Mensagem");
    const group = within(
      screen.getByRole("group", { name: "Inserir variável em Mensagem" }),
    );

    // Sem ter clicado no campo, entra no fim.
    fireEvent.click(group.getByRole("button", { name: "+ Seu nome" }));
    expect(body.value).toBe("Olá, {company}.{sender_name}");

    fireEvent.focus(body);
    body.setSelectionRange(3, 3);
    fireEvent.click(group.getByRole("button", { name: "+ Cargo da vaga" }));
    expect(body.value).toBe("Olá{job_title}, {company}.{sender_name}");

    // Link não cabe no assunto, e a tela nem oferece.
    expect(
      within(
        screen.getByRole("group", { name: "Inserir variável em Assunto" }),
      ).queryByRole("button", { name: "+ Link do GitHub" }),
    ).toBeNull();
  });

  it("modelo novo já vem escrito, no idioma escolhido, sem apagar o que você mudou", () => {
    show(empty);
    fireEvent.click(screen.getByRole("button", { name: "Novo modelo" }));

    const subject = screen.getByLabelText<HTMLInputElement>("Assunto");
    const body = screen.getByLabelText<HTMLTextAreaElement>("Mensagem");
    expect(body.value).toBe(STARTER_TEXT.pt.body);

    fireEvent.change(subject, { target: { value: "Meu assunto" } });
    fireEvent.change(screen.getByLabelText("Idioma"), {
      target: { value: "en" },
    });
    expect(body.value).toBe(STARTER_TEXT.en.body);
    expect(subject.value).toBe("Meu assunto");
  });

  it("apagar pede confirmação", async () => {
    vi.mocked(actions.deleteTemplateAction).mockResolvedValue({
      status: "ok",
      data: undefined,
    });
    show(configured);

    fireEvent.click(
      screen.getByRole("button", { name: "Apagar Front-end sênior" }),
    );
    expect(actions.deleteTemplateAction).not.toHaveBeenCalled();

    fireEvent.click(
      screen.getByRole("button", { name: "Confirmar: apagar Front-end sênior" }),
    );
    await waitFor(() =>
      expect(actions.deleteTemplateAction).toHaveBeenCalledWith(
        "modelo-1",
        "perfil-exemplo",
      ),
    );
  });
});
