import {
  emailSettingsSchema,
  saveEmailSettingsSchema,
  templateBodySchema,
  templateSubjectSchema,
  uploadResumeFileSchema,
} from '@recruit/shared';
import {
  composeContent,
  fillRequiredSubject,
  whatsappLink,
} from './compose-content';
import type { ContentInput } from './compose-content';
import { pdfProblem } from './pdf-file';

/** Tudo sintético. */
const input: ContentInput = {
  job: { title: 'Pessoa Desenvolvedora', company: 'Empresa Exemplo' },
  subject: 'Candidatura para {job_title}: {sender_name}',
  body: 'Olá, {company}.',
  settings: {
    senderName: 'Pessoa Exemplo',
    senderAddress: 'pessoa@remetente.example',
    signature: '{sender_name}\n{contact_info}\n{linkedin_link}',
    dailyLimit: 10,
  },
  profile: {
    email: 'contato@pessoa.example',
    phone: '(11) 90000-0000',
    links: {
      linkedin: 'https://linkedin.example/in/pessoa',
      github: null,
      website: null,
    },
  },
  requiredSubject: null,
  subjectAdjusted: false,
};

describe('composeContent', () => {
  it('preenche assunto, corpo e assinatura', () => {
    expect(composeContent(input)).toEqual({
      subject: 'Candidatura para Pessoa Desenvolvedora: Pessoa Exemplo',
      body: 'Olá, Empresa Exemplo.\n\nPessoa Exemplo\ncontato@pessoa.example | (11) 90000-0000\nhttps://linkedin.example/in/pessoa',
      blocks: [],
    });
  });

  it('variável sem valor bloqueia e vira uma frase, nunca a chave crua', () => {
    const content = composeContent({ ...input, body: 'Código: {github_link}' });

    expect(content.body).toContain('Código: [falta: link do GitHub]\n');
    expect(content.body).not.toContain('{github_link}');
    expect(content.blocks).toEqual([
      { reason: 'variavel_ausente', detail: 'github_link' },
    ]);
  });

  it.each(['{{company}}', '{ company }', '{job-title}', 'Olá {'])(
    'chave que não é variável bloqueia: %j',
    (body) => {
      expect(composeContent({ ...input, body }).blocks).toEqual([
        { reason: 'variavel_malformada', detail: 'mensagem' },
      ]);
    },
  );

  it('sem remetente, bloqueia uma vez só', () => {
    expect(composeContent({ ...input, settings: null }).blocks).toEqual([
      { reason: 'remetente_ausente', detail: null },
    ]);
  });

  it('variável escrita no nome da empresa não é trocada', () => {
    const { body } = composeContent({
      ...input,
      job: { title: 'Vaga', company: '{contact_info}' },
    });

    expect(body).toMatch(/^Olá, \{contact_info\}\./);
  });

  it('quebra de linha no título da vaga não chega ao assunto', () => {
    const { subject } = composeContent({
      ...input,
      job: { title: 'Vaga\r\nBcc: x@y.example', company: 'Empresa' },
    });

    expect(subject).toBe(
      'Candidatura para Vaga Bcc: x@y.example: Pessoa Exemplo',
    );
  });

  it('título enorme estoura o assunto e bloqueia', () => {
    expect(
      composeContent({
        ...input,
        job: { title: 'x'.repeat(300), company: 'Empresa' },
      }).blocks,
    ).toContainEqual({ reason: 'conteudo_invalido', detail: 'assunto' });
  });

  describe('assunto exigido pelo anúncio', () => {
    const requiredSubject = 'Vaga 123 (Front-end) $&';

    it('substitui o do modelo, ao pé da letra', () => {
      const content = composeContent({ ...input, requiredSubject });

      expect(content.subject).toBe(requiredSubject);
      expect(content.blocks).toEqual([]);
    });

    it('variável no texto do anúncio não é trocada, e bloqueia', () => {
      const content = composeContent({
        ...input,
        requiredSubject: 'Vaga 123 {company}',
      });

      expect(content.subject).toBe('Vaga 123 {company}');
      expect(content.blocks).toEqual([
        { reason: 'instrucao_pendente', detail: 'assunto' },
      ]);
    });

    it.each([
      ['Angular - Seu Nome', 'Angular - Pessoa Exemplo'],
      ['[Vaga 123] [Nome]', '[Vaga 123] Pessoa Exemplo'],
      ['Angular - nome', 'Angular - Pessoa Exemplo'],
      ['Front-end | Nome completo', 'Front-end | Pessoa Exemplo'],
      ['Angular <your name>', 'Angular Pessoa Exemplo'],
      ['Nome do(a) candidato(a) - QA', 'Pessoa Exemplo - QA'],
    ])('põe o seu nome em %j', (required, subject) => {
      expect(composeContent({ ...input, requiredSubject: required })).toEqual(
        expect.objectContaining({ subject, blocks: [] }),
      );
    });

    it.each(['Angular - [cidade]', 'Angular - sua pretensão', 'QA <código>'])(
      'não adivinha a lacuna de %j',
      (required) => {
        expect(fillRequiredSubject(required, 'Pessoa Exemplo').pending).toBe(
          true,
        );
      },
    );

    it('aceita o seu assunto quando ele contém o exigido', () => {
      const content = composeContent({
        ...input,
        subject: 'VAGA 123 - {sender_name}',
        requiredSubject: 'Vaga 123',
        subjectAdjusted: true,
      });

      expect(content.subject).toBe('VAGA 123 - Pessoa Exemplo');
      expect(content.blocks).toEqual([]);
    });

    it('bloqueia o seu assunto quando falta o exigido', () => {
      expect(
        composeContent({
          ...input,
          requiredSubject: 'Vaga 123',
          subjectAdjusted: true,
        }).blocks,
      ).toEqual([{ reason: 'assunto_exigido_ausente', detail: 'Vaga 123' }]);
    });
  });
});

