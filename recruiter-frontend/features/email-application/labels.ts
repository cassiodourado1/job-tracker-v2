import type {
  EmailBlock,
  EmailBlockReason,
  TemplateLanguage,
} from "@recruit/shared";

export const LANGUAGE_LABELS: Record<TemplateLanguage, string> = {
  pt: "Português",
  en: "Inglês",
  es: "Espanhol",
};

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

  return `${REASONS[reason]}: ${reason === "variavel_ausente" ? `{${detail}}` : detail}`;
}
