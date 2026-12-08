import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fold, sameJobKey, seenBefore } from './chave-vaga.mjs';

test('fold tira acento, caixa e espaço sobrando', () => {
  assert.equal(fold('  São   Paulo '), 'sao paulo');
  assert.equal(fold('Desenvolvedor(a) Full-Stack'), 'desenvolvedor(a) full-stack');
  assert.equal(fold(null), '');
});

test('mesma vaga em portais diferentes tem a mesma chave', () => {
  const gupy = {
    company: 'Empresa Exemplo',
    title: 'Desenvolvedor Full Stack Sênior',
    url: 'https://exemplo.example/vaga/1',
  };
  const linkedin = {
    company: 'EMPRESA  EXEMPLO',
    title: 'desenvolvedor full stack senior',
    url: 'https://exemplo.example/outro/9',
  };

  assert.equal(sameJobKey(gupy), sameJobKey(linkedin));
});

test('título diferente é outra vaga, mesmo na mesma empresa', () => {
  const uma = { company: 'Empresa Exemplo', title: 'Desenvolvedor Full Stack' };
  const outra = { company: 'Empresa Exemplo', title: 'Desenvolvedor Front-end' };

  assert.notEqual(sameJobKey(uma), sameJobKey(outra));
});

test('seenBefore aceita a chave nova e a URL antiga', () => {
  const job = {
    company: 'Empresa Exemplo',
    title: 'Desenvolvedor Full Stack',
    url: 'https://exemplo.example/vaga/1',
  };

  assert.equal(seenBefore({}, job), false);
  assert.equal(seenBefore({ found: { [sameJobKey(job)]: { date: '2026-12-07' } } }, job), true);
  // Estado de antes desta mudança: só a URL.
  assert.equal(
    seenBefore({ analyzed: { 'https://exemplo.example/vaga/1': { date: '2026-12-06' } } }, job),
    true,
  );
});
