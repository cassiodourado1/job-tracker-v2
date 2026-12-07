import { describe, expect, it } from "vitest";
import { safeExternalUrl } from "./safe-url";

describe("safeExternalUrl", () => {
  it("devolve a própria URL quando é http ou https", () => {
    expect(safeExternalUrl("https://exemplo.example/vaga/1")).toBe(
      "https://exemplo.example/vaga/1",
    );
    expect(safeExternalUrl("http://exemplo.example/vaga/2")).toBe(
      "http://exemplo.example/vaga/2",
    );
  });

  it("aceita o protocolo em maiúsculas", () => {
    expect(safeExternalUrl("HTTPS://exemplo.example/vaga/3")).toBe(
      "HTTPS://exemplo.example/vaga/3",
    );
  });

  it("recusa esquemas que executam ou carregam conteúdo", () => {
    expect(safeExternalUrl("javascript:alert(1)")).toBeNull();
    expect(safeExternalUrl("data:text/html,<script>alert(1)</script>")).toBeNull();
    expect(safeExternalUrl("file:///etc/passwd")).toBeNull();
    expect(safeExternalUrl("ftp://exemplo.example/vaga")).toBeNull();
  });

  it("devolve null para vazio, nulo e indefinido", () => {
    expect(safeExternalUrl("")).toBeNull();
    expect(safeExternalUrl(null)).toBeNull();
    expect(safeExternalUrl(undefined)).toBeNull();
  });

  it("devolve null para texto que não é URL, inclusive caminho relativo", () => {
    expect(safeExternalUrl("não é uma url")).toBeNull();
    expect(safeExternalUrl("/vaga/4")).toBeNull();
  });
});
