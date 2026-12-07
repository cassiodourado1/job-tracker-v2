import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { importFile, shapeProblem } from '../sol-import.mjs';

// Dados SINTÉTICOS: empresas e links inventados, no formato do arquivo do Sol.
function vaga(n, extra = {}) {
  return {
    company: `empresa-exemplo-${n}`,
    title: `Desenvolvedor Front-end ${n}`,
    url: `https://exemplo.example/vaga/${n}`,
    source: 'sol',
    description: null,
    stack: ['React'],
    requirements: [],
    benefits: [],
    seniority: 'senior',
    workModel: 'remoto',
    contractType: null,
    location: 'Brasil',
    salaryMin: null,
    salaryMax: null,
    salaryCurrency: null,
    weeklyHours: null,
    postedAt: null,
    ...extra,
  };
}

function analise(verdict = 'boa') {
  return {
    verdict,
    summary: 'Cobre o obrigatório.',
    strengths: [{ requirement: 'React', evidence: 'Dashboards em React', verified: true }],
    gaps: [{ requirement: 'Testes', severity: 'importante', howToAddress: 'Estudar.' }],
  };
}

/** API falsa: grava as chamadas e recusa o que o teste mandar recusar. */
function fakeApi({ recusar = () => false, jaSalvas = [] } = {}) {
  const calls = [];
  let proximo = 0;
  const api = async (path, { method = 'GET', body } = {}) => {
    calls.push({ path, method, body });
    if (path.startsWith('/jobs/saved?')) {
      return jaSalvas.map((url) => ({ job: { url } }));
    }
    if (path.startsWith('/jobs/saved/') && method === 'DELETE') {
      return null;
    }
    if (path === '/jobs/saved') {
      proximo += 1;
      return { jobId: `job-${proximo}` };
    }
    if (path === '/job-fit/sol') {
      if (recusar(body)) {
        throw new Error('A análise cita trechos que não existem no currículo. Nada foi gravado.');
      }
      return { ok: true };
    }
    throw new Error(`rota inesperada ${path}`);
  };
  return { api, calls };
}

async function ambiente() {
  const dir = await mkdtemp(join(tmpdir(), 'sol-import-'));
  return {
    dir,
    file: join(dir, 'sol-analises-2026-12-07.json'),
    processados: join(dir, 'processados'),
    log: join(dir, 'importacao-sol.log'),
    async limpar() {
      await rm(dir, { recursive: true, force: true });
    },
  };
}

test('importa cada vaga com origem sol e grava a análise', async () => {
  const amb = await ambiente();
  try {
    await writeFile(
      amb.file,
      JSON.stringify({ date: '2026-12-07', entries: [{ job: vaga(1), fit: analise() }] }),
    );
    const { api, calls } = fakeApi();

    const summary = await importFile({ api, profileId: 'perfil', file: amb.file, processedDir: amb.processados, logFile: amb.log });

    assert.equal(summary.imported, 1);
    const salvar = calls.find((c) => c.path === '/jobs/saved' && c.method === 'POST');
    const analisar = calls.find((c) => c.path === '/job-fit/sol');
    assert.equal(salvar.body.origin, 'sol');
    assert.equal(salvar.body.profileId, 'perfil');
    assert.equal(analisar.body.jobId, 'job-1');
    assert.equal(analisar.body.fit.verdict, 'boa');
  } finally {
    await amb.limpar();
  }
});

test('não manda o campo "others" da vaga para o servidor', async () => {
  const amb = await ambiente();
  try {
    await writeFile(
      amb.file,
      JSON.stringify({ date: '2026-12-07', entries: [{ job: { ...vaga(1), others: ['x'] }, fit: analise() }] }),
    );
    const { api, calls } = fakeApi();

    await importFile({ api, profileId: 'perfil', file: amb.file, processedDir: amb.processados, logFile: amb.log });

    const salvar = calls.find((c) => c.path === '/jobs/saved' && c.method === 'POST');
    assert.equal('others' in salvar.body.result, false);
  } finally {
    await amb.limpar();
  }
});

