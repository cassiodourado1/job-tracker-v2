import { describe, expect, it } from "vitest";
import {
  addAds,
  removeAds,
  toggleAd,
  type AdSelection,
  type SelectedAd,
} from "@/features/email-application/selection";

/** Anúncios SINTÉTICOS. */
const ad = (n: number): SelectedAd => ({
  jobUrl: `https://vagas.example/${n}`,
  company: `Empresa ${n}`,
  title: "Pessoa Desenvolvedora",
  source: "fonte-exemplo",
});

const urls = (selection: AdSelection) => [...selection.keys()];

describe("seleção de anúncios", () => {
  it("começa sem nada e marca e desmarca um anúncio por vez", () => {
    const empty: AdSelection = new Map();
    const one = toggleAd(empty, ad(1));

    expect(urls(one)).toEqual([ad(1).jobUrl]);
    expect(urls(toggleAd(one, ad(1)))).toEqual([]);
  });

  it("não muda a seleção anterior ao marcar (cada passo é um valor novo)", () => {
    const before = toggleAd(new Map(), ad(1));

    toggleAd(before, ad(2));

    expect(urls(before)).toEqual([ad(1).jobUrl]);
  });

  it("selecionar a página não repete os anúncios já marcados", () => {
    const picked = toggleAd(new Map(), ad(1));
    const page = addAds(picked, [ad(1), ad(2), ad(3)]);

    expect(urls(page)).toEqual([ad(1), ad(2), ad(3)].map((a) => a.jobUrl));
    expect(page.get(ad(1).jobUrl)).toBe(picked.get(ad(1).jobUrl));
  });

  it("marcar um anúncio de um card não marca os outros da mesma vaga", () => {
    // Mesma empresa e título, URLs diferentes: três anúncios, uma marcação.
    const variants = [ad(1), ad(2), ad(3)];
    const picked = toggleAd(new Map(), variants[1]);

    expect(urls(picked)).toEqual([variants[1].jobUrl]);
  });

  it("tirar da revisão remove só as URLs pedidas", () => {
    const full = addAds(new Map(), [ad(1), ad(2), ad(3)]);

    expect(urls(removeAds(full, [ad(2).jobUrl]))).toEqual([
      ad(1).jobUrl,
      ad(3).jobUrl,
    ]);
  });
});
