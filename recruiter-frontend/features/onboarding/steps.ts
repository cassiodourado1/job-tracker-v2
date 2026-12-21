export interface TourStep {
  title: string;
  text: string;
  /** Lista curta, para a etapa que explica uma sequência. */
  items?: readonly string[];
  /** A tela da etapa. Sem ela, o tour fica onde estiver. */
  path?: string;
  /**
   * O que destacar: o `data-tour` do elemento. Se não estiver na tela, a etapa
   * aparece no centro, sem destaque.
   */
  target?: string;
}

/**
 * As etapas do tour, na ordem da jornada. Para mudar um texto ou a ordem, basta
 * mexer aqui; para destacar outra coisa, ponha `data-tour="nome"` no elemento.
 *
 * Só aponta para o que existe mesmo com o perfil vazio: quem acabou de chegar
 * não tem vaga nem candidatura na tela.
 */
export const TOUR_STEPS: readonly TourStep[] = [
  {
    title: "Boas-vindas ao Job Tracker",
    text: "Aqui você busca vagas de várias fontes num lugar só e acompanha cada candidatura, do envio à resposta. Veja o caminho em oito etapas curtas.",
  },
  {
    title: "Prepare seu perfil",
    text: "Preencha seus dados e experiências e clique em Salvar. É deste currículo que sai a compatibilidade com as vagas.",
    items: [
      "Procura vagas de Front-end, Back-end e Full Stack? Crie um perfil para cada uma em Trocar perfil.",
      "Os PDFs que vão anexados, por especialidade ou idioma, ficam nas Configurações, no topo da tela.",
    ],
    path: "/curriculo",
    target: "curriculo",
  },
  {
    title: "Encontre oportunidades",
    text: "Clique em Buscar para reunir vagas de portais, agregadores e sites de empresas. Mais vagas chegam conforme você rola.",
    items: [
      "Digite um cargo ou tecnologia para restringir a lista.",
      "Ampliar a área de busca inclui mais fontes e demora um pouco mais.",
    ],
    path: "/vagas",
    target: "busca",
  },
  {
    title: "Priorize as mais compatíveis",
    text: "Em Filtros, defina termos, local, modalidade, senioridade e a aderência mínima.",
    items: [
      "Com o currículo preenchido, o card mostra algo como “72% de match”: a parte das tecnologias da vaga que o seu currículo cita.",
      "Use para decidir o que ler primeiro. É uma estimativa, não uma garantia de contratação.",
    ],
    path: "/vagas",
    target: "filtros",
  },
  {
    title: "Organize suas oportunidades",
    text: "Nos cards de vaga, o marcador salva em Minhas vagas, para decidir depois. Já me candidatei registra o processo aqui.",
    items: [
      "Candidatou-se por fora? Use Nova candidatura: empresa e cargo bastam.",
      "Em cada processo você muda o status, edita e vê os detalhes.",
    ],
    path: "/candidaturas",
    target: "candidaturas",
  },
  {
    title: "Candidate-se por email",
    text: "Algumas vagas pedem o currículo por email. Prepare tudo nesta tela e envie a partir de Vagas:",
    items: [
      "Salve o remetente, guarde os PDFs e ajuste os modelos. Variáveis como {company} e {job_title} são trocadas pelos dados de cada vaga.",
      "Em Vagas, marque Só as que aceitam email e escolha uma ou várias.",
      "Revise destinatário, mensagem e currículo. Nada sai antes de você confirmar.",
      "O envio real depende do provedor de email configurado. Sem ele, o envio é só simulado.",
    ],
    path: "/candidaturas/por-email",
    target: "remetente",
  },
  {
    title: "Acompanhe seus resultados",
    text: "Atualize o status em Candidaturas a cada resposta. Os detalhes guardam o histórico, e esta tela mostra quantas avançaram e quanto demora a primeira resposta.",
    path: "/metricas",
    target: "metricas",
  },
  {
    title: "Agora é com você",
    text: "É aqui que a sua busca começa. Clique em Buscar e salve as vagas que interessarem.",
    items: [
      "Ainda não preencheu o Currículo? Comece por ele, para ver a compatibilidade nos cards.",
      "Vieram vagas fora do seu perfil? Ajuste os Filtros.",
      "Para rever este tour, abra as Configurações, no topo da tela.",
    ],
    path: "/vagas",
    target: "buscar",
  },
];