test('entrada com veredito inválido é pulada, e as outras seguem', async () => {
  const amb = await ambiente();
  try {
    await writeFile(
      amb.file,
      JSON.stringify({
        date: '2026-12-07',
        entries: [
          { job: vaga(1), fit: analise('otimo') },
          { job: vaga(2), fit: analise('forte') },
        ],
      }),
    );
    const { api, calls } = fakeApi();

    const summary = await importFile({ api, profileId: 'perfil', file: amb.file, processedDir: amb.processados, logFile: amb.log });

    assert.equal(summary.imported, 1);
    assert.equal(summary.skipped.length, 1);
    assert.match(summary.skipped[0].reason, /veredito inválido/);
    // A entrada inválida nem chegou ao servidor.
    assert.equal(calls.filter((c) => c.path === '/jobs/saved' && c.method === 'POST').length, 1);
  } finally {
    await amb.limpar();
  }
});

test('trecho que o servidor recusa pula só aquela vaga, sem gravar análise', async () => {
  const amb = await ambiente();
  try {
    await writeFile(
      amb.file,
      JSON.stringify({
        date: '2026-12-07',
        entries: [
          { job: vaga(1), fit: analise() },
          { job: vaga(2), fit: analise() },
        ],
      }),
    );
    // Recusa a análise da primeira vaga, aceita a segunda.
    const { api } = fakeApi({ recusar: (body) => body.jobId === 'job-1' });

    const summary = await importFile({ api, profileId: 'perfil', file: amb.file, processedDir: amb.processados, logFile: amb.log });

    assert.equal(summary.imported, 1);
    assert.equal(summary.skipped.length, 1);
    assert.match(summary.skipped[0].reason, /não existem no currículo/);
  } finally {
    await amb.limpar();
  }
});

test('arquivo que não é JSON fica no lugar e não chama a API', async () => {
  const amb = await ambiente();
  try {
    await writeFile(amb.file, '{ isto não é json');
    const { api, calls } = fakeApi();

    const summary = await importFile({ api, profileId: 'perfil', file: amb.file, processedDir: amb.processados, logFile: amb.log });

    assert.equal(summary.reason, 'json inválido');
    assert.equal(calls.length, 0);
    assert.ok((await readdir(amb.dir)).includes('sol-analises-2026-12-07.json'));
  } finally {
    await amb.limpar();
  }
});

test('arquivo sem lista de entradas fica no lugar', async () => {
  const amb = await ambiente();
  try {
    await writeFile(amb.file, JSON.stringify({ date: '2026-12-07' }));
    const { api, calls } = fakeApi();

    const summary = await importFile({ api, profileId: 'perfil', file: amb.file, processedDir: amb.processados, logFile: amb.log });

    assert.equal(summary.reason, 'sem entries');
    assert.equal(calls.length, 0);
  } finally {
    await amb.limpar();
  }
});

test('arquivo importado vai para processados/ e fica registrado no log', async () => {
  const amb = await ambiente();
  try {
    await writeFile(
      amb.file,
      JSON.stringify({ date: '2026-12-07', entries: [{ job: vaga(1), fit: analise() }] }),
    );
    const { api } = fakeApi();

    await importFile({ api, profileId: 'perfil', file: amb.file, processedDir: amb.processados, logFile: amb.log });

    assert.ok((await readdir(amb.processados)).includes('sol-analises-2026-12-07.json'));
    const log = await readFile(amb.log, 'utf8');
    assert.match(log, /importada \(Sol\)/);
    assert.match(log, /concluído: 1 importadas, 0 puladas/);
  } finally {
    await amb.limpar();
  }
});

