import { randomUUID } from 'node:crypto';
import type { ConfirmEmailBatchInput, EmailBatch } from '@recruit/shared';
import type { PrismaService } from '../prisma/prisma.service';
import { criarBancoDescartavel } from './banco-descartavel';
import type { BancoDescartavel } from './banco-descartavel';
import { EmailBatchService } from './email-batch.service';
import { EmailSenderService } from './email-sender.service';
import type { ItemDraft } from './item-draft';
import { sha256 } from './outgoing';
import { SimulatedTransport } from './transport/simulated-transport';
import type { SimulatedBehavior } from './transport/simulated-transport';

/** Estes specs testam a fila e o banco; a revalidação tem a sua suíte. */
const semRevisao = () => Promise.resolve(null);

/**
 * Da prévia ao resultado, com Postgres de verdade e provedor simulado. Tudo
 * SINTÉTICO (`.example`): nenhuma mensagem sai da máquina.
 *
 * Roda com `CRAWLER_TEST_DATABASE_URL`, a mesma do contrato do crawler: um
 * usuário que possa criar banco num Postgres descartável, nunca o de uso.
 */
const adminUrl = process.env.CRAWLER_TEST_DATABASE_URL;

if (!adminUrl && process.env.CI) {
  throw new Error(
    'CRAWLER_TEST_DATABASE_URL ausente na CI: a trava contra envio em dobro tem de ser testada.',
  );
}

const describePg = adminUrl ? describe : describe.skip;
const SENDER = 'pessoa@remetente.example';
const PDF = Buffer.from('%PDF-1.4 sintético\n%%EOF');

