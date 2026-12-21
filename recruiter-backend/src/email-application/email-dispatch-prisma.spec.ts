import { randomUUID } from 'node:crypto';
import type {
  ConfirmEmailBatchInput,
  EmailBatch,
  EmailEvidence,
} from '@recruit/shared';
import { sameJobKey } from '../job/discovery/grouping';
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
import type { OutgoingEmail, SendOutcome } from './transport/email-transport';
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
const addressOf = (n: number) => `vagas${n}@empresa.example`;

class FakeAds extends EmailAdSource {
  readonly ads = new Map<string, EmailAd>();

  find(jobUrl: string): Promise<EmailAd | null> {
    return Promise.resolve(this.ads.get(jobUrl) ?? null);
  }
}

/** Envio que demora: mede quantos estão em voo ao mesmo tempo. */
class SlowTransport extends SimulatedTransport {
  inFlight = 0;
  maxInFlight = 0;

  async send(email: OutgoingEmail): Promise<SendOutcome> {
    this.inFlight += 1;
    this.maxInFlight = Math.max(this.maxInFlight, this.inFlight);
    await new Promise((resolve) => setTimeout(resolve, 15));
    this.inFlight -= 1;

    return super.send(email);
  }
}

describePg(
  'despacho da candidatura por email: confirmar, cancelar e repetir',
  () => {
    let banco: BancoDescartavel;
    let prisma: PrismaService;
    let setup: EmailSetupService;
    let batches: EmailBatchService;
    let previews: EmailPreviewService;
    let dispatch: EmailDispatchService;
    let transport: SimulatedTransport;
    let ads: FakeAds;
    let devscout: Set<string>;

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
      transport = new SimulatedTransport(SENDER);
      setup = new EmailSetupService(prisma);
      batches = new EmailBatchService(prisma);
      const history = new SentHistoryService(prisma, () =>
        Promise.resolve(devscout),
      );
      previews = new EmailPreviewService(prisma, batches, ads, history);
      // O transporte é lido ao primeiro envio: trocar `transport` antes basta.
      dispatch = new EmailDispatchService(
        prisma,
        () => transport,
        ads,
        history,
      );

      for (const n of [1, 2, 3, 4, 5]) {
        ads.ads.set(url(n), adOf(n));
      }
    });

    afterEach(async () => {
      // Perfis primeiro: candidatura prende a vaga (Restrict).
      await prisma.profile.deleteMany();
      await prisma.job.deleteMany();
    });

    function adOf(n: number, overrides: Partial<EmailEvidence> = {}): EmailAd {
      return {
        company: `Empresa ${n}`,
        title: 'Pessoa Desenvolvedora',
        evidence: {
          address: addressOf(n),
          excerpt: 'Envie seu currículo por email',
          sourceUrl: url(n),
          requiredSubject: null,
          checkedAt: new Date().toISOString(),
          ...overrides,
        },
        blocks: [],
      };
    }

    async function configured(dailyLimit = 10) {
      const { id: profileId } = await prisma.profile.create({
        data: { name: 'Pessoa Exemplo' },
      });
      await setup.saveSettings({
        profileId,
        senderName: 'Pessoa Exemplo',
        senderAddress: SENDER,
        signature: '',
        dailyLimit,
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

    /** Prévia, confirmação e a primeira rodada da fila. */
    async function sendOf(numbers: number[]) {
      const { profileId, templateId } = await configured();
      const batch = await previewOf(profileId, templateId, numbers);
      await previews.confirm(batch.id, approve(batch));

      return { profileId, batchId: batch.id };
    }

    function itemsOf(profileId: string) {
      return prisma.emailBatchItem.findMany({
        where: { profileId },
        orderBy: { position: 'asc' },
      });
    }

    async function balanceOf(batchId: string, profileId: string) {
      return (await batches.findById(batchId, profileId)).balance;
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

      await batches.cancel(batch.id, profileId);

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

    describe('o que o transporte registra', () => {
      it('o simulador do app marca aceito, mas não registra candidatura', async () => {
        transport = new SimulatedTransport(SENDER, {
          registersApplication: false,
        });
        const { profileId } = await sendOf([1, 2]);

        await dispatch.drainFor(profileId);

        const items = await itemsOf(profileId);
        expect(items.map((item) => item.state)).toEqual(['aceito', 'aceito']);
        // Sem candidatura registrada, a vaga não fica presa: a reserva volta.
        expect(items.map((item) => item.reservationKey)).toEqual([null, null]);
        expect(await prisma.application.count({ where: { profileId } })).toBe(
          0,
        );
        expect(await prisma.statusEvent.count()).toBe(0);
        expect(await prisma.job.count()).toBe(0);
      });

      it('aceite registra aplicado, data, evento e o PDF efetivo, uma vez por vaga', async () => {
        const { profileId } = await sendOf([1, 2]);

        await dispatch.drainFor(profileId);

        const applications = await prisma.application.findMany({
          where: { profileId },
          include: { job: true, statusEvents: true },
          orderBy: { job: { url: 'asc' } },
        });
        expect(applications).toHaveLength(2);
        for (const application of applications) {
          expect(application.status).toBe('aplicado');
          expect(application.appliedAt).toBeInstanceOf(Date);
          expect(application.statusEvents).toHaveLength(1);
          expect(application.statusEvents[0]).toMatchObject({
            fromStatus: null,
            toStatus: 'aplicado',
            source: 'manual',
          });
          expect(application.statusEvents[0].note).toContain(
            'PDF curriculo.pdf (versão 1',
          );
        }
        expect(applications[0].job).toMatchObject({
          url: url(1),
          company: 'Empresa 1',
          title: 'Pessoa Desenvolvedora',
        });
      });

      it('repetir a fila não registra de novo, e o item guarda o id do provedor', async () => {
        const { profileId } = await sendOf([3]);

        await dispatch.drainFor(profileId);
        await dispatch.drainFor(profileId);
        await dispatch.recoverInterrupted();
        await dispatch.drainFor(profileId);

        expect(await prisma.application.count({ where: { profileId } })).toBe(
          1,
        );
        expect(await prisma.statusEvent.count()).toBe(1);
        expect(transport.sent).toHaveLength(1);
        const [item] = await itemsOf(profileId);
        expect(item.state).toBe('aceito');
        expect(item.providerMessageId).toMatch(/^simulado-/);
      });

      it('rascunho que já existia vira aplicado, sem uma segunda candidatura', async () => {
        const { profileId, templateId } = await configured();
        const job = await prisma.job.create({
          data: {
            url: url(1),
            company: 'Empresa 1',
            title: 'Pessoa Desenvolvedora',
          },
        });
        const draft = await prisma.application.create({
          data: { profileId, jobId: job.id, status: 'rascunho' },
        });
        const batch = await previewOf(profileId, templateId, [1]);
        await previews.confirm(batch.id, approve(batch));

        await dispatch.drainFor(profileId);

        const applications = await prisma.application.findMany({
          where: { profileId },
        });
        expect(applications.map((a) => a.id)).toEqual([draft.id]);
        expect(applications[0]).toMatchObject({ status: 'aplicado' });
        const events = await prisma.statusEvent.findMany({
          where: { applicationId: draft.id },
        });
        expect(events).toHaveLength(1);
        expect(events[0]).toMatchObject({
          fromStatus: 'rascunho',
          toStatus: 'aplicado',
        });
      });

      it('recusa definitiva libera a vaga e o saldo, e não registra nada', async () => {
        transport = new SimulatedTransport(SENDER, {
          behaviorFor: (email) =>
            email.to === addressOf(2) ? 'recusa' : 'aceita',
        });
        const { profileId, batchId } = await sendOf([1, 2]);

        await dispatch.drainFor(profileId);

        const [first, second] = await itemsOf(profileId);
        expect(first.state).toBe('aceito');
        expect(second).toMatchObject({
          state: 'recusado',
          reservationKey: null,
        });
        expect(await balanceOf(batchId, profileId)).toMatchObject({
          used: 1,
          remaining: 9,
        });
        expect(await prisma.application.count({ where: { profileId } })).toBe(
          1,
        );
      });

      it('resultado incerto mantém a reserva e nunca é reenviado', async () => {
        transport = new SimulatedTransport(SENDER, {
          behaviorFor: (email) =>
            email.to === addressOf(2) ? 'perde_resposta' : 'aceita',
        });
        const { profileId, batchId } = await sendOf([1, 2]);

        await dispatch.drainFor(profileId);
        expect(await dispatch.drainFor(profileId)).toBe(0);
        await dispatch.drainFor(profileId);

        const [, second] = await itemsOf(profileId);
        expect(second.state).toBe('incerto');
        expect(second.reservationKey).not.toBeNull();
        expect(
          transport.sent.filter((m) => m.to === addressOf(2)),
        ).toHaveLength(1);
        expect(await balanceOf(batchId, profileId)).toMatchObject({ used: 2 });
        // Incerto não vira candidatura registrada: o aceite nunca chegou.
        expect(await prisma.application.count({ where: { profileId } })).toBe(
          1,
        );
      });
    });

    describe('recuperação ao iniciar', () => {
      it('enviando de um processo anterior vira incerto, sem voltar à fila', async () => {
        const { profileId } = await sendOf([1, 2]);
        const [first] = await itemsOf(profileId);
        // Simula o processo que morreu depois de gravar `enviando`.
        await prisma.emailBatchItem.update({
          where: { id: first.id },
          data: {
            state: 'enviando',
            attemptId: randomUUID(),
            sendingAt: new Date(),
          },
        });

        await dispatch.onApplicationBootstrap();
        await dispatch.drainFor(profileId);

        const [recovered, other] = await itemsOf(profileId);
        expect(recovered).toMatchObject({
          state: 'incerto',
          failure: 'O envio foi interrompido. Confira os Enviados.',
        });
        expect(other.state).toBe('aceito');
        // Só a vaga que sobrou saiu: a interrompida não foi reenviada.
        expect(transport.sent.map((m) => m.to)).toEqual([addressOf(2)]);
      });
    });

    describe('revalidação antes de sair', () => {
      it('instrução do anúncio que mudou suspende só a vaga afetada, sem enviar', async () => {
        const { profileId, batchId } = await sendOf([1, 2]);
        ads.ads.set(url(1), adOf(1, { excerpt: 'Agora pedimos portfólio' }));

        await dispatch.drainFor(profileId);

        const [changed, intact] = await itemsOf(profileId);
        expect(changed).toMatchObject({
          state: 'cancelado',
          reservationKey: null,
        });
        expect(changed.failure).toContain('Nada foi enviado');
        expect(intact.state).toBe('aceito');
        expect(transport.sent.map((m) => m.to)).toEqual([addressOf(2)]);
        expect(await balanceOf(batchId, profileId)).toMatchObject({ used: 1 });
      });

      it('endereço trocado no anúncio também suspende', async () => {
        const { profileId } = await sendOf([1]);
        ads.ads.set(url(1), adOf(1, { address: 'outra@empresa.example' }));

        await dispatch.drainFor(profileId);

        const [item] = await itemsOf(profileId);
        expect(item.state).toBe('cancelado');
        expect(transport.sent).toHaveLength(0);
      });

      it('anúncio que passou a bloquear ou sumiu suspende sem enviar', async () => {
        const { profileId } = await sendOf([1, 2]);
        ads.ads.set(url(1), {
          ...adOf(1),
          blocks: [{ reason: 'vaga_encerrada', detail: null }],
        });
        ads.ads.delete(url(2));

        await dispatch.drainFor(profileId);

        const items = await itemsOf(profileId);
        expect(items.map((item) => item.state)).toEqual([
          'cancelado',
          'cancelado',
        ]);
        expect(transport.sent).toHaveLength(0);
      });

      it('candidatura pelo DevScout feita depois da confirmação bloqueia antes de sair', async () => {
        const { profileId } = await sendOf([1, 2]);
        devscout.add(
          sameJobKey({ company: 'Empresa 1', title: 'Pessoa Desenvolvedora' }),
        );

        await dispatch.drainFor(profileId);

        const [blocked, other] = await itemsOf(profileId);
        expect(blocked.state).toBe('cancelado');
        expect(blocked.failure).toContain('Você já se candidatou');
        expect(other.state).toBe('aceito');
        expect(transport.sent.map((m) => m.to)).toEqual([addressOf(2)]);
      });

      it('teto reduzido depois da confirmação: só o que cabe no novo limite sai', async () => {
        const { profileId } = await sendOf([1, 2]);
        await prisma.emailApplicationSettings.update({
          where: { profileId },
          data: { dailyLimit: 1 },
        });

        await dispatch.drainFor(profileId);

        const [first, second] = await itemsOf(profileId);
        expect(first.state).toBe('aceito');
        expect(second.state).toBe('cancelado');
        expect(second.failure).toContain('teto diário');
        expect(transport.sent).toHaveLength(1);
      });
    });

    it('chamadas concorrentes no mesmo processo enviam uma por vez', async () => {
      const slow = new SlowTransport(SENDER);
      transport = slow;
      const { profileId } = await sendOf([1, 2, 3]);

      await Promise.all([
        dispatch.drainFor(profileId),
        dispatch.drainFor(profileId),
      ]);

      expect(slow.sent).toHaveLength(3);
      expect(slow.maxInFlight).toBe(1);
    });

    it('duas instâncias no mesmo banco não passam do teto diário', async () => {
      const { profileId, templateId } = await configured(4);
      const batch = await previewOf(profileId, templateId, [1, 2, 3, 4]);
      await previews.confirm(batch.id, approve(batch));
      // Teto baixado depois da confirmação: só 2 podem sair, mesmo com as
      // duas instâncias disputando a fila ao mesmo tempo.
      await prisma.emailApplicationSettings.update({
        where: { profileId },
        data: { dailyLimit: 2 },
      });
      const outraDb = banco.outraInstancia();
      const segunda = new EmailDispatchService(
        outraDb,
        () => transport,
        ads,
        new SentHistoryService(outraDb, () => Promise.resolve(devscout)),
      );

      await Promise.all([
        dispatch.drainFor(profileId),
        segunda.drainFor(profileId),
      ]);

      expect(transport.sent).toHaveLength(2);
      const items = await itemsOf(profileId);
      expect(items.filter((item) => item.state === 'aceito')).toHaveLength(2);
      expect(items.filter((item) => item.state === 'cancelado')).toHaveLength(
        2,
      );
    });

    it('a candidatura simulada libera a vaga: um envio posterior a aceita', async () => {
      const { profileId, templateId } = await configured();
      transport = new SimulatedTransport(SENDER, {
        registersApplication: false,
      });
      const first = await previewOf(profileId, templateId, [1]);
      await previews.confirm(first.id, approve(first));
      await dispatch.drainFor(profileId);

      const again = await previewOf(profileId, templateId, [1]);
      expect(again.items.map((item) => item.state)).toEqual(['pronto']);
    });

    it('ensaio não gasta o teto que o despacho confere', async () => {
      const { profileId, templateId } = await configured(1);
      transport = new SimulatedTransport(SENDER, {
        registersApplication: false,
      });

      for (const n of [1, 2]) {
        const batch = await previewOf(profileId, templateId, [n]);
        await previews.confirm(batch.id, approve(batch));
        await dispatch.drainFor(profileId);
      }

      expect(transport.sent).toHaveLength(2);
    });

    it('a ordem de saída é a da confirmação, mesmo com revalidação no caminho', async () => {
      const { profileId } = await sendOf([4, 1, 5]);

      await dispatch.drainFor(profileId);

      expect(transport.sent.map((m) => m.to)).toEqual([
        addressOf(4),
        addressOf(1),
        addressOf(5),
      ]);
    });
  },
);
