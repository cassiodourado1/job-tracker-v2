import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// O env valida no momento do import, então cada teste carrega o módulo de novo.
beforeEach(() => {
  vi.resetModules();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("env", () => {
  it("aceita API_URL com endereço http", async () => {
    vi.stubEnv("API_URL", "http://127.0.0.1:3333");

    const { env } = await import("./env");

    expect(env.API_URL).toBe("http://127.0.0.1:3333");
  });

  it("recusa API_URL vazia, com a variável apontada no erro", async () => {
    vi.stubEnv("API_URL", "");

    await expect(import("./env")).rejects.toThrow(
      /Variáveis de ambiente inválidas:[\s\S]*API_URL/,
    );
  });

  it("recusa API_URL que não é uma URL", async () => {
    vi.stubEnv("API_URL", "não é uma url");

    await expect(import("./env")).rejects.toThrow("API_URL");
  });
});
