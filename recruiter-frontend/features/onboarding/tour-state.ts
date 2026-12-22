/**
 * "Já vi o tour" fica neste navegador, em `localStorage`: é preferência de
 * tela, e o servidor não precisa dela para nada.
 */
const SEEN_KEY = "tour:primeiro-acesso";
const START_EVENT = "tour:iniciar";

/** Sem armazenamento conta como visto, para o tour não voltar a cada visita. */
export function wasTourSeen(): boolean {
  try {
    return window.localStorage.getItem(SEEN_KEY) !== null;
  } catch {
    return true;
  }
}

export function markTourSeen(): void {
  try {
    window.localStorage.setItem(SEEN_KEY, "visto");
  } catch {
    // Sem armazenamento o tour já não abre sozinho.
  }
}

/** Reabre do começo. O tour vive no layout; o botão, dentro de uma página. */
export function startTour(): void {
  window.dispatchEvent(new Event(START_EVENT));
}

export function onTourStart(listener: () => void): () => void {
  window.addEventListener(START_EVENT, listener);

  return () => window.removeEventListener(START_EVENT, listener);
}
