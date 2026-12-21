import { randomUUID } from 'node:crypto';
import type {
  EmailAdjustments,
  EmailBatch,
  EmailEvidence,
} from '@recruit/shared';
import type { CrawlerJobRow } from '../job/discovery/sources/crawler';
import { sameJobKey } from '../job/discovery/grouping';
import type { PrismaService } from '../prisma/prisma.service';
import { criarBancoDescartavel } from './banco-descartavel';
import { CrawlerJobEmailAdSource } from './crawler-job-ad.source';
import type { BancoDescartavel } from './banco-descartavel';
import { EmailAdSource } from './email-ad.source';
import type { EmailAd } from './email-ad.source';
import { EmailBatchService } from './email-batch.service';
import { EmailPreviewService } from './email-preview.service';
import { EmailSenderService } from './email-sender.service';
import { EmailSetupService } from './email-setup.service';
import { SentHistoryService } from './sent-history.service';
import { StoredJobEmailAdSource } from './stored-job-ad.source';
import { SimulatedTransport } from './transport/simulated-transport';

/** Configuração e prévia com Postgres de verdade. Ver email-batch-prisma. */
const adminUrl = process.env.CRAWLER_TEST_DATABASE_URL;

if (!adminUrl && process.env.CI) {
  throw new Error('CRAWLER_TEST_DATABASE_URL ausente na CI.');
}

const describePg = adminUrl ? describe : describe.skip;
const SENDER = 'pessoa@remetente.example';

class FakeAds extends EmailAdSource {
  readonly ads = new Map<string, EmailAd>();

  find(jobUrl: string): Promise<EmailAd | null> {
    return Promise.resolve(this.ads.get(jobUrl) ?? null);
  }
}

const pdf = (text: string) =>
  Buffer.from(`%PDF-1.4 ${text}\n%%EOF`).toString('base64');
const url = (n: number) => `https://vagas.example/${n}`;

