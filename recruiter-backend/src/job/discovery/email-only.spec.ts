import type { ConfigService } from '@nestjs/config';
import { defaultJobPreferences } from '@recruit/shared';
import type { JobSearchResult } from '@recruit/shared';
import { type Env, validateEnv } from '../../config/env';
import type { PrismaService } from '../../prisma/prisma.service';
import { DiscoveryService } from './discovery.service';

jest.mock('@nestjs/config', () => ({ ConfigService: class {} }));
jest.mock('../../prisma/prisma.service', () => ({ PrismaService: class {} }));

/** Vaga SINTÉTICA. */
const vaga = (
  n: number,
  description: string | null,
  company = `Empresa ${n}`,
): JobSearchResult => ({
  company,
  title: 'Desenvolvedor Angular',
  url: `https://vagas.example/${n}`,
  source: 'crawler-solides',
  description,
  stack: [],
  requirements: [],
  benefits: [],
  seniority: null,
  workModel: null,
  contractType: null,
  location: 'Brasil',
  salaryMin: null,
  salaryMax: null,
  salaryCurrency: null,
  weeklyHours: null,
  postedAt: null,
});

function discover(jobs: JobSearchResult[], emailOnly?: boolean) {
  const env = validateEnv({
    DATABASE_URL: 'postgresql://user:pass@127.0.0.1:5432/fake',
  });
  const service = new DiscoveryService(
    {} as PrismaService,
    { get: (key: keyof Env) => env[key] } as unknown as ConfigService<
      Env,
      true
    >,
  );
  Object.assign(service, {
    sources: [{ name: 'falsa', fetch: () => Promise.resolve(jobs) }],
  });

  return service.discover({
    skills: [],
    preferences: defaultJobPreferences,
    excludedUrls: new Set(),
    emailOnly,
  });
}

const PEDE = 'Envie seu currículo para vagas@empresa.example.';

describe('descoberta: vagas que aceitam email', () => {
  it('marca cada vaga, sem esconder nenhuma por padrão', async () => {
    const { items } = await discover([vaga(1, PEDE), vaga(2, 'Sem email.')]);

    expect(
      Object.fromEntries(items.map((job) => [job.url, job.acceptsEmail])),
    ).toEqual({
      'https://vagas.example/1': true,
      'https://vagas.example/2': false,
    });
  });

  it('com o filtro, conta e devolve só os anúncios que pedem', async () => {
    const result = await discover(
      [vaga(1, 'Sem email.', 'Mesma'), vaga(2, PEDE, 'Mesma'), vaga(3, null)],
      true,
    );

    // Do card agrupado sobra só o anúncio que pede email.
    expect(result.items).toMatchObject([
      { url: 'https://vagas.example/2', acceptsEmail: true, others: [] },
    ]);
    expect(result.total).toBe(1);
  });
});