describe('whatsappLink', () => {
  it.each([
    ['(11) 90000-0000', 'https://wa.me/5511900000000'],
    ['+55 11 90000-0000', 'https://wa.me/5511900000000'],
    ['5511900000000', 'https://wa.me/5511900000000'],
    ['+351 900 000 000', 'https://wa.me/351900000000'],
    ['90000-0000', null],
    [null, null],
  ])('%j vira %j', (phone, link) => {
    expect(whatsappLink(phone)).toBe(link);
  });
});

describe('contratos da configuração', () => {
  it('recusa variável desconhecida, e link no assunto', () => {
    expect(templateBodySchema.safeParse('Olá {Empresa}').success).toBe(false);
    expect(templateBodySchema.safeParse('{portfolio}').success).toBe(true);
    expect(templateSubjectSchema.safeParse('{portfolio}').success).toBe(false);
  });

  it('recusa ao salvar chave que não forma variável', () => {
    expect(templateSubjectSchema.safeParse('{{company}}').success).toBe(false);
    expect(templateBodySchema.safeParse('Olá, { company }').success).toBe(
      false,
    );
    expect(
      saveEmailSettingsSchema.safeParse({
        profileId: 'p',
        ...input.settings,
        signature: '{sender-name}',
      }).success,
    ).toBe(false);
  });

  it('recusa quebra de linha no nome do remetente e teto fora da faixa', () => {
    const valid = input.settings!;

    expect(emailSettingsSchema.safeParse(valid).success).toBe(true);
    for (const change of [
      { senderName: 'P\nBcc: x@y.example' },
      { dailyLimit: 0 },
      { dailyLimit: 1000 },
      { senderAddress: 'a@x.example, b@x.example' },
    ]) {
      expect(
        emailSettingsSchema.safeParse({ ...valid, ...change }).success,
      ).toBe(false);
    }
  });

  it.each(['../cv.pdf', 'cv.docx', 'c\nv.pdf', '.pdf'])(
    'recusa %j como nome de arquivo',
    (fileName) => {
      expect(
        uploadResumeFileSchema.safeParse({
          profileId: 'p',
          fileName,
          contentBase64: 'eA==',
        }).success,
      ).toBe(false);
    },
  );
});

describe('pdfProblem', () => {
  it('aceita um PDF inteiro, e recusa outro formato, cortado ou grande', () => {
    expect(pdfProblem(Buffer.from('%PDF-1.7\nx\n%%EOF\n'))).toBeNull();
    expect(pdfProblem(Buffer.from('PK\u0003\u0004 docx %%EOF'))).toMatch(
      /não é um PDF/,
    );
    expect(pdfProblem(Buffer.from('%PDF-1.7\ncortado'))).toMatch(/incompleto/);
    expect(pdfProblem(Buffer.alloc(5 * 1024 * 1024 + 1))).toMatch(/5 MB/);
  });
});
