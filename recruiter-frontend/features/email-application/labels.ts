import type {
  EmailBatchItem,
  EmailBlock,
  EmailBlockReason,
  EmailItemState,
  EmailTemplate,
  EmailTransportMode,
  EmailVariable,
  ResumeFile,
  TemplateLanguage,
} from "@recruit/shared";

/**
 * A frase do modo de envio, igual na revisão e nas configurações. Com o
 * Gmail ligado, dizer "simulado" faria a pessoa confirmar achando que nada
 * sai; com a configuração incompleta, nada sai e a vaga fica na fila.
 */
export function transportModeText(
  mode: EmailTransportMode | undefined,
): string {
  if (mode === "gmail") {
    return "Envio real pelo Gmail: ao confirmar, cada mensagem sai da sua conta e a candidatura fica registrada como aplicada.";
  }
  if (mode === "gmail_incompleto") {
    return "Envio pelo Gmail ligado, mas a configuração está incompleta: nada sai e as vagas ficam na fila até corrigir o .env e reiniciar o backend.";
  }
  return "Envio simulado: nenhuma mensagem sai deste computador e o simulado não gasta o limite do dia.";
}

export const LANGUAGE_LABELS: Record<TemplateLanguage, string> = {
  pt: "Português",
  en: "Inglês",
  es: "Espanhol",
};

/** O que cada variável vira, em palavras de quem escreve o modelo. */
export const VARIABLE_LABELS: Record<EmailVariable, string> = {
  job_title: "Cargo da vaga",
  company: "Empresa",
  sender_name: "Seu nome",
  contact_info: "Seu email e telefone",
  whatsapp_link: "Link do WhatsApp",
  linkedin_link: "Link do LinkedIn",
  github_link: "Link do GitHub",
  portfolio: "Link do portfólio",
};

/** "Front pleno · Front-end · Inglês · cv.pdf (v2)": o que distingue modelos. */
export function templateSummary(
  template: EmailTemplate,
  files: readonly ResumeFile[],
): string {
  const file = files.find(({ id }) => id === template.resumeFileId);

  return [
    template.name,
    template.role,
    LANGUAGE_LABELS[template.language],
    file ? `${file.fileName} (v${file.version})` : "sem PDF",
  ].join(" · ");
}

const REASONS: Record<EmailBlockReason, string> = {
  anuncio_indisponivel: "Não consegui ler o anúncio agora",
  sem_instrucao: "O anúncio não pede candidatura por email",
  endereco_ambiguo: "O anúncio traz mais de um endereço possível",
  contato_generico: "O email do anúncio não é para candidatura",
  exclusiva_de_portal: "A candidatura é só pelo portal",
  vaga_encerrada: "A vaga está encerrada",
  instrucoes_conflitantes: "O anúncio dá instruções contraditórias",
  instrucao_pendente: "O anúncio pede algo que falta na mensagem",
  remetente_ausente: "Falta configurar o remetente",
  variavel_ausente: "Falta preencher no perfil",
  variavel_malformada: "Há chaves que não formam uma variável",
  conteudo_invalido: "Texto vazio ou longo demais",
  assunto_exigido_ausente: "Falta o assunto que o anúncio exige",
  pdf_ausente: "Falta escolher o PDF",
  pdf_invalido: "O PDF tem um problema",
  ja_enviada: "Você já se candidatou a esta vaga",
  em_outro_lote: "A vaga já está na fila de outro lote",
  possivel_duplicada: "Você já se candidatou a uma vaga igual desta empresa",
};

export function blockText({ reason, detail }: EmailBlock): string {
  if (!detail) {
    return REASONS[reason];
  }

  if (reason === "variavel_ausente") {
    const label = VARIABLE_LABELS[detail as EmailVariable]?.toLowerCase() ?? detail;

    // Cargo e empresa vêm do anúncio: mandar preencher o perfil não resolveria.
    if (detail === "job_title" || detail === "company") {
      return `O anúncio não informa: ${label}`;
    }

    return `${REASONS[reason]}: ${label}`;
  }

  return `${REASONS[reason]}: ${detail}`;
}

/** Estado do item em português, sem o nome técnico do provedor. */
const STATE_LABEL: Record<EmailItemState, string> = {
  bloqueado: "Bloqueada",
  pronto: "Pronta",
  na_fila: "Na fila",
  enviando: "Enviando",
  aceito: "Enviada",
  recusado: "Recusada",
  incerto: "Resultado incerto",
  cancelado: "Cancelada",
};

export function stateText(item: EmailBatchItem): string {
  if (item.state === "aceito" && item.providerMessageId?.startsWith("simulado-")) {
    return "Enviada (simulado)";
  }

  return STATE_LABEL[item.state];
}

/** Resumo do andamento, também usado no histórico. */
export function progressText(items: EmailBatchItem[]): string {
  const count = (state: EmailItemState) =>
    items.filter((item) => item.state === state).length;

  return [
    `${count("aceito")} enviada${count("aceito") === 1 ? "" : "s"}`,
    `${count("na_fila") + count("enviando")} na fila`,
    `${count("recusado")} recusada${count("recusado") === 1 ? "" : "s"}`,
    `${count("incerto")} incerta${count("incerto") === 1 ? "" : "s"}`,
  ].join(" · ");
}
