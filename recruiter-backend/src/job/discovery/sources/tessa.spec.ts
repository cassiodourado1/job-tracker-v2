import { parseListing } from './tessa';

/**
 * Fixtures SINTÉTICAS, com a forma do card de vaga da página. Títulos e links
 * são inventados.
 */
function article(slug: string, title: string, badge: string | null): string {
  const badgeHtml = badge ? `<p class="cap-badge self-start">${badge}</p>` : '';

  return `<article class="flex flex-col"><div class="p-6">${badgeHtml}<h2 class="mt-3.5"><a class="hover:underline" href="/vagas/${slug}">${title}</a></h2><p><time dateTime="2026-11-19T16:50:07.274Z">Atualizada em 19 de novembro de 2026</time></p></div></article>`;
}

describe('parseListing (Tessa Talent)', () => {
  it('lê título, modalidade e link absoluto de cada card', () => {
    const html = article(
      'desenvolvedor-react-senior',
      'Desenvolvedor React Sênior',
      'Remoto',
    );

    expect(parseListing(html)).toEqual([
      expect.objectContaining({
        company: 'Tessa Talent',
        title: 'Desenvolvedor React Sênior',
        url: 'https://www.tessatalent.com/vagas/desenvolvedor-react-senior',
        source: 'tessa',
        workModel: 'remoto',
        seniority: 'senior',
        location: null,
        postedAt: null,
      }),
    ]);
  });

  it('mapeia modalidade híbrida', () => {
    const html = article('analista-de-dados', 'Analista de Dados', 'Híbrido');

    expect(parseListing(html)[0].workModel).toBe('hibrido');
  });

  it('deixa a modalidade em branco quando o card não traz o selo', () => {
    const html = article('analista-de-testes', 'Analista de Testes', null);

    expect(parseListing(html)[0].workModel).toBeNull();
  });

  it('não repete a mesma vaga', () => {
    const html =
      article('product-owner', 'Product Owner', 'Remoto') +
      article('product-owner', 'Product Owner', 'Remoto');

    expect(parseListing(html)).toHaveLength(1);
  });

  it('descarta card sem link de vaga', () => {
    expect(parseListing('<article><h2>Sem link</h2></article>')).toEqual([]);
  });
});
