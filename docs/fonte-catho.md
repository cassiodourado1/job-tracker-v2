# Fonte Catho

A fonte `catho` entra na descoberta com o nome "Catho". Ela não acessa o site
da Catho: lê só o que já chegou até você, por dois caminhos locais.

## Canais

1. **Emails verificados.** Emails com remetente em `catho.com.br` e
   `senderVerified = true` são lidos do banco, na mesma janela de 45 dias do
   alerta do LinkedIn. Os links de vaga do corpo são extraídos. Do email vem só
   o link: empresa fica "Empresa não informada", local e descrição ficam vazios,
   e o título é o slug do link, escrito com espaços.
2. **Arquivo JSON local.** Caminho absoluto em `CATHO_JOBS_FILE`. Quando a
   variável está vazia, o canal fica desligado.

Se a mesma vaga (mesmo id) aparecer nos dois canais, vence o arquivo, porque
traz título e empresa.

## Formato do arquivo

Uma lista JSON. Cada item:

```json
[
  {
    "title": "Desenvolvedor Exemplo",
    "company": "Empresa Exemplo",
    "url": "https://www.catho.com.br/vagas/desenvolvedor-exemplo/900000001",
    "location": "Remoto",
    "description": "texto opcional",
    "postedAt": "2026-12-01T00:00:00.000Z"
  }
]
```

- `title`, `company` e `url` são obrigatórios. `location`, `description` e
  `postedAt` são opcionais.
- `url` precisa ser `https` em `catho.com.br` ou `www.catho.com.br`, no formato
  `/vagas/<slug>/<id>`. Barra final e query de rastreio são aceitos; o link
  salvo é o canônico, sem query.
- Item inválido é descartado e contado no log. Não derruba os outros.
- Dedupe por id da vaga, dentro do arquivo e entre arquivo e email.
- Não há teto de quantidade de itens.
- Arquivo acima de 2 MiB **falha a fonte** com erro explícito. Não há corte
  silencioso.

## Limitações

- A fonte não busca nada no site. O arquivo é alimentado por você, a partir de
  uma lista feita à mão ou de uma pesquisa em anúncios públicos.
- Do email, o título é aproximado pelo slug e a empresa não é conhecida.
- Não há confirmação de vigência: uma vaga do arquivo ou de um email antigo
  pode já estar fechada. A janela de 45 dias limita só os emails.
- A fonte não cadastra nem publica nada. Ela só alimenta a lista de descoberta.
- Dados de exemplo ou de amostra não devem ser versionados. O arquivo real fica
  fora do repositório.
