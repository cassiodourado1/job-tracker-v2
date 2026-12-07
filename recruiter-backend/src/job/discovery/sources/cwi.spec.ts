import { parseListing } from './cwi';

/**
 * Fixtures SINTÉTICAS, com a forma do card da página de oportunidades. Títulos
 * e links são inventados.
 */
function card(area: string, id: number, text: string, pills: string[]): string {
  const pillsHtml = pills
    .map((pill) => `<span class="pills__pill">${pill}</span>`)
    .join('\n');

  return `<li
  class="opportunity-card "
  data-opportunity-area="${area}"
  data-opportunity-id="${id}"
>
  <a href="https://exemplo.com.br/talentos/oportunidade/vaga-${id}" class="opportunity-card__link">
    <div class="opportunity-card__content">
      <span class="opportunity-card__text">${text}</span>
      <div class="pills">
        ${pillsHtml}
      </div>
    </div>
  </a>
</li>`;
}

describe('parseListing', () => {
  it('lê título, modalidade, cidade e link de cada card', () => {
    const html = card('desenvolvimento', 1, 'Desenvolvedor(a) Java', [
      'Remoto',
      'São Leopoldo - RS',
    ]);

    expect(parseListing(html)).toEqual([
      expect.objectContaining({
        company: 'CWI',
        title: 'Desenvolvedor(a) Java',
        url: 'https://exemplo.com.br/talentos/oportunidade/vaga-1',
        source: 'cwi',
        workModel: 'remoto',
        location: 'São Leopoldo - RS',
        seniority: null,
      }),
    ]);
  });

  it('mapeia híbrido e presencial, com acento ou sem', () => {
    const html =
      card('desenvolvimento', 1, 'Analista A', ['Híbrido', 'Campinas - SP']) +
      card('qualidade', 2, 'Analista B', ['Presencial', 'Recife - PE']);

    const [a, b] = parseListing(html);

    expect(a.workModel).toBe('hibrido');
    expect(b.workModel).toBe('presencial');
  });

  it('não repete a vaga que aparece em mais de uma aba', () => {
    const html =
      card('desenvolvimento', 7, 'Desenvolvedor Angular', ['Remoto']) +
      card('gestao', 7, 'Desenvolvedor Angular', ['Remoto']);

    expect(parseListing(html)).toHaveLength(1);
  });

  it('decodifica entidades HTML no título', () => {
    const html = card('desenvolvimento', 3, 'Engenheiro &amp; Dados', [
      'Remoto',
    ]);

    expect(parseListing(html)[0].title).toBe('Engenheiro & Dados');
  });

  it('descarta card sem título', () => {
    const html = card('desenvolvimento', 4, '', ['Remoto']);

    expect(parseListing(html)).toEqual([]);
  });

  it('deixa a modalidade em branco quando o card não traz pílula conhecida', () => {
    const html = card('desenvolvimento', 5, 'Dev Sênior', ['Sênior']);

    expect(parseListing(html)[0].workModel).toBeNull();
  });
});
