export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface Size {
  width: number;
  height: number;
}

/** Folga entre o elemento e a borda do destaque. */
const PADDING = 8;
/** Distância entre o destaque e o balão. */
const GAP = 12;
/** Distância mínima até a borda da janela. */
const MARGIN = 12;

/** O destaque, com folga, sem passar da borda da janela. */
export function spotlightOf(target: Box, view: Size): Box {
  const left = Math.max(MARGIN / 2, target.left - PADDING);
  const top = Math.max(MARGIN / 2, target.top - PADDING);
  const right = Math.min(
    view.width - MARGIN / 2,
    target.left + target.width + PADDING,
  );
  const bottom = Math.min(
    view.height - MARGIN / 2,
    target.top + target.height + PADDING,
  );

  return {
    left,
    top,
    width: Math.max(0, right - left),
    height: Math.max(0, bottom - top),
  };
}

/**
 * Onde o balão cabe sem cobrir o destaque: embaixo, em cima ou ao lado. Se não
 * couber em nenhum (elemento alto, tela de celular), vai para o canto de baixo, à
 * direita, longe do começo do elemento.
 */
export function placeCard(
  spot: Box | null,
  card: Size,
  view: Size,
): { left: number; top: number } {
  const maxLeft = Math.max(MARGIN, view.width - card.width - MARGIN);
  const maxTop = Math.max(MARGIN, view.height - card.height - MARGIN);

  if (!spot) {
    return {
      left: Math.max(MARGIN, (view.width - card.width) / 2),
      top: Math.max(MARGIN, (view.height - card.height) / 2),
    };
  }

  const left = Math.min(Math.max(MARGIN, spot.left), maxLeft);
  const top = Math.min(Math.max(MARGIN, spot.top), maxTop);
  const below = spot.top + spot.height + GAP;
  const above = spot.top - GAP - card.height;
  const after = spot.left + spot.width + GAP;
  const before = spot.left - GAP - card.width;

  if (below <= maxTop) {
    return { left, top: below };
  }

  if (above >= MARGIN) {
    return { left, top: above };
  }

  if (after <= maxLeft) {
    return { left: after, top };
  }

  if (before >= MARGIN) {
    return { left: before, top };
  }

  return { left: maxLeft, top: maxTop };
}
