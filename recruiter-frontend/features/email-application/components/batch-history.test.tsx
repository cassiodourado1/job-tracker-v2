import { expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import type { EmailBatch, EmailBatchItem } from "@recruit/shared";
import { BatchHistory } from "./batch-history";

/** Dados SINTÉTICOS. */
const item: EmailBatchItem = {
  id: "item-1",
  jobUrl: "https://vagas.example/1",
  company: "Empresa 1",
  title: "Dev",
  state: "aceito",
  blocks: [],
  evidence: null,
  templateId: null,
  senderName: "Pessoa Exemplo",
  senderAddress: "pessoa@remetente.example",
  recipient: "vagas@empresa.example",
  subject: "Candidatura",
  body: "Olá",
  resume: {
    id: "pdf-1",
    version: 2,
    fileName: "curriculo.pdf",
    sha256: "x",
  },
  providerMessageId: "simulado-1",
  finishedAt: "2026-12-21T15:31:00.000Z",
  failure: null,
};

const batch = (change: Partial<EmailBatch>): EmailBatch => ({
  id: "lote",
  profileId: "perfil-exemplo",
  status: "confirmado",
  revision: "r",
  items: [item],
  balance: { limit: 10, used: 0, remaining: 10 },
  finished: true,
  createdAt: "2026-12-21T12:00:00.000Z",
  confirmedAt: "2026-12-21T15:30:00.000Z",
  ...change,
});

it("mostra o lote confirmado com hora, destino e resultado, e deixa a prévia de fora", () => {
  render(
    <BatchHistory
      batches={[
        batch({}),
        batch({ id: "previa", status: "previa", confirmedAt: null }),
      ]}
    />,
  );

  expect(screen.getAllByText(/21\/12\/2026, 12:30/)).toHaveLength(1);
  expect(
    screen.getByText("Empresa 1 · Dev: Enviada (simulado)"),
  ).toBeTruthy();
  expect(
    screen.getByText(
      "Para vagas@empresa.example, assunto “Candidatura”, anexo curriculo.pdf (v2)",
    ),
  ).toBeTruthy();
});
