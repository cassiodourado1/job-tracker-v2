import type { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env';
import type { PrismaService } from '../prisma/prisma.service';
import { JobFitService } from './job-fit.service';

const parse = jest.fn();

// Mesmo arranjo dos outros specs da análise: o SDK e o Nest são ESM.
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

/** Currículo SINTÉTICO. */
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

const JOB = {
  id: 'vaga',
  company: 'Empresa Exemplo',
  title: 'Front-end Sênior',
  seniority: 'senior',
  stack: ['React', 'Python'],
  requirements: ['React avançado', 'Python para integrações'],
  description:
    'Liderar o front-end de um produto web com equipe multidisciplinar, revisar código e participar do desenho de arquitetura. ' +
    'O dia a dia inclui conversar com áreas de negócio, estimar entregas, acompanhar métricas de uso e documentar as decisões técnicas tomadas pela equipe.',
};

const upsert = jest.fn((args: { create: { origin: string } }) =>
  Promise.resolve({
    analyzedAt: new Date('2026-12-07T12:00:00.000Z'),
    origin: args.create.origin,
  }),
);

function prisma(job: unknown = JOB): PrismaService {
  return {
    profile: { findUnique: () => Promise.resolve({ resume: RESUME }) },
    job: { findUnique: () => Promise.resolve(job) },
    jobFitAnalysis: { upsert },
    careerHistory: { findUnique: () => Promise.resolve(null) },
  } as unknown as PrismaService;
}

describe('JobFitService.saveCodeFit', () => {
  beforeEach(() => {
    parse.mockReset();
    upsert.mockClear();
  });

  it('grava o veredito com origem codigo, sem chamar modelo nem precisar de chave', async () => {
    const fit = await new JobFitService(
      prisma(),
      config(undefined),
    ).saveCodeFit('perfil', 'vaga');

    expect(parse).not.toHaveBeenCalled();
    const [[args]] = upsert.mock.calls as unknown as [
      [{ create: { origin: string; verdict: string } }],
    ];
    expect(args.create.origin).toBe('codigo');
    expect(fit.origin).toBe('codigo');
    expect(fit.verdict).toBe('boa');
    expect(fit.summary).toMatch(/aproximado, por código, sem IA/);
  });

  it('recusa com 422 quando um trecho não existe no currículo, e não grava nada', async () => {
    const defeituoso = () => ({
      ok: true as const,
      fit: {
        verdict: 'forte' as const,
        summary: 'Análise com trecho falso.',
        strengths: [
          {
            requirement: 'Go',
            evidence: 'Liderou um time de dez engenheiros',
            verified: true,
          },
        ],
        gaps: [],
      },
    });

    await expect(
      new JobFitService(prisma(), config(undefined)).saveCodeFit(
        'perfil',
        'vaga',
        defeituoso,
      ),
    ).rejects.toMatchObject({ status: 422 });
    expect(upsert).not.toHaveBeenCalled();
  });

  it('recusa com 400 vaga sem substância', async () => {
    const vagaVazia = {
      ...JOB,
      stack: [],
      requirements: [],
      description: null,
    };

    await expect(
      new JobFitService(prisma(vagaVazia), config(undefined)).saveCodeFit(
        'perfil',
        'vaga',
      ),
    ).rejects.toMatchObject({ status: 400 });
    expect(upsert).not.toHaveBeenCalled();
  });

  it('recusa com 404 vaga que não existe', async () => {
    await expect(
      new JobFitService(prisma(null), config(undefined)).saveCodeFit(
        'perfil',
        'vaga',
      ),
    ).rejects.toMatchObject({ status: 404 });
  });
});
