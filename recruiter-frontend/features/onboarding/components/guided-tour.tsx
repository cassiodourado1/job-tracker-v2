"use client";

import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
} from "react";
import { usePathname, useRouter } from "next/navigation";
import {
  placeCard,
  spotlightOf,
  type Box,
} from "@/features/onboarding/placement";
import { TOUR_STEPS } from "@/features/onboarding/steps";
import {
  markTourSeen,
  onTourStart,
  wasTourSeen,
} from "@/features/onboarding/tour-state";

/** Altura do cabeçalho fixo mais a das abas de Vagas, com uma folga. */
const STICKY_TOP = 136;

interface Layout {
  spot: Box | null;
  card: { left: number; top: number };
}

const noSubscription = () => () => {};

/**
 * Tour do primeiro acesso: uma camada sobre o app, que não muda nada nele.
 *
 * É um `<dialog>` modal, e é dele que vêm de graça o foco preso no balão, o
 * resto da tela inerte (o tour não clica nem envia nada por você), o Esc e a
 * volta do foco ao fechar.
 *
 * Vive no layout, então sobrevive à navegação entre as telas das etapas.
 */
export function GuidedTour({ hasProfile }: { hasProfile: boolean }) {
  const router = useRouter();
  const pathname = usePathname();
  const titleId = useId();
  const textId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);

  const seen = useSyncExternalStore(noSubscription, wasTourSeen, () => true);
  /** `null`: ninguém abriu nem fechou ainda; vale o "já vi" do navegador. */
  const [choice, setChoice] = useState<boolean | null>(null);
  const [index, setIndex] = useState(0);
  const [layout, setLayout] = useState<Layout | null>(null);

  // Sem perfil nenhuma tela tem conteúdo: depois das boas-vindas o tour sai da
  // frente do modal de perfil e continua sozinho quando houver um escolhido.
  const waitingProfile = index > 0 && !hasProfile;
  const visible = (choice ?? !seen) && !waitingProfile;
  const step = TOUR_STEPS[index];
  const last = index === TOUR_STEPS.length - 1;

  useEffect(
    () =>
      onTourStart(() => {
        setIndex(0);
        setChoice(true);
      }),
    [],
  );

  useEffect(() => {
    const dialog = dialogRef.current;

    if (!dialog) {
      return;
    }

    if (visible && !dialog.open) {
      dialog.showModal();
    } else if (!visible && dialog.open) {
      dialog.close();
    }
  }, [visible]);

  // O foco vai ao título a cada etapa: é o que faz o leitor de tela anunciar o
  // conteúdo novo, e Tab segue dali para os botões.
  useEffect(() => {
    if (visible) {
      titleRef.current?.focus({ preventScroll: true });
    }
  }, [visible, index]);

  // Um quadro por vez, só com o tour aberto. Cobre de uma vez o que mexe na
  // posição do alvo: a tela que ainda carrega, a animação de entrada, rolagem e
  // redimensionamento. Alvo ausente não trava: o balão fica no centro, e o
  // destaque aparece se ele chegar depois.
  useEffect(() => {
    if (!visible) {
      return;
    }

    let frame = 0;
    let scrolled = false;

    const track = () => {
      const card = cardRef.current;
      const node = step.target
        ? document.querySelector(`[data-tour="${step.target}"]`)
        : null;

      if (card) {
        const view = {
          width: document.documentElement.clientWidth,
          height: window.innerHeight,
        };
        const size = { width: card.offsetWidth, height: card.offsetHeight };
        const rect = node?.getBoundingClientRect();
        const found = rect && rect.width > 0 && rect.height > 0 ? rect : null;

        if (found && !scrolled) {
          scrolled = true;

          if (
            found.top < STICKY_TOP ||
            found.bottom > view.height - size.height
          ) {
            window.scrollBy({ top: found.top - STICKY_TOP });
          }
        }

        const spot = found ? spotlightOf(found, view) : null;
        const next = { spot, card: placeCard(spot, size, view) };

        setLayout((current) => (sameLayout(current, next) ? current : next));
      }

      frame = requestAnimationFrame(track);
    };

    frame = requestAnimationFrame(track);

    return () => cancelAnimationFrame(frame);
  }, [visible, step]);

  const finish = useCallback(() => {
    markTourSeen();
    setChoice(false);
    setIndex(0);
    setLayout(null);
  }, []);

  // Esc é um pedido de fechar (`cancel`) seguido do fechamento nativo (`close`),
  // sem passar por close(). Ouvintes nativos, como nos outros modais do app,
  // garantem que ele também grave "visto", igual a Pular e Concluir.
  useEffect(() => {
    const dialog = dialogRef.current;

    if (!dialog) {
      return;
    }

    const dismiss = () => {
      if (visible) {
        finish();
      }
    };

    dialog.addEventListener("cancel", dismiss);
    dialog.addEventListener("close", dismiss);

    return () => {
      dialog.removeEventListener("cancel", dismiss);
      dialog.removeEventListener("close", dismiss);
    };
  }, [visible, finish]);

  const goTo = (next: number) => {
    const { path } = TOUR_STEPS[next];

    setIndex(next);

    if (path && path !== pathname) {
      router.push(path);
    }
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "ArrowRight" && !last) {
      goTo(index + 1);
    } else if (event.key === "ArrowLeft" && index > 0) {
      goTo(index - 1);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      data-print-hide
      aria-labelledby={titleId}
      aria-describedby={textId}
      onKeyDown={onKeyDown}
      className="fixed inset-0 m-0 h-dvh max-h-none w-screen max-w-none overflow-hidden bg-transparent p-0 backdrop:bg-transparent"
    >
      {visible && (
        <>
          <div
            aria-hidden
            data-tour-spotlight={layout?.spot ? "" : undefined}
            style={layout?.spot ?? undefined}
            className={
              layout?.spot
                ? "fixed rounded-xl shadow-[0_0_0_200vmax_rgb(0_0_0/0.65)] ring-2 ring-accent transition-all duration-200 ease-out motion-reduce:transition-none"
                : "fixed inset-0 bg-black/65"
            }
          />
          <div
            ref={cardRef}
            style={layout?.card}
            className={`fixed flex max-h-[calc(100dvh-1.5rem)] w-[min(24rem,calc(100vw-1.5rem))] flex-col gap-3 overflow-y-auto rounded-2xl border border-zinc-200 bg-white p-5 text-sm text-zinc-900 shadow-xl transition-all duration-200 ease-out motion-reduce:transition-none dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-100 ${
              // Antes da primeira medida, o centro é do CSS.
              layout ? "" : "inset-0 m-auto h-fit"
            }`}
          >
            <p className="text-xs text-zinc-500 dark:text-zinc-400">
              Etapa {index + 1} de {TOUR_STEPS.length}
            </p>
            <h2
              ref={titleRef}
              id={titleId}
              tabIndex={-1}
              className="text-base font-semibold outline-none"
            >
              {step.title}
            </h2>
            <div
              id={textId}
              className="flex flex-col gap-2 leading-relaxed text-zinc-600 dark:text-zinc-300"
            >
              <p>{step.text}</p>
              {step.items && (
                <ul className="flex list-disc flex-col gap-1.5 pl-4">
                  {step.items.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
              )}
              {!hasProfile && (
                <p>
                  Em seguida, crie ou escolha um perfil. O tour continua de lá.
                </p>
              )}
            </div>
            <div className="mt-1 flex items-center justify-between gap-2">
              {last ? (
                <span />
              ) : (
                <button
                  type="button"
                  onClick={finish}
                  className="cursor-pointer rounded-lg py-2 text-sm text-zinc-500 underline underline-offset-4 transition hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100"
                >
                  Pular
                </button>
              )}
              <span className="flex gap-2">
                {index > 0 && (
                  <button
                    type="button"
                    onClick={() => goTo(index - 1)}
                    className="cursor-pointer rounded-lg border border-zinc-300 px-4 py-2 text-sm font-medium transition hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-900"
                  >
                    Voltar
                  </button>
                )}
                <button
                  type="button"
                  onClick={last ? finish : () => goTo(index + 1)}
                  className="cursor-pointer rounded-lg bg-zinc-900 px-4 py-2 text-sm font-medium text-white transition hover:bg-zinc-700 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-300"
                >
                  {last ? "Concluir" : "Próximo"}
                </button>
              </span>
            </div>
          </div>
        </>
      )}
    </dialog>
  );
}

function sameLayout(a: Layout | null, b: Layout): boolean {
  return a !== null && JSON.stringify(a) === JSON.stringify(b);
}
