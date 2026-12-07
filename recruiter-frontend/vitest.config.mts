import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Mesmo alias do tsconfig (`@/*`), para os testes importarem como o app.
export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL(".", import.meta.url)),
    },
  },
  test: {
    environment: "jsdom",
    setupFiles: ["./vitest.setup.ts"],
    include: ["**/*.test.{ts,tsx}"],
    exclude: ["node_modules", ".next"],
  },
});
