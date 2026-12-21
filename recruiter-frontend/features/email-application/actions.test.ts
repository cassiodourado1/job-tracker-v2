import { beforeEach, describe, expect, it, vi } from "vitest";
import * as api from "@/features/email-application/api";
import { uploadResumeFileAction } from "./actions";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/features/profile/api", () => ({ ApiError: class extends Error {} }));
vi.mock("@/features/email-application/api", () => ({
  uploadResumeFile: vi.fn(),
}));

/** Arquivo SINTÉTICO, como o formulário o entrega. */
function form(name: string, content: BlobPart): FormData {
  const data = new FormData();
  data.set("file", new File([content], name));

  return data;
}

beforeEach(() => {
  vi.resetAllMocks();
});

describe("uploadResumeFileAction", () => {
  it("manda os bytes exatos, em base64, com o nome do arquivo", async () => {
    vi.mocked(api.uploadResumeFile).mockResolvedValue({
      id: "pdf",
      version: 3,
      fileName: "curriculo.pdf",
      sizeBytes: 4,
      sha256: "x",
      createdAt: "2026-12-21T12:00:00.000Z",
    });
    const bytes = new Uint8Array([0x25, 0x50, 0xff, 0x00]);

    const result = await uploadResumeFileAction(
      "perfil-exemplo",
      form("curriculo.pdf", bytes),
    );

    expect(result).toEqual({ status: "ok", data: "curriculo.pdf, versão 3" });
    expect(api.uploadResumeFile).toHaveBeenCalledWith({
      profileId: "perfil-exemplo",
      fileName: "curriculo.pdf",
      contentBase64: Buffer.from(bytes).toString("base64"),
    });
  });

  it.each([
    ["sem arquivo", form("curriculo.pdf", ""), /Escolha o PDF/],
    ["outro formato", form("curriculo.docx", "x"), /arquivo \.pdf/],
    [
      "grande demais",
      form("curriculo.pdf", new Uint8Array(5 * 1024 * 1024 + 1)),
      /5 MB/,
    ],
  ])("recusa %s sem chamar a API", async (_name, data, message) => {
    const result = await uploadResumeFileAction("perfil-exemplo", data);

    expect(result).toMatchObject({
      status: "error",
      message: expect.stringMatching(message),
    });
    expect(api.uploadResumeFile).not.toHaveBeenCalled();
  });
});
