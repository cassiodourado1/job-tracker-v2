import { jobPreferencesSchema, watchedCompanyFromUrl } from '@recruit/shared';

describe('watchedCompanyFromUrl', () => {
  it.each([
    ['https://acme.gupy.io/', 'gupy', 'acme'],
    ['https://acme.gupy.io/jobs/123?jobBoardSource=x', 'gupy', 'acme'],
    ['https://acme.inhire.app/vagas', 'inhire', 'acme'],
    ['https://boards.greenhouse.io/acme', 'greenhouse', 'acme'],
    ['https://job-boards.greenhouse.io/acme/jobs/1', 'greenhouse', 'acme'],
    ['https://jobs.lever.co/acme', 'lever', 'acme'],
    ['https://jobs.ashbyhq.com/acme/abc', 'ashby', 'acme'],
    [
      'https://careers.smartrecruiters.com/empresa-exemplo/brazil',
      'smartrecruiters',
      'empresa-exemplo',
    ],
    [
      'https://jobs.smartrecruiters.com/empresa-exemplo/744000165240049',
      'smartrecruiters',
      'empresa-exemplo',
    ],
    ['https://ciandt.com/br/pt-br/carreiras', 'lever', 'ciandt'],
    [
      'https://acme.wd103.myworkdayjobs.com/AcmeCareers',
      'workday',
      'acme.wd103/AcmeCareers',
    ],
    [
      'https://acme.wd5.myworkdayjobs.com/pt-BR/AcmeCareers/job/Sao-Paulo/Dev_R1',
      'workday',
      'acme.wd5/AcmeCareers',
    ],
  ])('%s → %s', (url, platform, slug) => {
    expect(watchedCompanyFromUrl(url)).toEqual({ platform, slug });
  });

  it.each([
    ['https://portal.gupy.io/job-search/term=front'],
    ['https://www.gupy.io/'],
    ['https://api.inhire.app/job-posts'],
    ['https://boards.greenhouse.io/'],
    ['https://www.empresa-qualquer.com.br/carreiras'],
    // Site próprio sem plataforma: ainda sem leitor, então não se reconhece.
    ['https://www.squadra.com.br/vagas/'],
    ['não é endereço'],
    ['javascript:alert(1)'],
    // Workday sem o site não diz quais vagas ler.
    ['https://acme.wd103.myworkdayjobs.com/'],
  ])('não reconhece %s', (url) => {
    expect(watchedCompanyFromUrl(url)).toBeNull();
  });
});

describe('jobPreferencesSchema.companyPages', () => {
  it('preferência gravada antes do campo começa sem empresas', () => {
    expect(
      jobPreferencesSchema.parse({
        scope: null,
        workModels: [],
        contractTypes: [],
        seniorities: [],
        stacks: [],
        titleIncludes: [],
        titleExcludes: [],
      }).companyPages,
    ).toEqual([]);
  });
});
