import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { TOUR_STEPS } from "@/features/onboarding/steps";
import { GuidedTour } from "./guided-tour";
import { RestartTourButton } from "./restart-tour-button";

const nav = vi.hoisted(() => ({ push: vi.fn(), pathname: "/" }));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: nav.push }),
  usePathname: () => nav.pathname,
}));

// O jsdom não implementa a parte modal do <dialog>.
beforeEach(() => {
  window.localStorage.clear();
  nav.push.mockReset();
  nav.pathname = "/";
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
    this.dispatchEvent(new Event("close"));
  };
});

const total = TOUR_STEPS.length;
const dialog = () => document.querySelector("dialog")!;
// Por texto, e não por papel: `getByRole` calcula o estilo da árvore inteira, e
// são dezenas de cliques. Os papéis estão num teste só deles.
const click = (name: string) =>
  fireEvent.click(screen.getByText(name, { selector: "button" }));
const at = (n: number) => {
  expect(screen.getByText(`Etapa ${n} de ${total}`)).toBeTruthy();
  expect(
    screen.getByText(TOUR_STEPS[n - 1].title, { selector: "h2" }),
  ).toBeTruthy();
};

describe("GuidedTour", () => {
  it("abre sozinho no primeiro acesso, com o foco no título", () => {
    render(<GuidedTour hasProfile />);

    expect(dialog().open).toBe(true);
    at(1);
    expect(document.activeElement?.textContent).toBe(TOUR_STEPS[0].title);
    expect(screen.queryByText("Voltar")).toBeNull();
  });

  it("é um diálogo com nome e descrição para o leitor de tela", () => {
    render(<GuidedTour hasProfile />);

    const named = screen.getByRole("dialog", { name: TOUR_STEPS[0].title });
    const described = named.getAttribute("aria-describedby")!;

    expect(document.getElementById(described)?.textContent).toContain(
      TOUR_STEPS[0].text,
    );
    expect(screen.getByRole("button", { name: "Próximo" })).toBeTruthy();
  });

  it("avança por todas as etapas, abre a tela de cada uma e volta", () => {
    const { rerender } = render(<GuidedTour hasProfile />);

    for (let n = 2; n <= total; n += 1) {
      const { path } = TOUR_STEPS[n - 1];
      const before = nav.pathname;

      nav.push.mockClear();
      click("Próximo");
      at(n);

      if (path && path !== before) {
        expect(nav.push).toHaveBeenCalledExactlyOnceWith(path);
        nav.pathname = path;
        rerender(<GuidedTour hasProfile />);
      } else {
        expect(nav.push).not.toHaveBeenCalled();
      }
    }

    expect(screen.queryByText("Pular")).toBeNull();
    click("Voltar");
    at(total - 1);
    expect(nav.push).toHaveBeenLastCalledWith(TOUR_STEPS[total - 2].path);
  });

  it("anda também pelas setas do teclado, sem concluir sem querer", () => {
    render(<GuidedTour hasProfile />);

    fireEvent.keyDown(dialog(), { key: "ArrowLeft" });
    at(1);

    for (let n = 1; n <= total; n += 1) {
      fireEvent.keyDown(dialog(), { key: "ArrowRight" });
    }

    at(total);
    fireEvent.keyDown(dialog(), { key: "ArrowLeft" });
    at(total - 1);
  });

  it.each([
    ["concluir", () => {
      for (let n = 1; n < total; n += 1) click("Próximo");
      click("Concluir");
    }],
    ["pular", () => click("Pular")],
    ["Esc", () => act(() => dialog().close())],
  ])("%s fecha e não deixa o tour voltar sozinho", (_, leave) => {
    const first = render(<GuidedTour hasProfile />);

    leave();
    expect(dialog().open).toBe(false);
    expect(dialog().childElementCount).toBe(0);

    first.unmount();
    render(<GuidedTour hasProfile />);
    expect(dialog().open).toBe(false);
  });

  it("Esc de verdade (cancel e close nativos) grava visto e não volta no reload", () => {
    const first = render(<GuidedTour hasProfile />);

    // O navegador fecha sozinho no Esc: dispara `cancel`, fecha e dispara
    // `close`, sem passar por close().
    act(() => {
      dialog().dispatchEvent(new Event("cancel", { cancelable: true }));
      dialog().open = false;
      dialog().dispatchEvent(new Event("close"));
    });

    expect(window.localStorage.getItem("tour:primeiro-acesso")).toBe("visto");
    expect(dialog().childElementCount).toBe(0);

    first.unmount();
    render(<GuidedTour hasProfile />);
    expect(dialog().open).toBe(false);
  });

  it("reabre do começo pelo botão, mesmo já visto", () => {
    render(
      <>
        <GuidedTour hasProfile />
        <RestartTourButton />
      </>,
    );
    click("Próximo");
    click("Pular");

    click("Rever o tour do Job Tracker");
    expect(dialog().open).toBe(true);
    at(1);
  });

  it("não abre sozinho se o navegador não guarda nada", () => {
    const read = vi
      .spyOn(Storage.prototype, "getItem")
      .mockImplementation(() => {
        throw new Error("bloqueado");
      });

    render(<GuidedTour hasProfile />);
    expect(dialog().open).toBe(false);
    read.mockRestore();
  });

  it("sem perfil, dá lugar ao modal de perfil e continua quando houver um", () => {
    const { rerender } = render(<GuidedTour hasProfile={false} />);

    at(1);
    click("Próximo");
    expect(dialog().open).toBe(false);
    // Esperando não é dispensado: recarregar a página ainda mostra o tour.
    expect(window.localStorage.length).toBe(0);

    rerender(<GuidedTour hasProfile />);
    expect(dialog().open).toBe(true);
    at(2);
  });

  it("segue sem destaque se o elemento não existe, e destaca se ele chegar", async () => {
    render(<GuidedTour hasProfile />);
    click("Próximo");

    await waitFor(() => expect(dialog().querySelector("[style]")).toBeTruthy());
    expect(document.querySelector("[data-tour-spotlight]")).toBeNull();

    const late = document.createElement("div");
    late.dataset.tour = TOUR_STEPS[1].target;
    late.getBoundingClientRect = () => new DOMRect(100, 200, 300, 50);
    document.body.append(late);

    await waitFor(() =>
      expect(document.querySelector("[data-tour-spotlight]")).toBeTruthy(),
    );

    late.remove();
    await waitFor(() =>
      expect(document.querySelector("[data-tour-spotlight]")).toBeNull(),
    );
    click("Próximo");
    at(3);
  });
});
