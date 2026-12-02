import test from 'node:test';
import assert from 'node:assert/strict';
import { TRIAGE_MODELS, machineInfo, parseOllamaList, recommend } from '../engine/machine.mjs';

const m = (ramGb, nvidiaVramGb = null) => ({ ramGb, nvidiaVramGb, platform: 'linux', arch: 'x64', appleSilicon: false });
const shape = recs => recs.map(r => `${r.kind}:${r.tag}${r.recommended ? '*' : ''}`);

test('8 GB without a GPU gets the light pull option and skip', () => {
  assert.deepEqual(shape(recommend(m(8), [], true)), ['pull:qwen2.5:3b*', 'skip:null']);
  assert.deepEqual(recommend(m(8), [], true)[0].alt, { tag: 'llama3.2:3b', gb: 2.0 });
});

test('under 8 GB only offers skip', () => {
  assert.deepEqual(shape(recommend(m(4), [], true)), ['skip:null']);
});

test('32 GB gets the light and the better pull options', () => {
  assert.deepEqual(shape(recommend(m(32), [], true)), ['pull:qwen2.5:3b*', 'pull:qwen2.5:7b', 'skip:null']);
  assert.equal(recommend(m(32), [], true)[1].sizeGb, TRIAGE_MODELS.better.gb);
});

test('8 GB of VRAM unlocks the better option on a small RAM machine', () => {
  assert.deepEqual(shape(recommend(m(8, 8), [], true)), ['pull:qwen2.5:3b*', 'pull:qwen2.5:7b', 'skip:null']);
  assert.deepEqual(shape(recommend(m(8, 6), [], true)), ['pull:qwen2.5:3b*', 'skip:null']);
});

test('installed chat models come first, the smallest is recommended, embedding models are skipped', () => {
  const models = parseOllamaList('NAME  ID  SIZE  MODIFIED\nqwen2.5:7b  x  4.7 GB  1 day ago\nmxbai-embed-large:latest  y  669 MB  1 day ago\nllama3.2:3b  z  2.0 GB  1 day ago\nbge-m3:latest  w  1.2 GB  1 day ago\nnomic-embed-text:latest  v  274 MB  1 day ago\n');
  assert.equal(models.length, 5);
  assert.deepEqual(shape(recommend(m(16), models, true)), ['installed:llama3.2:3b*', 'installed:qwen2.5:7b', 'pull:qwen2.5:3b', 'skip:null']);
});

test('a pull option is not offered for a model that is already installed', () => {
  const models = [{ name: 'qwen2.5:3b', size: '1.9 GB', sizeGb: 1.9 }];
  assert.deepEqual(shape(recommend(m(32), models, true)), ['installed:qwen2.5:3b*', 'pull:qwen2.5:7b', 'skip:null']);
});

test('ollama missing gives only skip', () => {
  assert.deepEqual(recommend(m(64, 24), [], false), [{ kind: 'skip', tag: null }]);
});

test('parseOllamaList handles empty and malformed output', () => {
  assert.deepEqual(parseOllamaList(''), []);
  assert.deepEqual(parseOllamaList('NAME ID SIZE MODIFIED\n\ngarbage\n'), []);
  assert.deepEqual(parseOllamaList('NAME  ID  SIZE  MODIFIED\nm:1  i  1.5 GB  now\n'), [{ name: 'm:1', size: '1.5 GB', sizeGb: 1.5 }]);
});

test('machineInfo never throws and takes the largest GPU', () => {
  const sys = { totalmem: () => 15.6 * 1024 ** 3, platform: () => 'win32', arch: () => 'x64' };
  assert.deepEqual(machineInfo(() => '', sys), { ramGb: 16, platform: 'win32', arch: 'x64', appleSilicon: false, nvidiaVramGb: null });
  assert.equal(machineInfo(() => '6144\n24576\n', sys).nvidiaVramGb, 24);
  assert.equal(machineInfo(() => 'garbage', sys).nvidiaVramGb, null);
});
