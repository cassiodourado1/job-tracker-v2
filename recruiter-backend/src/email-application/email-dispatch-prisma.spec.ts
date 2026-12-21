import { randomUUID } from 'node:crypto';
import type {
  ConfirmEmailBatchInput,
  EmailBatch,
  EmailEvidence,
} from '@recruit/shared';
import type { PrismaService } from '../prisma/prisma.service';
import { criarBancoDescartavel } from './banco-descartavel';
import type { BancoDescartavel } from './banco-descartavel';
import { EmailAdSource } from './email-ad.source';
import type { EmailAd } from './email-ad.source';
import { EmailBatchService } from './email-batch.service';
import { EmailDispatchService } from './email-dispatch.service';
import { EmailPreviewService } from './email-preview.service';
import { EmailSetupService } from './email-setup.service';
import { SentHistoryService } from './sent-history.service';
import { SimulatedTransport } from './transport/simulated-transport';

/**
 * Da confirmação ao envio simulado, com Postgres de verdade. Tudo SINTÉTICO
 * (`.example`). O transporte é o simulador: nada sai da máquina.
 */
const adminUrl = process.env.CRAWLER_TEST_DATABASE_URL;

if (!adminUrl && process.env.CI) {
  throw new Error('CRAWLER_TEST_DATABASE_URL ausente na CI.');
}

const describePg = adminUrl ? describe : describe.skip;
const SENDER = 'pessoa@remetente.example';
const pdf = (text: string) =>
  Buffer.from(`%PDF-1.4 ${text}\n%%EOF`).toString('base64');
const url = (n: number) => `https://vagas.example/${n}`;

class FakeAds extends EmailAdSource {
  readonly ads = new Map<string, EmailAd>();

  find(jobUrl: string): Promise<EmailAd | null> {
    return Promise.resolve(this.ads.get(jobUrl) ?? null);
  }
}

describePg(
  'despacho da candidatura por email: confirmar, cancelar e repetir',
  () => {
    let banco: BancoDescartavel;
    let prisma: PrismaService;
    let setup: EmailSetupService;
    let previews: EmailPreviewService;
    let dispatch: EmailDispatchService;
    let transport: SimulatedTransport;
    let ads: FakeAds;

    beforeAll(async () => {
      banco = await criarBancoDescartavel(adminUrl as string);
      prisma = banco.prisma;
    }, 60_000);

    afterAll(async () => {
      await banco?.drop();
    }, 30_000);

    beforeEach(() => {
      ads = new FakeAds();
      transport = new SimulatedTransport(SENDER);
      setup = new EmailSetupService(prisma);
      previews = new EmailPreviewService(
        prisma,
        new EmailBatchService(prisma),
        ads,
        new SentHistoryService(prisma, () => Promise.resolve(new Set())),
      );
      // Uma única instância: o que a fila entregar fica visível aqui.
      dispatch = new EmailDispatchService(prisma, () => transport);

      for (const n of [1, 2, 3, 4, 5]) {
        const evidence: EmailEvidence = {
          address: `vagas${n}@empresa.example`,
          excerpt: 'Envie seu currículo por email',
          sourceUrl: url(n),
          requiredSubject: null,
          checkedAt: new Date().toISOString(),
        };
        ads.ads.set(url(n), {
          company: `Empresa ${n}`,
          title: 'Pessoa Desenvolvedora',
          evidence,
          blocks: [],
        });
      }
    });

    afterEach(async () => {
      await prisma.profile.deleteMany();
    });

    async function configured() {
      const { id: profileId } = await prisma.profile.create({
        data: { name: 'Pessoa Exemplo' },
      });
      await setup.saveSettings({
        profileId,
        senderName: 'Pessoa Exemplo',
        senderAddress: SENDER,
        signature: '',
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

      return { profileId, templateId: template.id };
    }

    /** Só as vagas marcadas entram na prévia: 2 de 5 na tela, 2 aqui. */
    function previewOf(
      profileId: string,
      templateId: string,
      numbers: number[],
    ): Promise<EmailBatch> {
      return previews.preview({
        profileId,
        items: numbers.map((n) => ({
          jobUrl: url(n),
          templateId,
          adjustments: {},
        })),
      });
    }

    function approve(
      batch: EmailBatch,
      idempotencyKey = randomUUID(),
    ): ConfirmEmailBatchInput {
      return {
        profileId: batch.profileId,
        revision: batch.revision,
        itemIds: batch.items
          .filter((item) => item.state === 'pronto')
          .map((item) => item.id),
        idempotencyKey,
      };
    }

    it('duas de cinco marcadas: confirmar gera exatamente dois envios, um por vaga', async () => {
      const { profileId, templateId } = await configured();
      const batch = await previewOf(profileId, templateId, [2, 4]);

      // Antes de confirmar, nada na fila: a prévia não envia.
      expect(await dispatch.drainFor(profileId)).toBe(0);
      expect(transport.sent).toHaveLength(0);

      await previews.confirm(batch.id, approve(batch));
      expect(await dispatch.drainFor(profileId)).toBe(2);

      expect(transport.sent.map((m) => m.to)).toEqual([
        'vagas2@empresa.example',
        'vagas4@empresa.example',
      ]);
      expect(transport.sent.every((m) => m.from.address === SENDER)).toBe(true);
    });

    it('cancelar na prévia produz zero envios', async () => {
      const { profileId, templateId } = await configured();
      const batch = await previewOf(profileId, templateId, [1, 2]);

      await new EmailBatchService(prisma).cancel(batch.id, profileId);

      expect(await dispatch.drainFor(profileId)).toBe(0);
      expect(transport.sent).toHaveLength(0);
    });

    it('repetir a confirmação com a mesma chave não envia de novo', async () => {
      const { profileId, templateId } = await configured();
      const batch = await previewOf(profileId, templateId, [1, 3]);
      const key = randomUUID();

      await previews.confirm(batch.id, approve(batch, key));
      await previews.confirm(batch.id, approve(batch, key));
      await dispatch.drainFor(profileId);

      expect(transport.sent).toHaveLength(2);
    });
  },
);
