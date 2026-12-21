/**
 * O que sai por aqui, e nada além: um remetente, UM destinatário, texto
 * simples e um PDF. Sem CC, CCO nem HTML no tipo, para nenhum adaptador poder
 * oferecê-los por engano.
 */
export interface OutgoingEmail {
  from: { name: string; address: string };
  to: string;
  subject: string;
  text: string;
  attachment: { fileName: string; content: Uint8Array };
  /** Identifica a tentativa no provedor, para conferir um resultado incerto. */
  attemptId: string;
}

/**
 * A resposta DEFINITIVA do provedor. O terceiro caso, "não sei", não é um
 * valor: é exceção. Assim um adaptador que esqueça de tratar uma falha cai em
 * `incerto`, que nunca reenvia, e não em `recusado`, que libera a vaga.
 *
 * `aceito` quer dizer que o provedor aceitou a mensagem, não que ela chegou.
 */
export type SendOutcome =
  | { outcome: 'aceito'; providerMessageId: string }
  | { outcome: 'recusado'; reason: string };

export interface EmailTransport {
  /** A conta desta máquina: só saem daqui itens aprovados com este remetente. */
  readonly senderAddress: string;
  /**
   * Se um aceite vira candidatura registrada (`aplicado`, com a data e o
   * evento). Só o Gmail real responde `true`. O simulador do app responde
   * `false`: registrar "aplicado" para algo que nunca saiu seria mentira no
   * seu acompanhamento.
   */
  readonly registersApplication: boolean;
  send(email: OutgoingEmail): Promise<SendOutcome>;
}

/** Como a fila ganha um transporte para cada remetente. Token de DI. */
export type EmailTransportFactory = (senderAddress: string) => EmailTransport;
