import { readApplicationInstruction, EXCERPT_MAX } from './ad-instruction';

/** Anúncios sintéticos: nenhum vem de vaga real. */
describe('leitura da instrução de candidatura', () => {
  it('sem descrição não há instrução nem bloqueio extra', () => {
    expect(readApplicationInstruction(null)).toEqual({
      address: null,
      excerpt: null,
      requiredSubject: null,
      blocks: [],
    });
  });

  it('aceita a frase que pede o envio e guarda o trecho dela', () => {
    const reading = readApplicationInstruction(
      'Sobre a vaga. Envie seu currículo em PDF para vagas@empresa.example.',
    );

    expect(reading.address).toBe('vagas@empresa.example');
    expect(reading.excerpt).toBe(
      'Envie seu currículo em PDF para vagas@empresa.example.',
    );
    expect(reading.requiredSubject).toBeNull();
    expect(reading.blocks).toEqual([]);
  });

  it('endereço só no rodapé, genérico, não vira destinatário', () => {
    const reading = readApplicationInstruction(
      'Empresa de logística. Contato: contato@empresa.example',
    );

    expect(reading.address).toBeNull();
    expect(reading.blocks).toEqual([
      { reason: 'contato_generico', detail: null },
    ]);
  });

  it('endereço de recrutamento sem instrução não bloqueia nem libera', () => {
    const reading = readApplicationInstruction(
      'Dúvidas: vagas@empresa.example',
    );

    expect(reading.address).toBeNull();
    expect(reading.blocks).toEqual([]);
  });

  it('menção a envio sem endereço de candidatura não cria instrução', () => {
    // Falso positivo clássico: "envia" é verbo, mas não pede currículo.
    const reading = readApplicationInstruction(
      'Enviamos relatórios mensais para clientes. Contato: vagas@empresa.example',
    );

    expect(reading.address).toBeNull();
    expect(reading.blocks).toEqual([]);
  });

  it('dois endereços pedidos na mesma frase são ambíguos', () => {
    const reading = readApplicationInstruction(
      'Envie seu CV para vagas@empresa.example ou para rh@empresa.example.',
    );

    expect(reading.address).toBeNull();
    expect(reading.blocks).toEqual([
      { reason: 'endereco_ambiguo', detail: null },
    ]);
  });

  it('endereço de privacidade pedido como candidatura é contato genérico', () => {
    const reading = readApplicationInstruction(
      'Envie seu CV para privacidade@empresa.example.',
    );

    expect(reading.address).toBeNull();
    expect(reading.blocks).toEqual([
      { reason: 'contato_generico', detail: null },
    ]);
  });

  it('vaga encerrada bloqueia mesmo com instrução clara', () => {
    const reading = readApplicationInstruction(
      'Vaga encerrada em 10/12. Envie seu currículo para vagas@empresa.example.',
    );

    expect(reading.address).toBe('vagas@empresa.example');
    expect(reading.blocks).toEqual([
      { reason: 'vaga_encerrada', detail: null },
    ]);
  });

  it('vaga aberta não é lida como encerrada', () => {
    const reading = readApplicationInstruction(
      'Vaga aberta para time de plataforma. Envie seu CV para vagas@empresa.example.',
    );

    expect(reading.blocks).toEqual([]);
  });

  it('candidatura só por formulário é exclusiva de portal', () => {
    const reading = readApplicationInstruction(
      'Candidate-se pelo formulário no nosso site.',
    );

    expect(reading.address).toBeNull();
    expect(reading.blocks).toEqual([
      { reason: 'exclusiva_de_portal', detail: null },
    ]);
  });

  it('instrução de e-mail contradita por "somente pelo formulário" conflita', () => {
    const reading = readApplicationInstruction(
      'Envie seu currículo para vagas@empresa.example. Não aceitamos candidaturas por e-mail, somente pelo formulário.',
    );

    expect(reading.blocks).toEqual([
      { reason: 'instrucoes_conflitantes', detail: null },
    ]);
  });

  it('lê o assunto exigido quando o anúncio o informa', () => {
    const reading = readApplicationInstruction(
      'Envie seu currículo para vagas@empresa.example. Assunto: Vaga Front-end - Pessoa.',
    );

    expect(reading.address).toBe('vagas@empresa.example');
    expect(reading.requiredSubject).toBe('Vaga Front-end - Pessoa');
    expect(reading.blocks).toEqual([]);
  });

  it.each([
    ['Envie CV para vagas@example.org, assunto Angular', 'Angular'],
    [
      'Envie CV para vagas@example.org, assunto Vaga de Angular - 123.',
      'Vaga de Angular - 123',
    ],
    [
      'Envie CV para vagas@example.org, assunto Angular - Seu nome',
      'Angular - Seu nome',
    ],
    [
      'Envie CV para vagas@example.org com o assunto "vaga angular" até sexta.',
      'vaga angular',
    ],
  ])('lê o assunto sem dois-pontos em %j', (text, subject) => {
    const reading = readApplicationInstruction(text);

    expect(reading.requiredSubject).toBe(subject);
    expect(reading.blocks).toEqual([]);
  });

  it('assunto sem fim claro não é adivinhado', () => {
    expect(
      readApplicationInstruction(
        'Envie CV para vagas@example.org, assunto Angular e aguarde retorno.',
      ),
    ).toMatchObject({
      requiredSubject: null,
      blocks: [{ reason: 'instrucao_pendente', detail: 'assunto' }],
    });
  });

  it('assunto citado sem dar para ler pende a instrução', () => {
    const reading = readApplicationInstruction(
      'Envie seu currículo para vagas@empresa.example com o assunto indicado no edital.',
    );

    expect(reading.requiredSubject).toBeNull();
    expect(reading.blocks).toEqual([
      { reason: 'instrucao_pendente', detail: 'assunto' },
    ]);
  });

  it('remove controles invisíveis do trecho, que vai à tela como texto', () => {
    const reading = readApplicationInstruction(
      'Envie seu currículo para vagas@empresa.example​.',
    );

    expect(reading.address).toBe('vagas@empresa.example');
    expect(reading.excerpt).not.toContain('​');
  });

  it('verbo de envio longe do endereço, fora da janela de 160 caracteres, não basta', () => {
    // Sem ponto no enchimento: tudo fica numa frase só, com o verbo fora da janela.
    const filler =
      'texto institucional sobre a empresa e sua história, '.repeat(5);
    const reading = readApplicationInstruction(
      `Envie seu currículo ${filler}para vagas@empresa.example.`,
    );

    expect(reading.address).toBeNull();
    expect(reading.blocks).toEqual([]);
  });

  it('endereço de acomodação pedido como candidatura bloqueia como genérico', () => {
    const reading = readApplicationInstruction(
      'Envie seu currículo para vagas@empresa.example. Se precisar de acomodação, avise.',
    );

    expect(reading.address).toBeNull();
    expect(reading.blocks).toEqual([
      { reason: 'contato_generico', detail: null },
    ]);
  });

  it('exemplo de golpe com endereço não vira destinatário', () => {
    const reading = readApplicationInstruction(
      'Exemplo de golpe: envie seu currículo para pagamento@empresa.example.',
    );

    expect(reading.address).toBeNull();
    expect(reading.blocks).toEqual([
      { reason: 'contato_generico', detail: null },
    ]);
  });

  it('dúvida sobre a vaga com envio para endereço de recrutador bloqueia', () => {
    const reading = readApplicationInstruction(
      'Dúvidas sobre a vaga? Envie sua pergunta com o CV para rh@empresa.example.',
    );

    expect(reading.address).toBeNull();
    expect(reading.blocks).toEqual([
      { reason: 'contato_generico', detail: null },
    ]);
  });

  it('trecho longo é cortado no limite do contrato', () => {
    const reading = readApplicationInstruction(
      `Envie seu currículo para vagas@empresa.example ${'x'.repeat(800)}.`,
    );

    expect(reading.excerpt?.length).toBeLessThanOrEqual(EXCERPT_MAX);
    expect(reading.excerpt?.endsWith('…')).toBe(true);
  });
});