describePg('configuração e prévia de candidatura por email', () => {
  let banco: BancoDescartavel;
  let prisma: PrismaService;
  let setup: EmailSetupService;
  let batches: EmailBatchService;
  let ads: FakeAds;
  let devscout: Set<string>;
  let previews: EmailPreviewService;

  beforeAll(async () => {
    banco = await criarBancoDescartavel(adminUrl as string);
    prisma = banco.prisma;
  }, 60_000);

  afterAll(async () => {
    await banco?.drop();
  }, 30_000);

  beforeEach(() => {
    ads = new FakeAds();
    devscout = new Set();
    setup = new EmailSetupService(prisma);
    batches = new EmailBatchService(prisma);
    previews = new EmailPreviewService(
      prisma,
      batches,
      ads,
      new SentHistoryService(prisma, () => Promise.resolve(devscout)),
    );

    for (const n of [1, 2, 3, 4, 5]) {
      putAd(n);
    }
  });

  afterEach(async () => {
    await prisma.profile.deleteMany();
    await prisma.job.deleteMany();
  });

  function putAd(
    n: number,
    ad: Partial<EmailAd> = {},
    evidence: Partial<EmailEvidence> = {},
  ) {
    ads.ads.set(url(n), {
      company: `Empresa ${n}`,
      title: 'Pessoa Desenvolvedora',
      evidence: {
        address: `vagas${n}@empresa.example`,
        excerpt: 'Envie seu currículo por email',
        sourceUrl: url(n),
        requiredSubject: null,
        checkedAt: new Date().toISOString(),
        ...evidence,
      },
      blocks: [],
      ...ad,
    });
  }

  async function configured() {
    const { id: profileId } = await prisma.profile.create({
      data: { name: 'Pessoa Exemplo', phone: '+55 11 90000-0000' },
    });
    await setup.saveSettings({
      profileId,
      senderName: 'Pessoa Exemplo',
      senderAddress: SENDER,
      signature: '{whatsapp_link}',
      dailyLimit: 10,
    });
    const file = await setup.uploadFile({
      profileId,
      fileName: 'curriculo.pdf',
      contentBase64: pdf('um'),
    });
    const template = await setup.createTemplate({
      profileId,
      name: 'Front-end',
      role: 'Front-end',
      language: 'pt',
      subject: 'Candidatura para {job_title}',
      body: 'Olá, {company}.',
      resumeFileId: file.id,
    });

    return { profileId, file, template };
  }

  type Configured = Awaited<ReturnType<typeof configured>>;

  function preview(
    { profileId, template }: Configured,
    numbers: number[],
    adjustments: EmailAdjustments = {},
  ) {
    return previews.preview({
      profileId,
      items: numbers.map((n) => ({
        jobUrl: url(n),
        templateId: template.id,
        adjustments,
      })),
    });
  }

  function confirm(batch: EmailBatch) {
    return previews.confirm(batch.id, {
      profileId: batch.profileId,
      revision: batch.revision,
      itemIds: batch.items
        .filter((item) => item.state === 'pronto')
        .map((item) => item.id),
      idempotencyKey: randomUUID(),
    });
  }

  const reasons = (batch: EmailBatch, index = 0) =>
    batch.items[index].blocks.map((block) => block.reason);

  it('do modelo ao simulador: duas de cinco, com o texto que foi revisado', async () => {
    const mine = await configured();
    const batch = await preview(mine, [2, 4]);
    const transport = new SimulatedTransport(SENDER);
    const sender = new EmailSenderService(prisma, transport, () =>
      Promise.resolve(null),
    );

    expect(batch.items[0]).toMatchObject({
      state: 'pronto',
      recipient: 'vagas2@empresa.example',
      subject: 'Candidatura para Pessoa Desenvolvedora',
      body: 'Olá, Empresa 2.\n\nhttps://wa.me/5511900000000',
      resume: { fileName: 'curriculo.pdf', version: 1 },
    });

    await sender.drain();
    expect(transport.sent).toHaveLength(0);

    await confirm(batch);
    await sender.drain();
    expect(transport.sent.map(({ to, text }) => ({ to, text }))).toEqual(
      batch.items.map((item) => ({ to: item.recipient, text: item.body })),
    );
  });

  it('primeira vez: o remetente cria o modelo padrão, o primeiro PDF entra nele, e a vaga fica pronta', async () => {
    const { id: profileId } = await prisma.profile.create({
      data: { name: 'Pessoa Exemplo' },
    });
    const save = () =>
      setup.saveSettings({
        profileId,
        senderName: 'Pessoa Exemplo',
        senderAddress: SENDER,
        signature: '{sender_name}',
        dailyLimit: 10,
      });

    await Promise.all([save(), save()]);
    const file = await setup.uploadFile({
      profileId,
      fileName: 'curriculo.pdf',
      contentBase64: pdf('primeiro'),
    });
    await save();

    const { templates } = await setup.setup(profileId);
    expect(templates).toHaveLength(1);
    expect(templates[0]).toMatchObject({
      name: 'Modelo padrão',
      resumeFileId: file.id,
    });

    const batch = await previews.preview({
      profileId,
      items: [{ jobUrl: url(1), templateId: templates[0].id, adjustments: {} }],
    });
    expect(batch.items[0]).toMatchObject({
      state: 'pronto',
      subject: 'Candidatura para Pessoa Desenvolvedora: Pessoa Exemplo',
    });

    // PDF novo é outra versão: não troca o que já está no modelo.
    await setup.uploadFile({
      profileId,
      fileName: 'outro.pdf',
      contentBase64: pdf('segundo'),
    });
    expect((await setup.setup(profileId)).templates[0].resumeFileId).toBe(
      file.id,
    );
  });

  it('ensaio no simulador: o mesmo lote não confirma duas vezes, e um novo teste é permitido', async () => {
    const mine = await configured();
    // Do jeito que o app liga o simulador (transport-factory): sem registro de
    // candidatura, então o aceite solta a reserva.
    const transport = new SimulatedTransport(SENDER, {
      registersApplication: false,
    });
    const sender = new EmailSenderService(prisma, transport, () =>
      Promise.resolve(null),
    );

    const batch = await preview(mine, [1]);
    const queued = await confirm(batch);
    expect(queued.balance).toEqual({ limit: 10, used: 1, remaining: 9 });
    await sender.drain();

    // Outra chave de confirmação para o mesmo lote: recusada, nada sai.
    await expect(confirm(batch)).rejects.toThrow();
    await sender.drain();
    expect(transport.sent).toHaveLength(1);

    // Prévia nova é teste deliberado: sai de novo, sem candidatura registrada
    // e sem gastar o limite do dia.
    const again = await preview(mine, [1]);
    expect(again.items[0].state).toBe('pronto');
    expect(again.balance).toEqual({ limit: 10, used: 0, remaining: 10 });
    await confirm(again);
    await sender.drain();
    expect(transport.sent).toHaveLength(2);
    expect(
      await prisma.application.count({ where: { profileId: mine.profileId } }),
    ).toBe(0);
  });

  it.each<[string, (mine: Configured) => Promise<unknown>]>([
    [
      'modelo',
      ({ profileId, template, file }) =>
        setup.updateTemplate(template.id, {
          profileId,
          name: 'Front-end',
          role: 'Front-end',
          language: 'pt',
          subject: 'Outro assunto',
          body: 'Outro corpo',
          resumeFileId: file.id,
        }),
    ],
    [
      'modelo apagado',
      ({ profileId, template }) => setup.deleteTemplate(template.id, profileId),
    ],
    [
      'PDF do modelo',
      async ({ profileId, template }) => {
        const other = await setup.uploadFile({
          profileId,
          fileName: 'novo.pdf',
          contentBase64: pdf('dois'),
        });
        await prisma.emailTemplate.update({
          where: { id: template.id },
          data: { resumeFileId: other.id },
        });
      },
    ],
    [
      'telefone do perfil',
      ({ profileId }) =>
        prisma.profile.update({
          where: { id: profileId },
          data: { phone: '+55 11 91111-1111' },
        }),
    ],
    [
      'destinatário no anúncio',
      () => Promise.resolve(putAd(1, {}, { address: 'outro@empresa.example' })),
    ],
    ['anúncio fora do ar', () => Promise.resolve(ads.ads.delete(url(1)))],
    [
      'candidatura registrada à mão',
      ({ profileId }) =>
        prisma.application.create({
          data: {
            status: 'aplicado',
            profile: { connect: { id: profileId } },
            job: {
              create: { url: url(1), company: 'Empresa 1', title: 'Outro' },
            },
          },
        }),
    ],
  ])('mudar %s depois da prévia derruba a aprovação', async (_name, change) => {
    const mine = await configured();
    const batch = await preview(mine, [1]);

    await change(mine);

    await expect(confirm(batch)).rejects.toMatchObject({ status: 409 });
    expect(
      await prisma.emailBatchItem.count({ where: { state: 'na_fila' } }),
    ).toBe(0);
  });

  it('confirmar de novo o mesmo pedido devolve o lote, sem acusar duplicidade', async () => {
    const batch = await preview(await configured(), [1]);
    const request = {
      profileId: batch.profileId,
      revision: batch.revision,
      itemIds: [batch.items[0].id],
      idempotencyKey: randomUUID(),
    };

    await previews.confirm(batch.id, request);
    const again = await previews.confirm(batch.id, request);

    expect(again.items[0].state).toBe('na_fila');
  });

  it('leva o motivo do anúncio, e nunca aprova sem evidência', async () => {
    const mine = await configured();
    putAd(1, { blocks: [{ reason: 'vaga_encerrada', detail: null }] });
    putAd(2, { evidence: null });
    const batch = await preview(mine, [1, 2, 9]);

    expect(reasons(batch, 0)).toEqual(['vaga_encerrada']);
    expect(reasons(batch, 1)).toEqual(['sem_instrucao']);
    expect(reasons(batch, 2)).toEqual(['anuncio_indisponivel']);
    expect(batch.items.every((item) => item.state === 'bloqueado')).toBe(true);
  });

  it('sem configuração nenhuma, a prévia explica o que falta', async () => {
    const mine = await configured();
    await prisma.emailApplicationSettings.deleteMany();
    await prisma.emailTemplate.updateMany({ data: { resumeFileId: null } });
    const batch = await preview(mine, [1]);

    expect(reasons(batch)).toEqual(['remetente_ausente', 'pdf_ausente']);
    expect(batch.balance.remaining).toBe(0);
  });

  it('ajuste de uma vaga vale só para ela', async () => {
    const { profileId, template } = await configured();
    const batch = await previews.preview({
      profileId,
      items: [
        {
          jobUrl: url(1),
          templateId: template.id,
          adjustments: { body: 'Oi, {company}!' },
        },
        { jobUrl: url(2), templateId: template.id, adjustments: {} },
      ],
    });

    expect(batch.items[0].body).toMatch(/^Oi, Empresa 1!/);
    expect(batch.items[1].body).toMatch(/^Olá, Empresa 2\./);
  });

  it('cada vaga sai com o modelo e o currículo escolhidos para ela', async () => {
    const { profileId, template } = await configured();
    const english = await setup.uploadFile({
      profileId,
      fileName: 'resume.pdf',
      contentBase64: pdf('english'),
    });
    const other = await setup.createTemplate({
      profileId,
      name: 'Backend EN',
      role: 'Backend',
      language: 'en',
      subject: 'Application: {job_title}',
      body: 'Hello, {company}.',
      resumeFileId: english.id,
    });
    putAd(3, {}, { requiredSubject: 'Vaga 3 - Seu nome' });
    const batch = await previews.preview({
      profileId,
      items: [
        { jobUrl: url(1), templateId: template.id, adjustments: {} },
        { jobUrl: url(2), templateId: other.id, adjustments: {} },
        { jobUrl: url(3), templateId: other.id, adjustments: {} },
      ],
    });

    expect(batch.items).toMatchObject([
      {
        state: 'pronto',
        subject: 'Candidatura para Pessoa Desenvolvedora',
        resume: { fileName: 'curriculo.pdf' },
      },
      {
        state: 'pronto',
        subject: 'Application: Pessoa Desenvolvedora',
        resume: { fileName: 'resume.pdf' },
      },
      { state: 'pronto', subject: 'Vaga 3 - Pessoa Exemplo' },
    ]);
    expect(batch.items[1].body).toMatch(/^Hello, Empresa 2\./);
    await expect(confirm(batch)).resolves.toMatchObject({
      status: 'confirmado',
    });
  });

  it('modelo antigo com chave solta abre na tela e bloqueia a vaga', async () => {
    const mine = await configured();
    await prisma.emailTemplate.update({
      where: { id: mine.template.id },
      data: { body: 'Olá, {{company}}.' },
    });

    expect(
      (await setup.setup(mine.profileId)).templates.map(({ id }) => id),
    ).toContain(mine.template.id);
    const batch = await preview(mine, [1]);
    expect(batch.items[0].state).toBe('bloqueado');
    expect(reasons(batch)).toEqual(['variavel_malformada']);
  });

  it('o mesmo anúncio por dois links conta como repetido', async () => {
    const { profileId, template } = await configured();

    await expect(
      previews.preview({
        profileId,
        items: [url(1), `${url(1)}?utm_source=x`].map((jobUrl) => ({
          jobUrl,
          templateId: template.id,
          adjustments: {},
        })),
      }),
    ).rejects.toMatchObject({ status: 400 });
  });

  describe('duplicidade', () => {
    async function applied(
      profileId: string,
      job: { url: string | null; company: string; source?: string },
      status: 'aplicado' | 'rascunho' = 'aplicado',
      deletedAt: Date | null = null,
    ) {
      await prisma.application.create({
        data: {
          status,
          deletedAt,
          profile: { connect: { id: profileId } },
          job: { create: { title: 'Pessoa Desenvolvedora', ...job } },
        },
      });
    }

    it('bloqueia o mesmo link já enviado, com ou sem conferência sua', async () => {
      const mine = await configured();
      await applied(mine.profileId, { url: url(1), company: 'Empresa 1' });

      expect(
        reasons(await preview(mine, [1], { acceptSimilar: true })),
      ).toEqual(['ja_enviada']);
    });

    it('empresa e título iguais em outro link pedem conferência', async () => {
      const mine = await configured();
      await applied(mine.profileId, { url: url(99), company: 'EMPRESA 1' });

      expect(reasons(await preview(mine, [1]))).toEqual(['possivel_duplicada']);
      expect(
        reasons(await preview(mine, [1], { acceptSimilar: true })),
      ).toEqual([]);
    });

    it('bloqueia o que o DevScout enviou, importado ou pendente', async () => {
      const mine = await configured();
      await applied(mine.profileId, {
        url: null,
        company: 'Empresa 1',
        source: 'devscout',
      });
      devscout.add(
        sameJobKey({ company: 'Empresa 2', title: 'Pessoa Desenvolvedora' }),
      );
      const batch = await preview(mine, [1, 2, 3], { acceptSimilar: true });

      expect(reasons(batch, 0)).toEqual(['ja_enviada']);
      expect(reasons(batch, 1)).toEqual(['ja_enviada']);
      expect(reasons(batch, 2)).toEqual([]);
    });

    it('rascunho, candidatura apagada e a de outro perfil não bloqueiam', async () => {
      const mine = await configured();
      const other = await configured();
      await applied(
        mine.profileId,
        { url: url(1), company: 'Empresa 1' },
        'rascunho',
      );
      await applied(
        mine.profileId,
        { url: url(2), company: 'Empresa 2' },
        'aplicado',
        new Date(),
      );
      await applied(other.profileId, { url: url(3), company: 'Empresa 3' });
      const batch = await preview(mine, [1, 2, 3]);

      expect(batch.items.map((item) => item.state)).toEqual([
        'pronto',
        'pronto',
        'pronto',
      ]);
    });

    it('vaga na fila de outro lote é acusada já na prévia', async () => {
      const mine = await configured();
      await confirm(await preview(mine, [1]));

      expect(reasons(await preview(mine, [1]))).toEqual(['em_outro_lote']);
    });

    it('duas posições iguais no mesmo lote: a segunda pede conferência', async () => {
      const mine = await configured();
      putAd(2, { company: 'Empresa 1' });
      const batch = await preview(mine, [1, 2]);

      expect(reasons(batch, 0)).toEqual([]);
      expect(reasons(batch, 1)).toEqual(['possivel_duplicada']);
    });
  });

  describe('PDF versionado', () => {
    it('arquivo novo é versão nova; o mesmo arquivo é a mesma versão', async () => {
      const { profileId, file } = await configured();
      const send = (fileName: string, text: string) =>
        setup.uploadFile({ profileId, fileName, contentBase64: pdf(text) });

      expect((await send('curriculo.pdf', 'um')).id).toBe(file.id);
      expect((await send('curriculo.pdf', 'dois')).version).toBe(2);
      await expect(send('outro.pdf', 'um')).rejects.toMatchObject({
        status: 409,
      });
    });

    it('envios simultâneos recebem números diferentes', async () => {
      const { profileId } = await configured();
      const files = await Promise.all(
        ['a', 'b', 'c', 'd'].map((text) =>
          setup.uploadFile({
            profileId,
            fileName: `${text}.pdf`,
            contentBase64: pdf(text),
          }),
        ),
      );

      expect(files.map((file) => file.version).sort()).toEqual([2, 3, 4, 5]);
    });

    it('arquivo adulterado no banco bloqueia a prévia', async () => {
      const mine = await configured();
      await prisma.resumeFile.update({
        where: { id: mine.file.id },
        data: { content: Buffer.from('%PDF-1.4 outro\n%%EOF') },
      });

      expect(reasons(await preview(mine, [1]))).toEqual(['pdf_invalido']);
    });
  });

  it('um perfil não alcança nada do outro', async () => {
    const mine = await configured();
    const other = await configured();
    const notFound = { status: 404 };
    const body = {
      profileId: other.profileId,
      name: 'x',
      role: 'x',
      language: 'pt' as const,
      subject: 'x',
      body: 'x',
      resumeFileId: null,
    };

    await expect(
      setup.updateTemplate(mine.template.id, body),
    ).rejects.toMatchObject(notFound);
    await expect(
      setup.deleteTemplate(mine.template.id, other.profileId),
    ).rejects.toMatchObject(notFound);
    await expect(
      setup.duplicateTemplate(mine.template.id, other.profileId),
    ).rejects.toMatchObject(notFound);
    await expect(
      setup.fileContent(mine.file.id, other.profileId),
    ).rejects.toMatchObject(notFound);
    await expect(
      setup.createTemplate({ ...body, resumeFileId: mine.file.id }),
    ).rejects.toMatchObject(notFound);
    await expect(
      preview({ ...other, template: mine.template }, [1]),
    ).rejects.toMatchObject(notFound);
    expect(
      reasons(await preview(other, [1], { resumeFileId: mine.file.id })),
    ).toEqual(['pdf_ausente']);

    const seen = await setup.setup(other.profileId);
    const templateIds = seen.templates.map((item) => item.id);
    expect(templateIds).toContain(other.template.id);
    expect(templateIds).not.toContain(mine.template.id);
    expect(seen.resumeFiles.map((item) => item.id)).toEqual([other.file.id]);
  });

  it('prévia do modelo mostra o resultado sem gravar', async () => {
    const { profileId, file } = await configured();
    const result = await previews.previewTemplate({
      profileId,
      role: 'Front-end',
      subject: '{job_title} na {company}',
      body: '{portfolio}',
      resumeFileId: file.id,
    });

    expect(result).toMatchObject({
      from: `Pessoa Exemplo <${SENDER}>`,
      subject: 'Front-end na Empresa Exemplo',
      resumeFileName: 'curriculo.pdf',
      blocks: [{ reason: 'variavel_ausente', detail: 'portfolio' }],
    });
    expect(await prisma.emailBatch.count()).toBe(0);
  });

  describe('candidatura pela descoberta, sem salvar a vaga', () => {
    /** Linha SINTÉTICA da staging do crawler. A vaga não está salva. */
    const linha = (
      n: number,
      change: Partial<CrawlerJobRow> = {},
    ): CrawlerJobRow => ({
      source_key: 'solides',
      identity_key: null,
      external_id: null,
      canonical_url: url(n),
      company: `Empresa ${n}`,
      title: 'Pessoa Desenvolvedora',
      description: `Envie seu currículo para vagas${n}@empresa.example`,
      location: null,
      work_model: null,
      contract_type: null,
      seniority: null,
      salary_min: null,
      salary_max: null,
      salary_currency: null,
      posted_at: null,
      status: 'active',
      last_seen_at: new Date().toISOString(),
      ...change,
    });

    /** A prévia lendo a staging, como a descoberta faz. */
    function pelaDescoberta(rows: CrawlerJobRow[]) {
      return new EmailPreviewService(
        prisma,
        batches,
        new CrawlerJobEmailAdSource(
          (work) =>
            work({
              execute: () => Promise.resolve(),
              query: () => Promise.resolve(rows),
            }),
          new StoredJobEmailAdSource(prisma),
        ),
        new SentHistoryService(prisma, () => Promise.resolve(devscout)),
      );
    }

    const previewDe = (
      service: EmailPreviewService,
      mine: Configured,
      numbers: number[],
    ) =>
      service.preview({
        profileId: mine.profileId,
        items: numbers.map((n) => ({
          jobUrl: url(n),
          templateId: mine.template.id,
          adjustments: {},
        })),
      });

    it('elegível passa: sai pronta, com o destinatário lido da staging, sem criar vaga', async () => {
      const mine = await configured();
      const batch = await previewDe(pelaDescoberta([linha(1)]), mine, [1]);

      expect(batch.items[0]).toMatchObject({
        state: 'pronto',
        recipient: 'vagas1@empresa.example',
        evidence: { sourceUrl: url(1), address: 'vagas1@empresa.example' },
      });
      expect(await prisma.job.count()).toBe(0);
    });

    it('bloqueada não sai: encerrada no crawler, ou fora da staging', async () => {
      const mine = await configured();
      const batch = await previewDe(
        pelaDescoberta([linha(1, { status: 'closed' })]),
        mine,
        [1, 2],
      );

      expect(batch.items.map((item) => item.state)).toEqual([
        'bloqueado',
        'bloqueado',
      ]);
      expect(reasons(batch, 0)).toEqual(['vaga_encerrada']);
      expect(reasons(batch, 1)).toEqual(['anuncio_indisponivel']);
    });

    it('duplicidade bloqueia: o mesmo link já candidatado, mesmo sem salvar', async () => {
      const mine = await configured();
      await prisma.application.create({
        data: {
          status: 'aplicado',
          profile: { connect: { id: mine.profileId } },
          job: {
            create: {
              title: 'Pessoa Desenvolvedora',
              company: 'Empresa 1',
              url: url(1),
              source: 'crawler-solides',
            },
          },
        },
      });
      const batch = await previewDe(pelaDescoberta([linha(1)]), mine, [1]);

      expect(batch.items[0].state).toBe('bloqueado');
      expect(reasons(batch)).toEqual(['ja_enviada']);
    });

    it('duplicidade bloqueia também o que o DevScout enviou', async () => {
      const mine = await configured();
      devscout.add(
        sameJobKey({ company: 'Empresa 2', title: 'Pessoa Desenvolvedora' }),
      );
      const batch = await previewDe(pelaDescoberta([linha(2)]), mine, [2]);

      expect(batch.items[0].state).toBe('bloqueado');
      expect(reasons(batch)).toEqual(['ja_enviada']);
    });
  });
});
