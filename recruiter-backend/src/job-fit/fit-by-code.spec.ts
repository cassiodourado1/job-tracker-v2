import { fitByCode } from './fit-by-code';
import type { FitJob } from './fit-plan';

/** Currículo SINTÉTICO: cita React, TypeScript, Node.js e PostgreSQL. */
const RESUME_TEXT = [
  'Desenvolvedora front-end com React e TypeScript em dashboards interativos.',
  'Trabalhei com Node.js no backend de uma intranet.',
  'Usei PostgreSQL em relatórios gerenciais.',
].join('\n');

function vaga(overrides: Partial<FitJob> = {}): FitJob {
  return {
    company: 'Empresa Exemplo',
    title: 'Engenheiro de Software Sênior',
    seniority: 'senior',
    stack: [],
    requirements: [],
    description:
      'Construir produtos web com equipe multidisciplinar, revisar código e participar do desenho de arquitetura dos serviços internos da empresa. ' +
      'O dia a dia inclui conversar com áreas de negócio, estimar entregas, acompanhar métricas de uso e documentar as decisões técnicas tomadas pela equipe.',
    ...overrides,
  };
}

function analisar(job: FitJob, skills: string[] = []) {
  return fitByCode({ job, resumeText: RESUME_TEXT, skills });
}

describe('fitByCode: vereditos', () => {
  it('forte quando todas as tecnologias da vaga aparecem no currículo', () => {
    const result = analisar(
      vaga({ stack: ['React', 'TypeScript', 'Node.js', 'PostgreSQL'] }),
    );

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.fit.verdict).toBe('forte');
      // A descrição genérica também cita outras tecnologias: o teste confere as
      // quatro que a vaga pede, sem fechar a lista de pontos fortes.
      expect(result.fit.strengths.map((s) => s.requirement)).toEqual(
        expect.arrayContaining([
          'React',
          'TypeScript',
          'Node.js',
          'PostgreSQL',
        ]),
      );
      expect(result.fit.gaps).toHaveLength(0);
    }
  });

  it('boa quando a maior parte aparece (2 de 3)', () => {
    const result = analisar(vaga({ stack: ['React', 'Node.js', 'Python'] }));

    expect(result.ok && result.fit.verdict).toBe('boa');
  });

  it('parcial quando só um quarto aparece (1 de 4)', () => {
    const result = analisar(
      vaga({ stack: ['React', 'Python', 'Docker', 'Kubernetes'] }),
    );

    expect(result.ok && result.fit.verdict).toBe('parcial');
  });

  it('fraca quando nenhuma tecnologia da vaga aparece', () => {
    const result = analisar(
      vaga({ stack: ['Python', 'Docker', 'Kubernetes', 'Terraform'] }),
    );

    expect(result.ok && result.fit.verdict).toBe('fraca');
    expect(result.ok && result.fit.strengths).toHaveLength(0);
  });

  it('nunca dá forte com base pequena: 2 de 2 é no máximo boa', () => {
    const result = analisar(vaga({ stack: ['React', 'TypeScript'] }));

    expect(result.ok && result.fit.verdict).toBe('boa');
  });
});

describe('fitByCode: o que afirma', () => {
  it('cada ponto forte cita uma frase real do currículo', () => {
    const result = analisar(
      vaga({ stack: ['React', 'PostgreSQL', 'Node.js'] }),
    );

    expect(result.ok).toBe(true);
    if (result.ok) {
      for (const strength of result.fit.strengths) {
        expect(RESUME_TEXT).toContain(strength.evidence);
      }
    }
  });

  it('o trecho não corta o nome da tecnologia no ponto, como em Node.js', () => {
    const result = analisar(vaga({ stack: ['Node.js'] }));

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.fit.strengths[0].evidence).toContain('Node.js');
    }
  });

  it('lacuna para o que o currículo não cita, com gravidade importante quando a vaga pede', () => {
    const result = analisar(vaga({ stack: ['React', 'Docker'] }));

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.fit.gaps).toEqual([
        expect.objectContaining({
          requirement: 'Docker',
          severity: 'importante',
        }),
      ]);
      expect(result.fit.strengths.map((s) => s.requirement)).toEqual(['React']);
    }
  });

  it('tecnologia que só aparece na descrição tem gravidade detalhe', () => {
    const result = analisar(
      vaga({
        stack: ['React'],
        description:
          'Time usa React no dia a dia e opera clusters Kubernetes em produção, com revisão de código e documentação clara das decisões. ' +
          'A rotina inclui reuniões de alinhamento com o negócio, estimativas de entrega e acompanhamento de métricas de uso das funcionalidades.',
      }),
    );

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.fit.gaps).toEqual([
        expect.objectContaining({
          requirement: 'Kubernetes',
          severity: 'detalhe',
        }),
      ]);
    }
  });

  it('não afirma lacuna para tecnologia que está só na lista de habilidades, sem frase citável', () => {
    const result = analisar(vaga({ stack: ['React', 'Terraform'] }), [
      'Terraform',
    ]);

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.fit.gaps.map((g) => g.requirement)).not.toContain(
        'Terraform',
      );
      expect(result.fit.strengths.map((s) => s.requirement)).not.toContain(
        'Terraform',
      );
    }
  });
});

describe('fitByCode: recusas', () => {
  it('recusa vaga sem substância, pelo mesmo critério da análise por Claude', () => {
    const result = analisar(vaga({ description: 'Vaga curta.', stack: [] }));

    expect(result.ok).toBe(false);
  });

  it('recusa quando nenhuma tecnologia da vaga pode ser comparada', () => {
    const result = analisar(
      vaga({
        title: 'Analista de Processos',
        stack: [],
        requirements: ['Comunicação clara com áreas de negócio'],
        description:
          'Mapear processos internos, documentar fluxos e propor melhorias com as áreas envolvidas, acompanhando a implantação das mudanças aprovadas pela diretoria da empresa.',
      }),
    );

    expect(result.ok).toBe(false);
  });
});
