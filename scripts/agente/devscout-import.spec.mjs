import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  shapeProblem,
  importEntries,
  importFile,
  importPendingFiles,
  listPendingFiles,
} from '../devscout-import.mjs';

const NOW = Date.parse('2026-12-08T10:00:00-03:00');

const entry = (extra = {}) => ({
  company: 'Empresa Exemplo',
  title: 'Desenvolvedor Full Stack',
  location: 'Brasil',
  workModel: 'remoto',
  appliedAt: '2026-12-07T23:05:46-03:00',
  ...extra,
});

async function tempDir() {
  return mkdtemp(join(tmpdir(), 'devscout-import-'));
}

test('shapeProblem aceita a entrada válida e recusa o que falta', () => {
  assert.equal(shapeProblem(entry(), NOW), null);
  assert.equal(shapeProblem(entry({ company: '  ' }), NOW), 'vaga sem empresa');
  assert.equal(shapeProblem(entry({ title: '' }), NOW), 'vaga sem cargo');
  assert.equal(shapeProblem(entry({ workModel: 'hibrido' }), NOW), null);
  assert.match(
    shapeProblem(entry({ workModel: 'meio-período' }), NOW),
    /modalidade inválida/,
  );
  assert.equal(
    shapeProblem(entry({ appliedAt: 'não é uma data' }), NOW),
    'data de envio inválida',
  );
  assert.equal(
    shapeProblem(entry({ appliedAt: '2026-12-09T10:00:00-03:00' }), NOW),
    'data de envio no futuro',
  );
});

test('importEntries manda o corpo certo e conta 409 como já aplicado', async () => {
  const calls = [];
  const api = async (path, options) => {
    calls.push({ path, body: options.body });
    if (options.body.title === 'Vaga Já Aplicada') {
      throw new Error('Este perfil já tem uma candidatura ativa para esta vaga');
    }
    return { id: 'candidatura-1' };
  };
  const logs = [];

  const summary = await importEntries({
    api,
    profileId: 'perfil-1',
    date: '2026-12-07',
    entries: [
      entry(),
      entry({ title: 'Vaga Já Aplicada' }),
      entry({ company: '' }),
    ],
    log: async (line) => logs.push(line),
  });

  assert.equal(summary.imported, 1);
  assert.equal(summary.skipped.length, 2);
  assert.equal(summary.skipped[0].reason, 'já aplicado');
  assert.equal(summary.skipped[1].reason, 'vaga sem empresa');
  assert.deepEqual(calls[0], {
    path: '/applications/devscout',
    body: {
      profileId: 'perfil-1',
      company: 'Empresa Exemplo',
      title: 'Desenvolvedor Full Stack',
      location: 'Brasil',
      workModel: 'remoto',
      appliedAt: '2026-12-07T23:05:46-03:00',
    },
  });
  // A entrada sem empresa não chegou à API.
  assert.equal(calls.length, 2);
});

test('importFile move o arquivo para processados e registra o log', async () => {
  const dir = await tempDir();
  const processedDir = join(dir, 'processados');
  const logFile = join(dir, 'importacao-devscout.log');
  const file = join(dir, 'devscout-aplicadas-2026-12-07.json');
  await writeFile(
    file,
    JSON.stringify({ date: '2026-12-07', entries: [entry()] }),
  );
  const calls = [];
  const api = async (path, options) => {
    calls.push(options.body);
    return { id: 'candidatura-1' };
  };

  const summary = await importFile({ api, profileId: 'perfil-1', file, processedDir, logFile });

  assert.equal(summary.imported, 1);
  assert.deepEqual((await readdir(dir)).sort(), ['importacao-devscout.log', 'processados']);
  assert.deepEqual(await readdir(processedDir), ['devscout-aplicadas-2026-12-07.json']);
  assert.match(await readFile(logFile, 'utf8'), /importada \(DevScout\)/);
});

test('importFile deixa no lugar o arquivo que não é JSON', async () => {
  const dir = await tempDir();
  const file = join(dir, 'devscout-aplicadas-2026-12-07.json');
  await writeFile(file, 'não é json');

  const summary = await importFile({
    api: async () => assert.fail('não deveria chamar a API'),
    profileId: 'perfil-1',
    file,
    processedDir: join(dir, 'processados'),
    logFile: join(dir, 'importacao-devscout.log'),
  });

  assert.equal(summary.reason, 'json inválido');
  assert.equal(await readFile(file, 'utf8'), 'não é json');
});

test('importFile com arquivo ausente devolve o motivo sem lançar', async () => {
  const dir = await tempDir();

  const summary = await importFile({
    api: async () => assert.fail('não deveria chamar a API'),
    profileId: 'perfil-1',
    file: join(dir, 'devscout-aplicadas-2026-12-07.json'),
    processedDir: join(dir, 'processados'),
    logFile: join(dir, 'importacao-devscout.log'),
  });

  assert.equal(summary.reason, 'arquivo não encontrado');
});

test('listPendingFiles só pega os arquivos do DevScout, em ordem', async () => {
  const dir = await tempDir();
  await writeFile(join(dir, 'devscout-aplicadas-2026-12-08.json'), '{}');
  await writeFile(join(dir, 'devscout-aplicadas-2026-12-07.json'), '{}');
  await writeFile(join(dir, 'sol-analises-2026-12-07.json'), '{}');
  await writeFile(join(dir, 'devscout-aplicadas-rascunho.json'), '{}');

  const files = await listPendingFiles(dir);

  assert.deepEqual(files, [
    join(dir, 'devscout-aplicadas-2026-12-07.json'),
    join(dir, 'devscout-aplicadas-2026-12-08.json'),
  ]);
});

test('importPendingFiles soma os arquivos e segue após um arquivo ruim', async () => {
  const dir = await tempDir();
  await writeFile(
    join(dir, 'devscout-aplicadas-2026-12-07.json'),
    JSON.stringify({ date: '2026-12-07', entries: [entry()] }),
  );
  await writeFile(join(dir, 'devscout-aplicadas-2026-12-08.json'), 'ruim');
  const calls = [];

  const total = await importPendingFiles({
    api: async (_path, options) => {
      calls.push(options.body);
      return { id: 'candidatura-1' };
    },
    profileId: 'perfil-1',
    dataDir: dir,
    processedDir: join(dir, 'processados'),
    logFile: join(dir, 'importacao-devscout.log'),
  });

  assert.equal(total.files, 2);
  assert.equal(total.imported, 1);
  assert.equal(calls.length, 1);
});