test('shapeProblem recusa link que não é http(s) e análise sem gravidade válida', () => {
  assert.equal(shapeProblem({ job: vaga(1), fit: analise() }), null);
  assert.match(shapeProblem({ job: vaga(1, { url: 'javascript:alert(1)' }), fit: analise() }), /link http/);
  const ruim = analise();
  ruim.gaps[0].severity = 'grave';
  assert.match(shapeProblem({ job: vaga(1), fit: ruim }), /gravidade inválida/);
});

test('recusa de análise desfaz a vaga salva que a importação criou', async () => {
  const amb = await ambiente();
  try {
    await writeFile(
      amb.file,
      JSON.stringify({ date: '2026-12-07', entries: [{ job: vaga(1), fit: analise() }] }),
    );
    const { api, calls } = fakeApi({ recusar: () => true });

    const summary = await importFile({ api, profileId: 'perfil', file: amb.file, processedDir: amb.processados, logFile: amb.log });

    assert.equal(summary.imported, 0);
    const desfeita = calls.find((c) => c.method === 'DELETE');
    assert.ok(desfeita, 'a vaga salva deveria ser desfeita');
    assert.match(desfeita.path, /^\/jobs\/saved\/job-1\?profileId=perfil$/);
  } finally {
    await amb.limpar();
  }
});

test('recusa de análise não desfaz vaga que você já tinha salvo', async () => {
  const amb = await ambiente();
  try {
    await writeFile(
      amb.file,
      JSON.stringify({ date: '2026-12-07', entries: [{ job: vaga(1), fit: analise() }] }),
    );
    const { api, calls } = fakeApi({
      recusar: () => true,
      jaSalvas: [vaga(1).url],
    });

    await importFile({ api, profileId: 'perfil', file: amb.file, processedDir: amb.processados, logFile: amb.log });

    assert.equal(calls.filter((c) => c.method === 'DELETE').length, 0);
  } finally {
    await amb.limpar();
  }
});

test('apiCall manda Content-Type em DELETE, porque a API recusa escrita sem ele', async () => {
  const { apiCall } = await import('../sol-import.mjs');
  const original = globalThis.fetch;
  let enviado = null;
  globalThis.fetch = async (url, init) => {
    enviado = { url, init };
    return { ok: true, status: 204, text: async () => '' };
  };
  try {
    await apiCall('/jobs/saved/x?profileId=p', { method: 'DELETE' });
    assert.equal(enviado.init.headers['Content-Type'], 'application/json');
  } finally {
    globalThis.fetch = original;
  }
});

test('arquivo que não existe é reportado como não encontrado, não como JSON inválido', async () => {
  const amb = await ambiente();
  try {
    const { api } = fakeApi();
    const summary = await importFile({ api, profileId: 'perfil', file: amb.file, processedDir: amb.processados, logFile: amb.log });
    assert.equal(summary.reason, 'arquivo não encontrado');
  } finally {
    await amb.limpar();
  }
});

test('sem arquivo do dia, o importador avisa e sai com erro, sem falar com a API', async () => {
  const amb = await ambiente();
  try {
    // HOME vazio: o importador procura ~/agente-vagas/ e não acha nada.
    const script = fileURLToPath(new URL('../sol-import.mjs', import.meta.url));
    const resultado = spawnSync(process.execPath, [script, '2000-01-01'], {
      env: { ...process.env, HOME: amb.dir },
      encoding: 'utf8',
    });

    assert.equal(resultado.status, 1);
    assert.match(resultado.stderr, /Nenhum arquivo de análise do Sol encontrado em ~\/agente-vagas\/ — nada importado/);
    assert.match(resultado.stderr, /agente externo Sol na busca diária, em ~\/agente-vagas\/sol-analises-AAAA-MM-DD\.json/);
    assert.match(resultado.stderr, /Quem não usa o Sol não precisa desse arquivo: o app funciona sem ele/);
    assert.doesNotMatch(resultado.stdout, /Importadas/);
  } finally {
    await amb.limpar();
  }
});
