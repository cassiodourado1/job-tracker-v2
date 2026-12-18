# Sites próprios nacionais — expansão de 17/12/2026

Frente para sair de poucos sites próprios coletando para pelo menos 50,
somando às fontes que o crawler já tinha (Sólides, Recruitee, QuickIn,
Abler, Workable, Enlizt etc.). Não substitui fonte nenhuma e não duplica
o que o job-tracker já lê direto (Gupy, InHire, Greenhouse, Lever, Ashby,
Workday, SmartRecruiters e afins viram só registro `covered`).

## Antes / depois

- Baseline informado no início da frente (17/12/2026, pós-PR #71):
  293 empresas, 268 monitoradas, 264 fontes enabled, **8 sites próprios**,
  18 kinds, 5.037 vagas ativas, 5.025 URLs únicas ativas, 431 anunciantes,
  98,1% de coletas completas. Esse retrato veio do staging em produção e
  **não foi re-medido no banco nesta frente** (sem acesso ao banco aqui);
  conferir com `job-crawler status` após o deploy.
- Validadas nesta frente com coleta real: **43 fontes de site próprio**
  com pelo menos 1 vaga real coletada cada — 41 sementes novas em
  `config/companies.yaml` + 2 sementes que já existiam (Homine Tecnologia
  e Mirante Tecnologia, pela home) e passaram a coletar com o adaptador
  novo.
- Total validado: **8 + 43 = 51 sites próprios** coletando, acima da meta
  de 50, sem contar landing sem vaga, banco de talentos, backlog ou
  página que só carrega por JavaScript.
- Sementes: 305 entradas (298 únicas; há duplicadas exatas antigas) →
  **346 entradas** com as 41 novas. As duplicadas antigas não foram
  mexidas nesta frente; `_seeds` deduplica por (nome, url) na leitura.
- As fontes novas só entram em produção depois de merge + deploy +
  `discover` na VM de coleta. Nada foi deployado nem descoberto no banco
  nesta frente.

## Método

1. Candidatos de listas manuais por setor/região (consultorias, software
   houses, startups, agências, ERP regional, indústria, varejo, saúde,
   educação, cooperativas), diretórios de associações e parques
   tecnológicos (Assespro-DF/MG, SINFOR-DF, DEATEC, Parque Tecnológico BA,
   Supera, Tecnosinos, Inova Unicamp, Parque SJC, Parque Sorocaba, PTI,
   CIETEC, BH-TEC, ABES) e busca web por frases exatas ("vagas abertas"
   + "trabalhe conosco" por setor/cidade). Busca só gera candidato;
   evidência é a coleta.
2. Sondagem com o próprio `PoliteClient` do crawler (rate limit por
   domínio, robots.txt respeitado, anti-SSRF): `descobrir` classifica e
   `coletar_site_proprio` coleta. 403, captcha e robots proibindo =
   descartado/suspenso, sem contornar.
3. Só conta quem classificou `site-proprio`/`json-ld` **e** coletou pelo
   menos 1 vaga com título de cargo real. Landing de carreiras sem vaga
   extraível fica monitorada, mas fora da contagem.
4. Rodadas de sondagem: 434 + 431 + 173 candidatos nas três rodadas
   grandes, mais varredura das 133 páginas monitoradas com 0 vagas e
   validações dirigidas. A maioria cai em ATS já coberto, landing JS,
   formulário/banco de talentos ou bloqueio — site próprio com vaga
   extraível é raro em empresa grande/média e aparece mais em empresa
   pequena/média, software house regional, agência, ERP regional,
   cooperativa, indústria e varejo regional.

## Adaptador de site próprio (`adapters_site.py`)

Ordem de coleta na página de carreiras, tudo no mesmo domínio
registrável:

1. JSON-LD `JobPosting`;
2. links de vaga na listagem + paginação `rel=next` (teto de 3 páginas;
   estourar marca a coleta como parcial, sem fechar vaga por ausência);
3. listagem de títulos em página única (headings de cargo sob marcador
   de listagem, identidade por slug do título);
4. WordPress REST público (`/wp-json/wp/v2/types`, tipos de vaga);
5. `sitemap.xml` filtrado por segmento de vaga e título de cargo.

Discovery (`discovery.py`) só aceita candidato no mesmo domínio
registrável, pontua segmento de carreiras, detecta ATS só em `href` real
(menção em texto não conta), para no primeiro bloqueio e segue link de
listagem própria (`/vagas`, `/oportunidades`, `/jobs`) a partir da
landing. Plataformas externas novas como `covered`: InHire, RHGestor,
TOTVS Atração de Talentos, Portal de Talentos Senior e Selecty — a
empresa não vira "site próprio" nem coleta duplicado. O extrator
(`extractors.py`) rejeita CTA/seção ("Benefícios", "Banco de Talentos",
"Confira nossas vagas", LinkedIn/Glassdoor etc.) e exige título que
pareça cargo. Fallback WordPress/sitemap bloqueado não suspende a fonte
se a página de carreiras respondeu; retorna parcial/vazio.

## Fontes validadas (coleta real em 17/12/2026)

Vagas = quantidade coletada na validação; amostra = primeiros títulos.

| Empresa | Página de carreiras | Vagas | Amostra |
|---|---|---:|---|
| Econverse | econverse.com.br/trabalhe-conosco | 3 | Dev fullstack pleno; Tech lead senior |
| Cobasi | cobasi.com.br/institucional/trabalhe-conosco | 6 | Trainee Cobasi; Gerente de Loja |
| Digitro | digitro.com/trabalhe-conosco | 9 | Executivo Comercial; Assistente de Facilities |
| Khomp | khomp.com/carreira | 1 | Analista de Suporte Técnico |
| Consistem | consistem.com.br/vagas | 5 | Programador; Analista de Sistemas |
| Ainda Vou Voar | sim.aindavouvoar.com.br/o/carreiras | 4 | Desenvolvedor(a) Full Stack; Designer UX/UI |
| Jurid IA | juridia.com.br/trabalhe-conosco | 7 | Desenvolvedor(a) Full Stack; SDR |
| Captar Agrobusiness | captaragro.com.br/trabalhe-conosco | 5 | Desenvolvedor; Assistente de Logística |
| Implanta | implanta.net.br/trabalhe-conosco | 1 | Instrutor(a) de Gestão de Rotinas |
| XTesting | xtesting.com.br/jobs | 4 | Analista de Teste; Analista de RPA Pleno |
| Fortes Tecnologia | fortestecnologia.com.br/trabalhe-conosco | 2 | Pessoa Desenvolvedora .NET/C# |
| Tron Informatica | tron.com.br/carreiras | 5 | Programador; Coordenador de Testes |
| FGV | portal.fgv.br/trabalhe-conosco | 1 | Auxiliar Técnico Comercial |
| Dalia | dalia.com.br/trabalhe-conosco | 21 | Auxiliar de Produção; Motorista |
| Spedy | spedy.com.br/carreiras | 1 | Analista de Marketing Digital |
| Inventti | inventti.com.br/vagas | 3 | Desenvolvedor(a) C#/.Net Core |
| WL Tech | wltech.com.br/trabalhe-conosco | 2 | Analista de Suporte de TI Pleno |
| Grupo JSI | grupojsi.com/trabalhe-conosco | 5 | Auxiliar de Logística; Supervisor de Operações |
| Toccato | toccato.com.br/trabalhe-conosco | 10 | Analista Comercial; Sales Ops |
| ISBrasil | isbrasil.com.br/carreiras | 2 | Analista Comercial; Analista de Suporte |
| Etools | etsi.com.br/trabalhe-conosco/vagas | 2 | Vendedora(o); Auxiliar de Produção |
| Yogh | yogh.com.br/trabalhe-conosco | 1 | Vaga desenvolvedor |
| Agencia Pine | agenciapine.com.br/trabalhe-conosco | 6 | Gestor de Tráfego; Customer Success (JSON-LD) |
| Vitalis Group | vitalisgroup.com.br/trabalhe-conosco | 5 | Desenvolvedor Full Stack; Analista de Processos |
| Ramper | ramper.com.br/vagas | 2 | Account Executive; Dev |
| Innoscience | innoscience.com.br/trabalhe-conosco | 2 | Consultor(a) de Inovação; Desenvolvedor(a) de Soluções com IA |
| Blue Marketing | bluemarketingassessoria.com.br/trabalhe-conosco | 4 | Gestor(a) de Tráfego Pago; Copywriter Sênior |
| Homine Tecnologia* | homine.tech/trabalhe-conosco | 8 | Consultor(a) SAP Sênior |
| Memory | memory.com.br/trabalhe-conosco | 4 | Desenvolvedor Backend Sênior/Pleno |
| SAN Internet | saninternet.com/trabalhe-conosco | 1 | Engenheiro(a) de Software |
| Mirante Tecnologia* | mirante.net.br/oportunidades | 33 | Product Owner; Desenvolvedor Node.js Sênior |
| Generalbelt | mail.generalbelt.com.br/trabalhe-conosco | 3 | Auxiliar de Produção; Vendedor Interno |
| Odin Compressores | odincompressores.com.br/trabalhe-conosco | 4 | Assistente E-commerce; Operador de Extrusora |
| Digitale | digitale.com.br/trabalhe-conosco | 1 | Atendimento Pleno |
| Tetra Educacao | tetraeducacao.com.br/vagas | 2 | Assistente de sucesso do aluno |
| Irmen | irmen.com.br/trabalhe-conosco | 5 | Analista de Departamento Pessoal |
| Real Custo | realcusto.com/vagas | 1 | Atendimento ao cliente |
| Orbee Labs | orbeelabs.com/carreiras | 4 | Desenvolvedor Fullstack; Designer UX/UI |
| AXS Ai MID | axsmid.com.br/carreiras | 2 | Designer Digital; Copywriter |
| Taking | taking.com.br/carreiras | 16 | Desenvolvedor(a) Sênior FullStack .NET/React; QA Automatizado SR |
| TwoBrains Technology | twobrainstechnology.com/pt/careers | 1 | Engenheiro(a) de Software Sênior Full-stack |
| Performa.AI | performa.ai/jobs | 1 | Consultor(a) Comercial |
| Moviq | moviq.com/carreiras | 8 | Analista Sênior Desenvolvedor Fullstack; Engenheiro(a) de Dados |

\* Já era semente pela home; discovery a partir da home foi revalidado e
coleta com o adaptador novo. Não ganhou semente duplicada.

Limitações honestas da coleta: título pode vir concatenado da página
(ex.: Digitale), listagem em página única gera identidade por slug do
título, e algumas páginas anunciam mais vagas do que o HTML estático
expõe (coleta rende menos que o anunciado; a fonte conta, a vaga que não
veio não é inventada).

## Bloqueios e descartes (não contam)

- **Bloqueio, sem contornar:** Versotech (captcha), EGS Sistemas (403),
  RAG Sistemas e Rede Central Farma (blocked na sondagem), ACATE (403 no
  diretório), ABRADi/Brasscom (captcha no diretório).
- **ATS externo, vira `covered`:** Bluesoft (RHGestor), Senior Sistemas e
  CIGAM (Portal de Talentos Senior), SmarAPD/Elotech/ADN (TOTVS Atração
  de Talentos), 3778 (Selecty), DP6 (InHire), Grupo Stra (Sólides) e as
  centenas de Gupy/InHire/Workday/Sólides das rodadas.
- **Só JavaScript / sem vaga no HTML:** Hands On, Codex, Mercadão
  Atacadista, MS Consultoria, Site Raiz, Colab, DIO, Graph Contabilidade,
  Tenshi, Infinity OnDemand (discovery falhou nas tentativas; página
  anuncia vagas, mas não coletou — fora da contagem até coletar).
- **Evergreen/banco de talentos:** Fiorilli (perfis frequentes), Sankhya
  (iframe externo), Siagri/Cast (LinkedIn como destino), Useall/Access/
  AMT/MXM (formulário sem vaga).
- **Fora de escopo:** agregadores (BNE, InfoJobs, Vagas.com, LinkedIn,
  Glassdoor, Indeed etc.) e portal global/internacional (GFT, Google,
  GitLab, HubSpot, Salesforce, Nvidia).

## Testes

`tests/test_site_proprio.py` (sintético, empresa-exemplo): domínio
registrável, rejeição de CTA/seção/externo, listagem por títulos com
marcador e parada em depoimentos, discovery ignorando externo e menção
textual a ATS, semente já sendo página de carreiras, coleta com
paginação, coleta via WordPress REST, marcadores variantes de listagem e
ATS externo virando `covered`. Suíte completa rodada antes do commit
(resultado no PR).

## Pendências pós-merge

1. Deploy na VM de coleta + `job-crawler discover` para cadastrar as
   sementes novas e reclassificar Homine/Mirante.
2. Conferir `job-crawler status` e a primeira coleta completa: quantas
   das 43 seguem coletando e quantas vagas novas entram na staging.
3. Duplicadas exatas antigas em `companies.yaml` (7 pares) e source
   antiga enabled quando `careers_url` muda (`db.py:upsert_company`) —
   observados, fora do escopo desta frente.
