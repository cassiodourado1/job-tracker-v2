import type { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env';
import type { PrismaService } from '../prisma/prisma.service';
import { JobFitService } from './job-fit.service';

const parse = jest.fn();

// Mesmo arranjo do spec da análise: o SDK e o Nest são ESM, e o serviço recebe
// o banco e a configuração prontos pelo construtor.
jest.mock('@nestjs/config', () => ({ ConfigService: class {} }));
jest.mock('../prisma/prisma.service', () => ({ PrismaService: class {} }));
jest.mock('@anthropic-ai/sdk', () => {
  class APIError extends Error {}

  return {
    __esModule: true,
    default: jest
      .fn()
      .mockImplementation(() => ({ beta: { messages: { parse } } })),
    APIError,
    APIConnectionError: class extends APIError {},
    APIConnectionTimeoutError: class extends APIError {},
    AuthenticationError: class extends APIError {},
    BadRequestError: class extends APIError {},
    RateLimitError: class extends APIError {},
  };
});
jest.mock('@anthropic-ai/sdk/helpers/beta/zod', () => ({
  betaZodOutputFormat: () => ({ type: 'json_schema' }),
}));

function config(apiKey: string | undefined): ConfigService<Env, true> {
  return { get: () => apiKey } as unknown as ConfigService<Env, true>;
}

/** Currículo SINTÉTICO. O trecho "Dashboards em React com Highcharts" existe nele. */
const RESUME = {
  birthDate: null,
  summary: 'Front-end com React.',
  experiences: [
    {
      company: 'Empresa Antiga',
      role: 'Desenvolvedora Front-end',
      location: null,
      startDate: '2019-01',
      endDate: null,
      current: true,
      description: 'Dashboards em React com Highcharts.',
    },
  ],
  education: [],
  skills: ['React', 'TypeScript'],
  projects: [],
  languages: [],
  certifications: [],
};

const upsert = jest.fn((args: { create: { origin: string } }) =>
  Promise.resolve({
    analyzedAt: new Date('2026-12-07T12:00:00.000Z'),
    origin: args.create.origin,
  }),
);

function prisma(job: unknown = { id: 'vaga' }): PrismaService {
  return {
    profile: { findUnique: () => Promise.resolve({ resume: RESUME }) },
    job: { findUnique: () => Promise.resolve(job) },
    jobFitAnalysis: { upsert },
    careerHistory: { findUnique: () => Promise.resolve(null) },
  } as unknown as PrismaService;
}

/** Análise do Sol, no formato de `jobFitSchema`. */
function fitDoSol(evidence: string, verified = true) {
  return {
    verdict: 'boa' as const,
    summary: 'Cobre o obrigatório.',
    strengths: [{ requirement: 'React', evidence, verified }],
    gaps: [
      {
        requirement: 'Testes',
        severity: 'importante' as const,
        howToAddress: 'Estudar.',
      },
    ],
  };
}

describe('JobFitService.saveSolFit', () => {
  beforeEach(() => {
    parse.mockReset();
    upsert.mockClear();
  });

  it('grava a análise com origem sol, sem chamar modelo', async () => {
    const fit = await new JobFitService(prisma(), config('chave')).saveSolFit(
      'perfil',
      'vaga',
      fitDoSol('Dashboards em React com Highcharts'),
    );

    expect(parse).not.toHaveBeenCalled();
    expect(upsert).toHaveBeenCalledTimes(1);
    const [[args]] = upsert.mock.calls as unknown as [
      [{ create: { origin: string; verdict: string } }],
    ];
    expect(args.create).toMatchObject({ origin: 'sol', verdict: 'boa' });
    expect(fit.origin).toBe('sol');
    expect(fit.strengths[0].verified).toBe(true);
  });

  it('recalcula o verified: o que o arquivo diz não vale', async () => {
    // O arquivo marca verified: true, mas o trecho não está no currículo.
    const service = new JobFitService(prisma(), config(undefined));

    await expect(
      service.saveSolFit(
        'perfil',
        'vaga',
        fitDoSol('Liderou um time de dez engenheiros', true),
      ),
    ).rejects.toMatchObject({ status: 422 });
    expect(upsert).not.toHaveBeenCalled();
  });

  it('rejeita a análise inteira se algum trecho não existe no currículo', async () => {
    const service = new JobFitService(prisma(), config(undefined));
    const fit = fitDoSol('Dashboards em React com Highcharts');
    fit.strengths.push({
      requirement: 'Go',
      evidence: 'Microserviços em Go',
      verified: false,
    });

    await expect(
      service.saveSolFit('perfil', 'vaga', fit),
    ).rejects.toMatchObject({
      status: 422,
    });
    expect(upsert).not.toHaveBeenCalled();
  });

  it('funciona sem ANTHROPIC_API_KEY, porque não há chamada paga', async () => {
    const fit = await new JobFitService(prisma(), config(undefined)).saveSolFit(
      'perfil',
      'vaga',
      fitDoSol('Dashboards em React com Highcharts'),
    );

    expect(fit.origin).toBe('sol');
  });

  it('recusa vaga que não existe', async () => {
    const service = new JobFitService(prisma(null), config(undefined));

    await expect(
      service.saveSolFit(
        'perfil',
        'vaga',
        fitDoSol('Dashboards em React com Highcharts'),
      ),
    ).rejects.toMatchObject({ status: 404 });
    expect(upsert).not.toHaveBeenCalled();
  });
});
