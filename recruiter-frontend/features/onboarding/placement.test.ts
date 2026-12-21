import { expect, it } from "vitest";
import { placeCard, spotlightOf } from "./placement";

const view = { width: 1300, height: 800 };
const card = { width: 384, height: 260 };

const overlaps = (
  a: { left: number; top: number; width: number; height: number },
  b: { left: number; top: number; width: number; height: number },
) =>
  a.left < b.left + b.width &&
  b.left < a.left + a.width &&
  a.top < b.top + b.height &&
  b.top < a.top + a.height;

it("sem alvo, centraliza", () => {
  expect(placeCard(null, card, view)).toEqual({ left: 458, top: 270 });
});

it.each([
  ["embaixo", { left: 100, top: 100, width: 600, height: 200 }],
  ["em cima", { left: 100, top: 500, width: 600, height: 250 }],
  ["à direita", { left: 20, top: 20, width: 500, height: 760 }],
  ["à esquerda", { left: 700, top: 20, width: 580, height: 760 }],
])("cabendo %s, não cobre o destaque nem sai da tela", (_, target) => {
  const spot = spotlightOf(target, view);
  const at = { ...placeCard(spot, card, view), ...card };

  expect(overlaps(at, spot)).toBe(false);
  expect(at.left).toBeGreaterThanOrEqual(0);
  expect(at.top).toBeGreaterThanOrEqual(0);
  expect(at.left + at.width).toBeLessThanOrEqual(view.width);
  expect(at.top + at.height).toBeLessThanOrEqual(view.height);
});

it("no celular, com alvo mais alto que a tela, fica na base e o destaque não vaza", () => {
  const phone = { width: 390, height: 844 };
  const small = { width: 366, height: 300 };
  const spot = spotlightOf(
    { left: 24, top: 136, width: 342, height: 1500 },
    phone,
  );

  expect(spot.top + spot.height).toBeLessThanOrEqual(phone.height);
  expect(placeCard(spot, small, phone)).toEqual({ left: 12, top: 532 });
});
