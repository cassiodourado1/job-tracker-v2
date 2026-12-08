import { effectiveDevScoutSource } from './devscout-source';

describe('effectiveDevScoutSource', () => {
  it('mantém devscout quando a fonte já é devscout', () => {
    expect(effectiveDevScoutSource('devscout', null)).toBe('devscout');
  });

  it('marca devscout pela nota do CSV: "Importada do DevScout"', () => {
    expect(effectiveDevScoutSource('manual', 'Importada do DevScout')).toBe(
      'devscout',
    );
  });

  it('marca devscout pela nota do importador: "Aplicado via DevScout"', () => {
    expect(effectiveDevScoutSource('linkedin', 'Aplicado via DevScout')).toBe(
      'devscout',
    );
  });

  it('não marca quando a nota não menciona o DevScout', () => {
    expect(effectiveDevScoutSource('linkedin', 'Enviei pelo site')).toBe(
      'linkedin',
    );
    expect(effectiveDevScoutSource('linkedin', null)).toBe('linkedin');
    expect(effectiveDevScoutSource(null, null)).toBeNull();
  });
});
