import { describe, expect, it, vi } from "vitest";

// O módulo é só para o servidor; no teste basta o marcador existir.
vi.mock("server-only", () => ({}));

const { avatarSvg } = await import("./avatar");

describe("avatarSvg", () => {
  it("devolve um SVG", () => {
    expect(avatarSvg("perfil-exemplo")).toMatch(/^<svg[\s>]/);
  });

  it("é determinístico: o mesmo id desenha sempre o mesmo boneco", () => {
    expect(avatarSvg("perfil-exemplo")).toBe(avatarSvg("perfil-exemplo"));
  });

  it("ids diferentes desenham bonecos diferentes", () => {
    expect(avatarSvg("perfil-a")).not.toBe(avatarSvg("perfil-b"));
  });

  it("remove o bloco de metadados com o texto de licença", () => {
    expect(avatarSvg("perfil-exemplo")).not.toMatch(/<metadata/);
  });
});
