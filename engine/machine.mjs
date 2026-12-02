// What the machine can run locally, used by setup to recommend an Ollama triage model.
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import { exe } from './platform.mjs';

// Download sizes in GB are approximate and come from the Ollama library page of each tag.
export const TRIAGE_MODELS = {
  light: { tag: 'qwen2.5:3b', gb: 1.9, alt: { tag: 'llama3.2:3b', gb: 2.0 } },
  better: { tag: 'qwen2.5:7b', gb: 4.7 },
};

const NOT_CHAT = /embed|rerank|^bge|^all-minilm|^paraphrase|^e5-/i;
const UNIT = { KB: 1 / 1024 ** 2, MB: 1 / 1024, GB: 1, TB: 1024 };

export function runCmd(cmd, args, env = process.env) {
  try { return execFileSync(exe(cmd), args, { encoding: 'utf8', timeout: 3000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], env }); } catch { return ''; }
}

export function parseOllamaList(text) {
  return String(text ?? '').split('\n').slice(1).map(line => {
    const cols = line.trim().split(/\s{2,}/), m = cols[2]?.match(/^([\d.]+)\s*(KB|MB|GB|TB)$/i);
    return cols[0] && m ? { name: cols[0], size: cols[2], sizeGb: Number((Number(m[1]) * UNIT[m[2].toUpperCase()]).toFixed(2)) } : null;
  }).filter(Boolean);
}

export function machineInfo(exec = runCmd, sys = os) {
  const platform = sys.platform(), arch = sys.arch(), vram = Number(exec('nvidia-smi', ['--query-gpu=memory.total', '--format=csv,noheader,nounits']).split('\n').map(s => Number(s.trim())).filter(Number.isFinite).sort((a, b) => b - a)[0]);
  return {
    ramGb: Math.round(sys.totalmem() / 1024 ** 3), platform, arch, appleSilicon: platform === 'darwin' && arch === 'arm64',
    nvidiaVramGb: vram > 0 ? Math.round(vram / 1024) : null,
  };
}

export function recommend(machine, models, available) {
  const skip = { kind: 'skip', tag: null };
  if (!available) return [skip];
  const out = [], have = new Set(models.map(m => m.name));
  const chat = models.filter(m => !NOT_CHAT.test(m.name)).sort((a, b) => a.sizeGb - b.sizeGb);
  chat.forEach((m, i) => out.push({ kind: 'installed', tag: m.name, sizeGb: m.sizeGb, recommended: i === 0 }));
  const { light, better } = TRIAGE_MODELS;
  if (machine.ramGb >= 8 && !have.has(light.tag)) out.push({ kind: 'pull', tag: light.tag, sizeGb: light.gb, alt: light.alt, recommended: !chat.length });
  if ((machine.ramGb >= 16 || machine.nvidiaVramGb >= 8) && !have.has(better.tag)) out.push({ kind: 'pull', tag: better.tag, sizeGb: better.gb, recommended: false });
  return [...out, skip];
}
