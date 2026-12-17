# Backlog de fontes — atualizado 17/12/2026 (2ª leva)

Semeados e coletando na 2ª leva nacional (35 boards verificados HTTP 200):
Rede Vistorias, Workana Premium, Grupo A, BrandLovers, Klubi, MySide,
Pipo Saude, Grupo Arcus, Paradigma BS, PariPassu, SIPAL, Bluetab,
BonifiQ, Vermont MakeITSimple, ORAEX, Talents Club, Divina Vaga, IPM,
Quille, Officer Soft, Rueda e Rueda, BE1, ACATE, Pitang, SNEF Brasil,
Nexer, Seekerh, Techsolution, AM Gestao de Talentos, Chili Digital,
DigitalBuzz, Plataformatec, Geekie, iClinic, Galoa.

Descartados nesta leva:
- Dadoteca (Factorial): board 404.
- Nao-nacionais do backlog original (foco nacional): transperfect,
  easyapplyrekluti, dacodes-mx, alten-mexico-1, solen-software-group,
  finstrat-management, marex, vdh, covalto, connectassistance, sqdm.
- Factorial "carreiras": board da propria Factorial, sem vagas BR dev.

Proxima leva: diretorios Assespro/ABRADi/Softdex (extracao em lote ainda
nao rodada) + boards Sólides/QuickIn/Abler de consultorias regionais.

## Expansão nacional +50 — 17/12/2026 madrugada (só BR)
- +55 fontes nacionais novas monitoradas (meta +50): Sólides 16, QuickIn 9, Factorial 10, Enlizt 13, Abler 4, Breezy 2, Workable 1 (Levee).
- Empresas monitoradas 214 → 269; staging ativo 3.785 → 4.462 (+677 vagas BR novas).
- Idempotência: recoleta forçada 60 fontes, novas=0, staging inalterado.
- Candidatos nacionais restantes p/ próxima leva: Workable Canal da Peça/Blackbird/MBOCHIP/pag!/Loggi/Casa Mineira; Sólides topcon/ahlex/daltez/cicllos/vono/greenplat/aggrandize/smarts; QuickIn humtech/selbetti/topmind/nava/datatem/weon; Abler RH regionais. Diretórios: Assespro-BA/RJ, ABRADi-SP, Softdex (nomes p/ cruzar com ATS).

## Leva 3 — 17/12/2026 tarde (candidatos do backlog)
- Sondados 20 boards com o próprio `PoliteClient` (robots, 2 s por domínio). Entraram 12 com vagas: Sólides topcon, ahlex, daltez, cicllos, vono, greenplat, aggrandize; QuickIn humtech, selbetti, topmind, datatem, weon.
- Coleta real num Postgres local (código das PRs #67 a #69): 212 vagas, 67 de tecnologia (9 front/full-stack); recoleta forçada com `novas=0` em todas as fontes.
- Fora: Workable canaldapeca, blackbird, mbochip, pag, loggi, casamineira e Sólides smarts (0 vagas; slug provavelmente errado, confirmar o board pelo site da empresa); QuickIn nava (HTTP 403, não insistir).
- Observação: na produção, QuickIn também respondeu 403 para qintess, base2, nouslatam e noorden. Pode ser board desativado e não bloqueio; com a PR #68 essas fontes ficam suspensas em vez de voltar todo dia.
