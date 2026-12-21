import {
  canMoveEmailItem,
  emailSubjectSchema,
  RESERVED_EMAIL_ITEM_STATES,
  singleEmailAddressSchema,
} from '@recruit/shared';
import { balanceOf, startOfDay } from './daily-balance';
import { revisionOf } from './item-draft';
import type { ItemDraft } from './item-draft';
import { statesBefore } from './item-state';
import { composeOutgoing, sha256 } from './outgoing';

const PDF = Buffer.from('%PDF-1.4 sintético\n%%EOF');

const base: ItemDraft = {
  jobUrl: 'https://vagas.example/1',
  company: 'Empresa Exemplo',
  title: 'Pessoa Desenvolvedora',
  evidence: {
    address: 'vagas@empresa.example',
    excerpt: 'Envie seu currículo',
    sourceUrl: 'https://vagas.example/1',
    requiredSubject: null,
    checkedAt: '2026-12-21T12:00:00.000Z',
  },
  templateId: 'modelo',
  adjustments: {},
  senderName: 'Pessoa Exemplo',
  senderAddress: 'pessoa@remetente.example',
  recipient: 'vagas@empresa.example',
  subject: 'Candidatura',
  body: 'Mensagem',
  resumeFileId: 'pdf',
  resumeSha256: sha256(PDF),
  blocks: [],
};

describe('estados do item', () => {
  it('incerto nunca volta para a fila, e enviando não se cancela', () => {
    expect(canMoveEmailItem('incerto', 'na_fila')).toBe(false);
    expect(canMoveEmailItem('enviando', 'cancelado')).toBe(false);
    expect(canMoveEmailItem('bloqueado', 'na_fila')).toBe(false);
  });

  it('só se chega à fila vindo de pronto', () => {
    expect(statesBefore('na_fila')).toEqual(['pronto']);
  });

  it('incerto segura a vaga; recusado e cancelado não', () => {
    expect(RESERVED_EMAIL_ITEM_STATES).toContain('incerto');
    expect(RESERVED_EMAIL_ITEM_STATES).not.toContain('recusado');
    expect(RESERVED_EMAIL_ITEM_STATES).not.toContain('cancelado');
  });
});

describe('destinatário e assunto', () => {
  it.each([
    'a@empresa.example,b@empresa.example',
    'a@empresa.example; b@empresa.example',
    'Vagas <a@empresa.example>',
    'a@empresa.example\r\nBcc: b@empresa.example',
    'vagas arroba empresa.example',
  ])('recusa %j como destinatário', (value) => {
    expect(singleEmailAddressSchema.safeParse(value).success).toBe(false);
  });

  it.each(['Vaga\r\nBcc: b@empresa.example', 'Vaga\u2028x', 'Vaga\u202Ex'])(
    'recusa %j como assunto',
    (value) => {
      expect(emailSubjectSchema.safeParse(value).success).toBe(false);
    },
  );
});

describe('revisionOf', () => {
  it.each<[string, Partial<ItemDraft>]>([
    ['modelo', { templateId: 'outro' }],
    ['PDF', { resumeSha256: 'outro' }],
    ['destinatário', { recipient: 'outro@empresa.example' }],
    ['corpo', { body: 'Outra' }],
    ['remetente', { senderAddress: 'outra@remetente.example' }],
  ])('mudar %s muda a revisão', (_name, change) => {
    expect(revisionOf('p', [{ ...base, ...change }])).not.toBe(
      revisionOf('p', [base]),
    );
  });

  it('mudar perfil ou seleção muda a revisão', () => {
    expect(revisionOf('outro', [base])).not.toBe(revisionOf('p', [base]));
    expect(revisionOf('p', [base, base])).not.toBe(revisionOf('p', [base]));
  });

  it('reconferir o anúncio sem achar mudança mantém a revisão', () => {
    const evidence = {
      ...base.evidence!,
      checkedAt: '2026-12-21T18:00:00.000Z',
    };

    expect(revisionOf('p', [{ ...base, evidence }])).toBe(
      revisionOf('p', [base]),
    );
  });
});

describe('composeOutgoing', () => {
  const item = {
    ...base,
    attemptId: 'tentativa',
    resumeFile: { fileName: 'curriculo.pdf', content: PDF },
  };

  it('monta a mensagem com um destinatário e o PDF aprovado', () => {
    expect(composeOutgoing(item)).toMatchObject({
      ok: true,
      email: { to: 'vagas@empresa.example', attemptId: 'tentativa' },
    });
  });

  it.each([
    ['dois destinatários', { recipient: 'a@x.example,b@x.example' }],
    ['cabeçalho forjado no nome', { senderName: 'P\r\nBcc: b@x.example' }],
    ['corpo vazio', { body: ' ' }],
    ['PDF ausente', { resumeFile: null }],
    ['PDF trocado', { resumeSha256: 'outro' }],
  ])('recusa %s', (_name, change) => {
    expect(composeOutgoing({ ...item, ...change }).ok).toBe(false);
  });
});

describe('teto diário', () => {
  it('o dia vira à meia-noite de Brasília, não em UTC', () => {
    expect(startOfDay(new Date('2026-12-21T02:59:00Z')).toISOString()).toBe(
      '2026-12-20T03:00:00.000Z',
    );
    expect(startOfDay(new Date('2026-12-21T03:00:00Z')).toISOString()).toBe(
      '2026-12-21T03:00:00.000Z',
    );
  });

  it('baixar o teto abaixo do usado dá saldo zero, não negativo', () => {
    expect(balanceOf(3, 5).remaining).toBe(0);
  });
});
