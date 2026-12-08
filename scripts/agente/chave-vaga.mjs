/**
 * A chave de uma vaga para os scripts: empresa + título, sem acento, caixa
 * nem espaço sobrando.
 *
 * É a MESMA chave que agrupa anúncios na tela (`sameJobKey`, em
 * `recruiter-backend/src/job/discovery/grouping.ts`), copiada para cá porque
 * os scripts rodam em Node puro, sem TypeScript. As duas implementações têm
 * de casar: o teste em `chave-vaga.spec.mjs` trava os exemplos, e qualquer
 * mudança aqui pede a mesma mudança lá — e vice-versa.
 *
 * Por que a chave, e não a URL: a mesma vaga chega com URLs diferentes por
 * portal (e a candidatura do DevScout chega sem URL nenhuma). Quem chaveava
 * por URL deixava a mesma vaga voltar no dia seguinte e ser aplicada duas
 * vezes.
 */

/** Acentos fora, minúsculas, espaços colapsados. Base de toda comparação. */
export function fold(text) {
  return String(text ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

export function sameJobKey(job) {
  return `${fold(job.company)}\u0000${fold(job.title)}`;
}

/**
 * O agente já viu esta vaga? Vale a chave nova e a URL antiga: o
 * `estado.json` de antes desta mudança só tem URLs, e apagá-lo faria as vagas
 * daquela época voltarem todas de uma vez.
 */
export function seenBefore(state, job) {
  const key = sameJobKey(job);
  return Boolean(
    state.analyzed?.[key] ??
      state.analyzed?.[job.url] ??
      state.found?.[key] ??
      state.found?.[job.url],
  );
}
