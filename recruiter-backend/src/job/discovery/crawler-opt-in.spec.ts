import type { ConfigService } from '@nestjs/config';

import { type Env, validateEnv } from '../../config/env';
import type { PrismaService } from '../../prisma/prisma.service';
import { DiscoveryService } from './discovery.service';

// O pacote é ESM e o Jest daqui não o carrega; o serviço só o usa como tipo
// do parâmetro, então basta uma classe vazia no lugar.
jest.mock('@nestjs/config', () => ({ ConfigService: class {} }));
// Idem para o client gerado do Prisma: o construtor só guarda a referência.
jest.mock('../../prisma/prisma.service', () => ({ PrismaService: class {} }));

// Banco fictício: o construtor não conecta, só monta a lista de fontes.
const BASE = { DATABASE_URL: 'postgresql://user:pass@127.0.0.1:5432/fake' };

function sourceNames(raw: Record<string, unknown>): string[] {
  const env = validateEnv({ ...BASE, ...raw });
  const config = {
    get: (key: keyof Env) => env[key],
  } as unknown as ConfigService<Env, true>;
  const service = new DiscoveryService({} as PrismaService, config);

  return (service as unknown as { sources: { name: string }[] }).sources.map(
    (source) => source.name,
  );
}

// O tracker tem de funcionar em quem não roda o job-crawler: sem a view
// `crawler.v1_jobs`, a fonte ligada só falharia a cada rodada.
describe('DISCOVERY_CRAWLER_ENABLED', () => {
  it('vem desligada quando a variável não existe', () => {
    expect(validateEnv(BASE).DISCOVERY_CRAWLER_ENABLED).toBe(false);
    expect(sourceNames({})).not.toContain('crawler');
  });

  it('"false" e valores que não são "true" mantêm a fonte fora', () => {
    for (const value of ['false', '', '1', 'yes']) {
      expect(sourceNames({ DISCOVERY_CRAWLER_ENABLED: value })).not.toContain(
        'crawler',
      );
    }
  });

  it('"true" liga a fonte antes do alerta do LinkedIn', () => {
    const names = sourceNames({ DISCOVERY_CRAWLER_ENABLED: ' true ' });

    // A ordem relativa é o contrato, não a posição: o crawler vem antes das
    // fontes de email (Catho, depois LinkedIn), que são as mais pobres.
    const crawler = names.indexOf('crawler');
    const catho = names.indexOf('catho');
    const linkedin = names.indexOf('linkedin-alerts');

    expect(crawler).toBeGreaterThanOrEqual(0);
    expect(crawler).toBeLessThan(catho);
    expect(catho).toBeLessThan(linkedin);
    expect(linkedin).toBe(names.length - 1);
  });
});
