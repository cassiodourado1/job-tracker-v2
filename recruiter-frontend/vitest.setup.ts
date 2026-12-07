import { afterEach } from "vitest";
import { cleanup } from "@testing-library/react";

// O Vitest não expõe `afterEach` global, então a limpeza automática do
// Testing Library não roda: sem isto, o DOM de um teste vaza para o seguinte.
afterEach(() => {
  cleanup();
});