describePg('candidatura por email, da prévia ao envio simulado', () => {
  let banco: BancoDescartavel;
  let prisma: PrismaService;
  let batches: EmailBatchService;

  beforeAll(async () => {
    banco = await criarBancoDescartavel(adminUrl as string);
    prisma = banco.prisma;
    batches = new EmailBatchService(prisma);
  }, 60_000);

  afterAll(async () => {
    await banco?.drop();
  }, 30_000);

  // Os testes dividem o banco, e a fila é uma só por remetente.
  afterEach(async () => {
    await prisma.profile.deleteMany();
  });

  async function newProfile(dailyLimit = 20) {
    const profile = await prisma.profile.create({
      data: {
        name: 'Pessoa Exemplo',
        emailSettings: {
          create: {
            senderName: 'Pessoa Exemplo',
            senderAddress: SENDER,
            dailyLimit,
          },
        },
        resumeFiles: {
          create: {
            version: 1,
            fileName: 'curriculo.pdf',
            sha256: sha256(PDF),
            sizeBytes: PDF.length,
            content: PDF,
          },
        },
      },
      include: { resumeFiles: true },
    });

    return { id: profile.id, resumeFileId: profile.resumeFiles[0].id };
  }

  type TestProfile = Awaited<ReturnType<typeof newProfile>>;

  function draft(
    profile: TestProfile,
    n: number,
    overrides: Partial<ItemDraft> = {},
  ): ItemDraft {
    return {
      jobUrl: `https://vagas.example/${n}`,
      company: `Empresa ${n}`,
      title: 'Pessoa Desenvolvedora',
      evidence: {
        address: `vagas${n}@empresa.example`,
        excerpt: 'Envie seu currículo por email',
        sourceUrl: `https://vagas.example/${n}`,
        requiredSubject: null,
        checkedAt: new Date().toISOString(),
      },
      templateId: null,
      adjustments: {},
      senderName: 'Pessoa Exemplo',
      senderAddress: SENDER,
      recipient: `vagas${n}@empresa.example`,
      subject: `Candidatura ${n}`,
      body: `Mensagem ${n}`,
      resumeFileId: profile.resumeFileId,
      resumeSha256: sha256(PDF),
      blocks: [],
      ...overrides,
    };
  }

  function approve(
    batch: EmailBatch,
    overrides: Partial<ConfirmEmailBatchInput> = {},
  ): ConfirmEmailBatchInput {
    return {
      profileId: batch.profileId,
      revision: batch.revision,
      itemIds: batch.items
        .filter((item) => item.state === 'pronto')
        .map((item) => item.id),
      idempotencyKey: randomUUID(),
      ...overrides,
    };
  }

  function simulator(behavior?: SimulatedBehavior, client = prisma) {
    const transport = new SimulatedTransport(
      SENDER,
      behavior ? { behaviorFor: () => behavior } : {},
    );

    return {
      transport,
      sender: new EmailSenderService(client, transport, semRevisao),
    };
  }

  const states = (batch: EmailBatch) => batch.items.map((item) => item.state);

  it('duas de cinco vagas: dois envios individuais, e só depois da confirmação', async () => {
    const profile = await newProfile();
    const offered = [1, 2, 3, 4, 5].map((n) => draft(profile, n));
    const { transport, sender } = simulator();

    const preview = await batches.createPreview(profile.id, [
      offered[1],
      offered[3],
    ]);
    await sender.drain();
    expect(transport.sent).toHaveLength(0);

    await batches.confirm(preview.id, approve(preview));
    await sender.drain();

    expect(transport.sent.map((email) => email.to)).toEqual([
      'vagas2@empresa.example',
      'vagas4@empresa.example',
    ]);
    expect(sha256(transport.sent[0].attachment.content)).toBe(sha256(PDF));

    const done = await batches.findById(preview.id, profile.id);
    expect(states(done)).toEqual(['aceito', 'aceito']);
    expect(done.finished).toBe(true);
    expect(done.balance).toEqual({ limit: 20, used: 2, remaining: 18 });
  });

  it('cancelar na prévia: zero envios, e a confirmação deixa de valer', async () => {
    const profile = await newProfile();
    const { transport, sender } = simulator();
    const preview = await batches.createPreview(profile.id, [
      draft(profile, 1),
      draft(profile, 2),
    ]);

    await batches.cancel(preview.id, profile.id);
    await expect(
      batches.confirm(preview.id, approve(preview)),
    ).rejects.toMatchObject({ status: 409 });
    await sender.drain();

    expect(transport.sent).toHaveLength(0);
  });

  it('aprovar parte do lote envia só a parte aprovada', async () => {
    const profile = await newProfile();
    const { transport, sender } = simulator();
    const preview = await batches.createPreview(
      profile.id,
      [1, 2, 3].map((n) => draft(profile, n)),
    );

    const confirmed = await batches.confirm(
      preview.id,
      approve(preview, { itemIds: [preview.items[1].id] }),
    );
    await sender.drain();

    expect(states(confirmed)).toEqual(['cancelado', 'na_fila', 'cancelado']);
    expect(transport.sent).toHaveLength(1);
  });

  it('item bloqueado não é aprovável nem sai', async () => {
    const profile = await newProfile();
    const { transport, sender } = simulator();
    const preview = await batches.createPreview(profile.id, [
      draft(profile, 1),
      draft(profile, 2, {
        blocks: [{ reason: 'vaga_encerrada', detail: null }],
      }),
    ]);

    await expect(
      batches.confirm(
        preview.id,
        approve(preview, { itemIds: preview.items.map((item) => item.id) }),
      ),
    ).rejects.toMatchObject({ status: 409 });
    await sender.drain();
    expect(transport.sent).toHaveLength(0);
  });

  it('revisão diferente da que foi vista é recusada', async () => {
    const profile = await newProfile();
    const preview = await batches.createPreview(profile.id, [
      draft(profile, 1),
    ]);

    await expect(
      batches.confirm(preview.id, approve(preview, { revision: 'outra' })),
    ).rejects.toMatchObject({ status: 409 });
  });

  it('prévia nova aposenta a anterior', async () => {
    const profile = await newProfile();
    const old = await batches.createPreview(profile.id, [draft(profile, 1)]);
    await batches.createPreview(profile.id, [draft(profile, 2)]);

    expect((await batches.findById(old.id, profile.id)).status).toBe(
      'substituido',
    );
    await expect(batches.confirm(old.id, approve(old))).rejects.toMatchObject({
      status: 409,
    });
  });

  it('lote sem saldo é recusado inteiro, e recusa ou cancelamento devolvem o saldo', async () => {
    const profile = await newProfile(1);
    const two = await batches.createPreview(profile.id, [
      draft(profile, 1),
      draft(profile, 2),
    ]);
    await expect(batches.confirm(two.id, approve(two))).rejects.toMatchObject({
      status: 409,
    });
    expect(states(await batches.findById(two.id, profile.id))).toEqual([
      'pronto',
      'pronto',
    ]);

    const one = approve(two, { itemIds: [two.items[0].id] });
    expect((await batches.confirm(two.id, one)).balance.remaining).toBe(0);
    expect((await batches.cancel(two.id, profile.id)).balance.remaining).toBe(
      1,
    );
  });

  it('clique duplo simultâneo: um lote na fila, um envio por vaga', async () => {
    const profile = await newProfile();
    const { transport, sender } = simulator();
    const preview = await batches.createPreview(profile.id, [
      draft(profile, 1),
      draft(profile, 2),
    ]);
    const click = approve(preview);

    const results = await Promise.all([
      batches.confirm(preview.id, click),
      batches.confirm(preview.id, click),
    ]);
    await sender.drain();

    expect(results[0].items).toEqual(results[1].items);
    expect(transport.sent).toHaveLength(2);
  });

  it('vaga já enviada não entra em outro lote confirmado', async () => {
    const profile = await newProfile();
    const { transport, sender } = simulator();
    const first = await batches.createPreview(profile.id, [draft(profile, 1)]);
    await batches.confirm(first.id, approve(first));
    await sender.drain();

    const again = await batches.createPreview(profile.id, [draft(profile, 1)]);
    await expect(
      batches.confirm(again.id, approve(again)),
    ).rejects.toMatchObject({ status: 409 });
    await sender.drain();
    expect(transport.sent).toHaveLength(1);
  });

  it('duas instâncias esvaziando a mesma fila não repetem ninguém', async () => {
    const profile = await newProfile();
    const a = simulator();
    const b = simulator('aceita', banco.outraInstancia());
    const preview = await batches.createPreview(
      profile.id,
      Array.from({ length: 12 }, (_, n) => draft(profile, n)),
    );
    await batches.confirm(preview.id, approve(preview));

    await Promise.all([a.sender.drain(), b.sender.drain()]);

    const recipients = [...a.transport.sent, ...b.transport.sent].map(
      (email) => email.to,
    );
    expect(recipients).toHaveLength(12);
    expect(new Set(recipients).size).toBe(12);
  });

  it('resposta perdida vira incerto: segura a vaga e nunca reenvia', async () => {
    const profile = await newProfile();
    const lost = simulator('perde_resposta');
    const preview = await batches.createPreview(profile.id, [
      draft(profile, 1),
    ]);
    await batches.confirm(preview.id, approve(preview));

    await lost.sender.drain();
    await lost.sender.drain();
    await simulator().sender.drain();

    expect(lost.transport.sent).toHaveLength(1);
    expect(states(await batches.findById(preview.id, profile.id))).toEqual([
      'incerto',
    ]);

    const again = await batches.createPreview(profile.id, [draft(profile, 1)]);
    await expect(
      batches.confirm(again.id, approve(again)),
    ).rejects.toMatchObject({ status: 409 });
  });

  it('recusa definitiva libera a vaga para nova revisão', async () => {
    const profile = await newProfile();
    const preview = await batches.createPreview(profile.id, [
      draft(profile, 1),
    ]);
    await batches.confirm(preview.id, approve(preview));
    await simulator('recusa').sender.drain();

    const again = await batches.createPreview(profile.id, [draft(profile, 1)]);
    const retry = simulator();
    await batches.confirm(again.id, approve(again));
    await retry.sender.drain();
    expect(retry.transport.sent).toHaveLength(1);
  });

  it('processo morto no meio do envio: vira incerto, não volta à fila', async () => {
    const profile = await newProfile();
    const { transport, sender } = simulator();
    const preview = await batches.createPreview(profile.id, [
      draft(profile, 1),
      draft(profile, 2),
    ]);
    await batches.confirm(preview.id, approve(preview));
    const long = new Date(Date.now() - 60 * 60 * 1000);
    await prisma.emailBatchItem.update({
      where: { id: preview.items[0].id },
      data: { state: 'enviando', attemptId: 'morta', sendingAt: long },
    });
    // Um envio que acabou de começar não é um envio perdido.
    await prisma.emailBatchItem.update({
      where: { id: preview.items[1].id },
      data: { state: 'enviando', attemptId: 'viva', sendingAt: new Date() },
    });

    expect(await sender.markStaleAsUncertain()).toBe(1);
    await sender.drain();

    expect(transport.sent).toHaveLength(0);
    expect(states(await batches.findById(preview.id, profile.id))).toEqual([
      'incerto',
      'enviando',
    ]);
  });

  it('cancelar depois de confirmar tira só o que não saiu', async () => {
    const profile = await newProfile();
    const { transport, sender } = simulator();
    const preview = await batches.createPreview(profile.id, [
      draft(profile, 1),
      draft(profile, 2),
    ]);
    await batches.confirm(preview.id, approve(preview));
    await prisma.emailBatchItem.update({
      where: { id: preview.items[0].id },
      data: { state: 'enviando', attemptId: 'x', sendingAt: new Date() },
    });

    const cancelled = await batches.cancel(preview.id, profile.id);
    await sender.drain();

    expect(states(cancelled)).toEqual(['enviando', 'cancelado']);
    expect(transport.sent).toHaveLength(0);
  });

  it('PDF trocado no banco depois da aprovação não sai', async () => {
    const profile = await newProfile();
    const { transport, sender } = simulator();
    const preview = await batches.createPreview(profile.id, [
      draft(profile, 1),
    ]);
    await batches.confirm(preview.id, approve(preview));
    await prisma.resumeFile.update({
      where: { id: profile.resumeFileId },
      data: { content: Buffer.from('%PDF-1.4 outro\n%%EOF') },
    });

    await sender.drain();

    expect(transport.sent).toHaveLength(0);
    expect(
      (await batches.findById(preview.id, profile.id)).items[0].failure,
    ).toBe('O PDF não é o que foi aprovado');
  });

  it('máquina com outro remetente não toca na fila', async () => {
    const profile = await newProfile();
    const preview = await batches.createPreview(profile.id, [
      draft(profile, 1),
    ]);
    await batches.confirm(preview.id, approve(preview));
    const other = new SimulatedTransport('outra@remetente.example');

    await new EmailSenderService(prisma, other, semRevisao).drain();

    expect(other.sent).toHaveLength(0);
  });

  it('um perfil não lê, confirma nem cancela o lote do outro', async () => {
    const owner = await newProfile();
    const other = await newProfile();
    const preview = await batches.createPreview(owner.id, [draft(owner, 1)]);
    const notFound = { status: 404 };

    await expect(batches.findById(preview.id, other.id)).rejects.toMatchObject(
      notFound,
    );
    await expect(
      batches.confirm(preview.id, approve(preview, { profileId: other.id })),
    ).rejects.toMatchObject(notFound);
    await expect(batches.cancel(preview.id, other.id)).rejects.toMatchObject(
      notFound,
    );
  });

  it('histórico: lista só os lotes do perfil, do mais novo, com o andamento', async () => {
    const owner = await newProfile();
    const other = await newProfile();
    const antigo = await batches.createPreview(owner.id, [draft(owner, 1)]);
    await batches.createPreview(other.id, [draft(other, 2)]);
    const novo = await batches.createPreview(owner.id, [draft(owner, 3)]);

    const lista = await batches.listRecent(owner.id);

    expect(lista.map((batch) => batch.id)).toEqual([novo.id, antigo.id]);
    expect(lista[0].items).toHaveLength(1);
    expect(await batches.listRecent(other.id)).toHaveLength(1);
  });

  it('dois perfis podem se candidatar à mesma vaga', async () => {
    const { transport, sender } = simulator();

    for (const profile of [await newProfile(), await newProfile()]) {
      const preview = await batches.createPreview(profile.id, [
        draft(profile, 1),
      ]);
      await batches.confirm(preview.id, approve(preview));
    }
    await sender.drain();

    expect(transport.sent).toHaveLength(2);
  });
});
