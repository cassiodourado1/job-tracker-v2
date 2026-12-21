import type { CrawlerJobRow } from '../job/discovery/sources/crawler';
import { CrawlerJobEmailAdSource } from './crawler-job-ad.source';
import { EmailAdSource } from './email-ad.source';
import type { EmailAd } from './email-ad.source';
import { acceptsEmailApplication } from './stored-job-ad.source';

const URL_VAGA = 'https://vagas.example/1';
const SALVA: EmailAd = {
  company: 'Salva',
  title: 'Salva',
  evidence: null,
  blocks: [],
};

class Salvas extends EmailAdSource {
  find(): Promise<EmailAd | null> {
    return Promise.resolve(SALVA);
  }
}

/** Linha SINTÉTICA da view. */
const linha = (change: Partial<CrawlerJobRow> = {}): CrawlerJobRow => ({
  source_key: 'solides',
  identity_key: null,
  external_id: null,
  canonical_url: URL_VAGA,
  company: 'Empresa Exemplo',
  title: 'Dev Angular',
  description: 'Envie CV para vagas@example.org, assunto Angular',
  location: null,
  work_model: null,
  contract_type: null,
  seniority: null,
  salary_min: null,
  salary_max: null,
  salary_currency: null,
  posted_at: null,
  status: 'active',
  last_seen_at: '2026-12-20T12:00:00.000Z',
  ...change,
});

const fonte = (rows: CrawlerJobRow[]) =>
  new CrawlerJobEmailAdSource(
    (work) =>
      work({
        execute: () => Promise.resolve(),
        query: () => Promise.resolve(rows),
      }),
    new Salvas(),
  );

describe('anúncio lido direto do crawler', () => {
  it('serve vaga que nunca foi salva, com a data da última coleta', async () => {
    expect(await fonte([linha()]).find(URL_VAGA)).toMatchObject({
      company: 'Empresa Exemplo',
      evidence: {
        address: 'vagas@example.org',
        requiredSubject: 'Angular',
        checkedAt: '2026-12-20T12:00:00.000Z',
      },
      blocks: [],
    });
  });

  it('aceita o link da staging com rastreio, e ignora o de outra vaga', async () => {
    const rows = [
      linha({ canonical_url: `${URL_VAGA}/2`, company: 'Outra' }),
      linha({ canonical_url: `${URL_VAGA}/?utm_source=x` }),
    ];

    expect(await fonte(rows).find(URL_VAGA)).toMatchObject({
      company: 'Empresa Exemplo',
    });
  });

  it('vaga fechada no crawler bloqueia, mesmo que haja uma salva', async () => {
    expect(
      await fonte([linha({ status: 'closed' })]).find(URL_VAGA),
    ).toMatchObject({
      evidence: null,
      blocks: [{ reason: 'vaga_encerrada', detail: null }],
    });
  });

  it('fonte não confirmada ou sem descrição não tem anúncio', async () => {
    expect(
      await fonte([linha({ source_key: 'quickin' })]).find(URL_VAGA),
    ).toBeNull();
    expect(
      await fonte([linha({ description: ' ' })]).find(URL_VAGA),
    ).toBeNull();
  });

  it('só procura entre as salvas quando o crawler não conhece a vaga', async () => {
    expect(await fonte([]).find(URL_VAGA)).toBe(SALVA);
  });

  it('leitura que falha bloqueia, em vez de usar texto antigo', async () => {
    const source = new CrawlerJobEmailAdSource(
      () => Promise.reject(new Error('fora do ar')),
      new Salvas(),
    );

    expect(await source.find(URL_VAGA)).toBeNull();
  });
});

describe('selo de candidatura por email', () => {
  const selo = (description: string | null, source = 'crawler-solides') =>
    acceptsEmailApplication({ source, description });

  it('aparece só com instrução clara, de fonte confirmada', () => {
    expect(selo('Envie CV para vagas@example.org')).toBe(true);
    expect(selo('Envie CV para vagas@example.org', 'gupy')).toBe(false);
    expect(selo(null)).toBe(false);
  });

  it.each([
    'Dúvidas? Escreva para vagas@example.org',
    'Privacidade: dpo@example.org',
    'Envie CV para vagas@example.org. Candidate-se somente pelo portal.',
    'Envie CV para a@example.org ou envie CV para b@example.org',
    'Envie CV para vagas@example.org com o assunto indicado no edital',
  ])('não aparece no que a revisão bloquearia: %j', (description) => {
    expect(selo(description)).toBe(false);
  });
});
