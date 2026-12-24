import { cpSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { loadConfig } from '../engine/config.mjs';
import { serve } from '../engine/server.mjs';
import en from '../engine/i18n/en.json' with { type: 'json' };
import ptBR from '../engine/i18n/pt-BR.json' with { type: 'json' };
import { seed } from './fixtures/demo-project/seed.mjs';

const ROOT = resolve(import.meta.dirname, '..').replaceAll('\\', '/');
const html = readFileSync(`${ROOT}/engine/dashboard/index.html`, 'utf8');
const script = html.match(/<script>([\s\S]*)<\/script>/)[1];
const markup = html.replace(/<script>[\s\S]*<\/script>/, '').replace(/<style>[\s\S]*<\/style>/, '');
const used = [...new Set([...html.matchAll(/['"`](ui\.[\w.]+)['"`]/g)].map(m => m[1]))];

test('dashboard has no hardcoded user text', () => {
  assert.doesNotMatch(html, /clareia|jvito|Fábrica/i);
  assert.doesNotMatch(html, /[À-ÖØ-öø-ÿ]/, 'accented letters belong in i18n');
  const visible = markup.replace(/<svg[\s\S]*?<\/svg>|<!--[\s\S]*?-->|<kbd[^>]*>[\s\S]*?<\/kbd>|<h1>Forja<\/h1>|<title>[\s\S]*?<\/title>/g, '').replace(/<[^>]*>/g, '').replace(/\s+/g, '');
  assert.equal(visible, '', 'static markup text must come from data-i18n');
  const prose = [...script.matchAll(/'([^'\\\n]{4,})'/g)].map(m => m[1]).filter(s => /^[A-Z][a-z]+( [a-z]+)+/.test(s) || /\b[a-z]{4,} [a-z]{4,} [a-z]{3,}/i.test(s) && !/[.#\[\]=>:;{}()$%]/.test(s));
  assert.deepEqual(prose, [], 'user-facing prose in script must go through t()');
});

test('every ui key used exists in en.json and pt-BR.json', () => {
  assert.ok(used.length > 200, `found ${used.length} ui keys`);
  for (const k of used) {
    assert.ok(k in en, `${k} missing from en.json`);
    assert.ok(k in ptBR, `${k} missing from pt-BR.json`);
  }
});

test('no ui key in en.json goes unused', () => {
  assert.deepEqual(Object.keys(en).filter(k => k.startsWith('ui.') && !used.includes(k)), []);
});

test('dashboard is one self-contained file', () => {
  assert.doesNotThrow(() => new vm.Script(script), 'script must parse');
  assert.doesNotMatch(html, /<link[^>]+rel=["']?stylesheet|@import|url\(\s*["']?https?:|\s(src|href)=["']https?:/i);
  assert.doesNotMatch(html, /<script[^>]+src=/i);
});

test('server serves the dashboard and every ui string for the demo project', async () => {
  const project = mkdtempSync(`${tmpdir()}/forja-dash-`).replaceAll('\\', '/');
  mkdirSync(`${project}/.forja`, { recursive: true });
  cpSync(`${ROOT}/test/fixtures/demo-project/.forja/config.json`, `${project}/.forja/config.json`);
  for (const language of ['en', 'pt-BR']) {
    const cfg = loadConfig(project, { pluginRoot: ROOT });
    cfg.language = language;
    seed(cfg.paths.state);
    const s = await serve(cfg, { port: 0, gh: async () => '[]' });
    try {
      const page = await fetch(`http://127.0.0.1:${s.port}/`);
      assert.equal(page.status, 200);
      assert.match(page.headers.get('content-type'), /text\/html/);
      const text = await page.text();
      assert.match(text, /<title>Forja<\/title>/);
      assert.equal(text.match(/<meta name="forja-boot-failed" content="([^"]*)">/)?.[1], (language === 'en' ? en : ptBR)['server.bootFailed']);
      const c = await (await fetch(`http://127.0.0.1:${s.port}/api/config`)).json();
      for (const k of used) assert.ok(c.strings[k], `${language}: ${k} not served`);
      const jobs = await (await fetch(`http://127.0.0.1:${s.port}/api/jobs`)).json();
      assert.deepEqual([...new Set(jobs.map(j => j.stage))].sort(), ['approve', 'build', 'deployed', 'failed', 'merged', 'needs-you', 'pr', 'review', 'spec']);
    } finally { await s.close(); }
  }
});

test('dashboard animates only new cards, guards SSE frames and a failed boot, and says tokens', () => {
  assert.match(html, /\.grid>\.card\.rise\{animation/);
  assert.doesNotMatch(html, /\.grid>\.card\{animation/);
  assert.equal(html.match(/JSON\.parse\(e\.data\)/g).length, 1, 'every SSE payload goes through the guarded parser');
  assert.match(html, /meta\[name="forja-boot-failed"\]/);
  assert.equal(en['ui.tokens'], 'tokens');
  assert.equal(ptBR['ui.tokens'], 'tokens');
  assert.match(html, /t\('ui\.dur\.ms'/);
  assert.doesNotMatch(html, /' ms'/);
  assert.match(script, /const WORKING=\[[^\]]*'setup'/);
});

test('dashboard strips ?t= from the URL and sends x-forja-token on fetch calls', () => {
  const snippet = script.match(/const TOK=[\s\S]*?const api=[^\n]+/)?.[0];
  assert.ok(snippet, 'TOK/api helpers exist');
  assert.equal((script.match(/\bfetch\s*\(/g) ?? []).length, 1, 'every fetch call must go through api()');
  assert.match(script, /new EventSource\('\/api\/events'\)/);
  let replaced = null;
  const calls = [];
  const runWith = search => vm.runInNewContext(
    `${snippet}; ({ TOK, a: api('/api/jobs'), b: api('/api/commands', { method: 'POST', headers: { 'content-type': 'application/json' } }) })`,
    {
      URLSearchParams,
      location: { pathname: '/', search, hash: '#top' },
      history: { replaceState: (_s, _t, u) => { replaced = u; } },
      fetch: (url, opts) => calls.push({ url, opts }),
    }
  );
  const out = runWith('?foo=1&t=secret123');
  assert.equal(out.TOK, 'secret123');
  assert.equal(replaced, '/?foo=1#top');
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [
    { url: '/api/jobs', opts: { headers: { 'x-forja-token': 'secret123' } } },
    { url: '/api/commands', opts: { method: 'POST', headers: { 'content-type': 'application/json', 'x-forja-token': 'secret123' } } },
  ]);
  replaced = null;
  calls.length = 0;
  runWith('?t=only');
  assert.equal(replaced, '/#top');
  replaced = null;
  calls.length = 0;
  const noTok = runWith('');
  assert.equal(noTok.TOK, null);
  assert.equal(replaced, null);
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [
    { url: '/api/jobs', opts: {} },
    { url: '/api/commands', opts: { method: 'POST', headers: { 'content-type': 'application/json' } } },
  ]);
});

test('a PR card says it waits for the owner unless the tier merges on its own', () => {
  const fn = script.match(/function statusOf\(j\)\{[\s\S]*?\n\}\n/)[0];
  const status = (tier, job) => vm.runInNewContext(`${fn}; statusOf(job)`, {
    job: { stage: 'pr', tier, ...job }, t: k => k, needFor: () => null, running: () => [], ms: () => 0, waitOf: () => '',
    CFG: { tiers: [{ id: 'A', approval: 'auto' }, { id: 'B', approval: 'owner' }] },
  }).text;
  assert.equal(status('B', {}), 'ui.state.prOwner');
  assert.equal(status('A', {}), 'ui.state.prOpen');
  assert.equal(status('B', { approved: true }), 'ui.state.approvedWait');
  assert.equal(status('B', { ci: 'fail' }), 'ui.state.ciFail');
});

test('Stop and remove: a button on every open card and in the drawer controls, with an inline confirm and no window dialog', () => {
  assert.doesNotMatch(script, /\b(window\.)?(confirm|alert|prompt)\s*\(/);
  assert.match(script, /drop:\{tone:'bad',name:'ui\.act\.drop'/);
  const fn = script.match(/function dropControl\(j,inDrawer\)\{[\s\S]*?\n\}\n/)[0];
  assert.match(fn, /t\('ui\.act\.drop'\)/);
  assert.match(fn, /t\('ui\.drop\.confirm'\)/);
  assert.match(fn, /actBtn\('drop',id,\{primary:true,label:t\('ui\.drop\.yes'\)/);
  assert.match(fn, /t\('ui\.cancel'\)/);
  assert.match(fn, /if\(!num\(j\.issue\)\|\|finished\(j\)\)return null/);
  assert.match(script, /ended\(j\)\?null:h\('section',\{class:'actions'\}/);
  assert.match(script, /dropOpen\.has\(id\)\?null:dropControl\(j,true\)/);
  assert.match(script, /drop\?h\('div',\{class:'cact'\},drop\):null/);
  assert.match(script, /ended\(j\)\)return -1/);
  assert.match(script, /\(ended\(j\)&&allDone\)/);
  assert.match(script, /t\('ui\.state\.removed'\)/);
  assert.equal(en['ui.drop.confirm'], 'Stop this job, close its PR and remove it from Forja? The issue stays open.');
  assert.equal(en['ui.act.drop'], 'Stop and remove');
  assert.equal(en['ui.state.removed'], 'Removed');
});

test('a job closed outside Forja shows a Closed chip under Done, ends the stepper and has no controls', () => {
  const row = script.match(/function doneRow\(j\)\{[\s\S]*?\n\}\n/)[0], state = script.match(/function statusOf\(j\)\{[\s\S]*?\n\}\n/)[0];
  const h = (tag, props, ...kids) => ({ tag, props: props ?? {}, kids: kids.flat(9) });
  const ctx = { h, t: k => k, ref: () => '#5', openDrawer() {}, jobSpan: () => 0, tokTotal: () => 0, fmtDone: String, compact: String, ended: j => ['dropped', 'closed'].includes(j.stage), dropped: j => j.stage === 'dropped' };
  const chip = j => vm.runInNewContext(`${row}; doneRow(j)`, { ...ctx, j }).kids[2];
  assert.deepEqual([chip({ id: '5', stage: 'closed' }).props.class, chip({ id: '5', stage: 'closed' }).kids[0]], ['s gone', 'ui.state.closed']);
  assert.equal(chip({ id: '5', stage: 'dropped' }).kids[0], 'ui.state.removed');
  assert.equal(vm.runInNewContext(`${state}; statusOf(j)`, { j: { stage: 'closed' }, t: k => k, needFor: () => null, running: () => [] }).text, 'ui.state.closedFull');
  assert.match(script, /const finished=j=>\['merged','deployed','dropped','closed'\]/);
  assert.match(script, /\(ended\(j\)&&allDone\)/);
  assert.match(script, /ended\(j\)\?null:h\('section',\{class:'actions'\}/);
  assert.equal(en['ui.state.closed'], 'Closed');
  assert.equal(ptBR['ui.state.closed'], 'Fechado');
});

test('the drop confirm shows only for open jobs of an issue, opens in place and sends nothing before Confirm', () => {
  const fn = script.match(/function dropControl\(j,inDrawer\)\{[\s\S]*?\n\}\n/)[0];
  const tree = (el) => (el === null || typeof el !== 'object' ? el : { tag: el.tag, props: el.props, kids: el.kids.flat(9).map(tree) });
  const h = (tag, props, ...kids) => ({ tag, props: props ?? {}, kids });
  const ctx = { dropOpen: new Set(), sigBoard: '', sigDrawer: '', num: Number, finished: j => ['merged', 'deployed', 'dropped', 'closed'].includes(j.stage), t: k => k, h, render() {}, actBtn: (a, id, o) => ({ tag: 'actBtn', props: { a, id, ...o }, kids: [] }), document: { querySelector: () => null }, CSS: { escape: x => x } };
  const call = j => vm.runInNewContext(`${fn}; dropControl(j, false)`, { ...ctx, j });
  assert.equal(call({ id: '5', issue: 5, stage: 'merged' }), null);
  assert.equal(call({ id: '5', issue: 5, stage: 'dropped' }), null);
  assert.equal(call({ id: 'x', issue: null, stage: 'build' }), null);
  const closed = call({ id: '5', issue: 5, stage: 'needs-you' });
  assert.deepEqual([closed.tag, closed.props['data-tone'], closed.props['aria-expanded'], closed.kids], ['button', 'bad', 'false', ['ui.act.drop']]);
  closed.props.onclick();
  assert.ok(ctx.dropOpen.has('5'));
  const open = call({ id: '5', issue: 5, stage: 'build' });
  assert.deepEqual(tree(open).kids.map(k => k.tag ?? k), ['p', 'div']);
  assert.equal(open.kids[0].kids[0], 'ui.drop.confirm');
  const [yes, cancel] = open.kids[1].kids;
  assert.deepEqual([yes.props.a, yes.props.label, cancel.kids], ['drop', 'ui.drop.yes', ['ui.cancel']]);
  cancel.props.onclick();
  assert.equal(ctx.dropOpen.has('5'), false);
});

test('the job drawer renders a review score as a table of text, never raw pipes or HTML', () => {
  const fn = script.match(/function scoreBox\(sc\)\{[\s\S]*?\n\}\n/)[0];
  const h = (tag, props, ...kids) => ({ tag, props: props ?? {}, kids: kids.flat(Infinity) });
  const tree = (el) => (el === null || typeof el !== 'object' ? el : { tag: el.tag, kids: el.kids.map(tree) });
  const sc = { score: '8.5/10 (+0.5)', head: ['Criterion', 'Score', 'Notes'], rows: [['Hierarchy', '8.5 (+0.5)', '<img src=x onerror=alert(1)>']] };
  const out = tree(vm.runInNewContext(`${fn}; scoreBox(sc)`, { h, sc }));
  assert.equal(out.tag, 'div');
  assert.deepEqual(out.kids[0], { tag: 'p', kids: ['8.5/10 (+0.5)'] });
  const table = out.kids[1];
  assert.equal(table.tag, 'table');
  assert.deepEqual(table.kids[0].kids[0].kids.map(c => [c.tag, c.kids[0]]), [['th', 'Criterion'], ['th', 'Score'], ['th', 'Notes']]);
  assert.deepEqual(table.kids[1].kids[0].kids.map(c => [c.tag, c.kids[0]]), [['td', 'Hierarchy'], ['td', '8.5 (+0.5)'], ['td', '<img src=x onerror=alert(1)>']]);
  assert.equal(vm.runInNewContext(`${fn}; scoreBox(null)`, { h }), null);
  assert.equal(vm.runInNewContext(`${fn}; scoreBox({rows:'x',head:[]})`, { h }), null);
  assert.doesNotMatch(fn, /innerHTML|insertAdjacentHTML/);
  assert.match(script, /typeof r==='object'&&r\?scoreBox\(r\.scores\):null/);
});

test('a stopped job gets one main action, and only the AI or a blocked Approve picks it', () => {
  const fn = script.match(/function choices\(j\)\{[\s\S]*?\n\}\n/)[0];
  const pick = ({ ai, buttons = ['approve', 'redo'], ...job }) => vm.runInNewContext(`${fn}; choices(j)`, {
    j: { issue: 5, ai, ...job }, num: Number, needFor: () => ({ buttons }), running: () => [],
  }).pick;
  assert.equal(pick({ ai: { rec: 'approve' } }), 'approve');
  assert.equal(pick({ ai: { rec: 'approve' }, buttons: ['redo'] }), 'redo');
  assert.equal(pick({ ai: { rec: 'redo' } }), 'redo');
  assert.equal(pick({ reviews: { code: 'PASS' }, ci: 'pass' }), '');
  assert.equal(pick({ ai: { rec: 'redo' }, running: ['builder'] }), '');
  assert.equal(pick({ buttons: ['redo'], running: ['builder'] }), '');
});

test('Needs you renders rows, and the drawer fills Approve only when it is the pick', () => {
  assert.match(script, /h\('div',\{class:'nlist'\},needs\.map\(needRow\)\)/);
  const fn = script.match(/function decision\(j\)\{[\s\S]*?\n\}\n/)[0];
  assert.match(fn, /actBtn\('approve',id,\{primary:pick==='approve',disabled:!canApprove/);
  assert.doesNotMatch(fn, /primary:canApprove/);
});

const fnOf = name => script.match(new RegExp(`function ${name}\\([^)]*\\)\\{[\\s\\S]*?\\n\\}\\n`))[0];
const node = (tag, props, ...kids) => ({ tag, props: props ?? {}, kids });

test('a runner that is not running takes the banner over the quota notice, once it has answered', () => {
  const els = { banner: { dataset: {}, hidden: true }, bannerText: { writes: 0, replaceChildren(...k) { this.kids = k; this.writes++; } } };
  const ctx = vm.createContext({ els, $: id => els[id], CFG: {}, t: k => k, ago: () => '', hm: () => '', vName: v => v, num: Number, h: node });
  vm.runInContext(`var run, bannerSeen=''; ${fnOf('runnerState')} ${fnOf('renderBanner')}`, ctx);
  const show = run => { ctx.run = run; vm.runInContext('renderBanner()', ctx); return [els.banner.hidden, els.banner.dataset.tone, (els.bannerText.kids ?? []).map(k => k.kids?.[0] ?? k).join('')]; };
  const quota = { codex: { limitedUntil: '2030-01-01T00:00:00Z' } }, now = () => new Date().toISOString();
  assert.equal(show(undefined)[0], true);
  assert.deepEqual(show(null), [false, 'bad', 'ui.runner.never · ui.banner.runnerOff']);
  assert.deepEqual(show({ alive: false, at: now(), quota }), [false, 'bad', 'ui.runner.stopped · ui.banner.runnerOff']);
  assert.equal(show({ alive: true, at: '2000-01-01T00:00:00Z', every: 15 })[2], 'ui.runner.stopped · ui.banner.runnerOff');
  assert.deepEqual(show({ alive: true, at: now(), error: 'boom' }), [false, 'bad', 'ui.runner.error']);
  const writes = els.bannerText.writes;
  show(ctx.run);
  assert.equal(els.bannerText.writes, writes, 'identical content is not written again');
  assert.equal(show({ alive: true, at: now(), quota })[1], 'warn');
  assert.equal(show({ alive: true, at: now() })[0], true);
  assert.match(script, /if\(sig!==sigBoard\)\{sigBoard=sig;renderBoard\(\)\}\r?\n  renderBanner\(\);/);
});

test('the tab and the open job follow the address, and unknown hashes are ignored', () => {
  const calls = [];
  const ctx = vm.createContext({ calls, location: { hash: '' }, jobs: [{ id: '106' }], HASH: { queue: '#queue', issues: '#issues', cap: '#capacity' }, openId: null,
    setView: v => calls.push(['view', v]), openDrawer: id => calls.push(['job', id]), closeDrawer: () => calls.push(['close']) });
  const go = (hash, openId = null) => { calls.length = 0; ctx.location.hash = hash; ctx.openId = openId; vm.runInContext(`${fnOf('route')}; route()`, ctx); return JSON.parse(JSON.stringify(calls)); };
  assert.deepEqual(go('#capacity'), [['view', 'cap']]);
  assert.deepEqual(go('', '106'), [['view', 'board'], ['close']]);
  assert.deepEqual(go('#job-106'), [['job', '106']]);
  assert.deepEqual(go('#job-999'), []);
  assert.deepEqual(go('#nope'), []);
  assert.match(script, /history\.pushState\(null,'',urlOf\(HASH\[v\]\|\|''\)\)/);
  assert.match(script, /history\.replaceState\(null,'',urlOf\('#job-'\+id\)\)/);
  assert.match(script, /history\.replaceState\(null,'',urlOf\(HASH\[view\]\|\|''\)\)/);
  assert.match(script, /addEventListener\('popstate',route\)/);
});

test('the search key never focuses a field in a hidden tab', () => {
  const press = view => {
    let focused;
    const ctx = vm.createContext({ openId: null, $: id => ({ focus: () => { focused = id; }, select() {} }) });
    vm.runInContext(`var view='${view}'; const setView=v=>{view=v}; ${fnOf('focusSearch')}; focusSearch()`, ctx);
    return focused;
  };
  assert.deepEqual(['board', 'queue', 'issues', 'cap'].map(press), ['q', 'qAddN', 'iQ', 'q']);
});

test('a redo with no note marks the box beside the button pressed', async () => {
  const marked = [];
  const box = name => ({ classList: { add: () => marked.push(name) }, focus() {} });
  const send = script.match(/async function send\(action,jobId,btn\)\{[\s\S]*?\n\}\n/)[0];
  const ctx = { ACT: { redo: { name: 'n' } }, noteDrafts: {}, t: k => k, toast() {}, CSS: { escape: x => x }, document: { querySelector: () => box('first') } };
  await vm.runInNewContext(`${send}; send('redo','5',btn)`, { ...ctx, btn: { closest: () => ({ querySelector: () => box('own') }) } });
  await vm.runInNewContext(`${send}; send('redo','5',btn)`, { ...ctx, btn: { closest: () => null } });
  assert.deepEqual(marked, ['own', 'first']);
});

test('a Needs you row links to the change: PR files, else the branch compare, else nothing', () => {
  const link = job => vm.runInNewContext(`${fnOf('diffLink')}; diffLink(job,{class:'difflink'})`, { job, h: node, num: v => Number(v) || 0, t: k => k, REPO: 'R', CFG: { defaultBranch: 'main' } });
  const pr = link({ pr: 63, branch: 'x' });
  assert.deepEqual([pr.props.href, pr.props.target, pr.props.rel, pr.kids[0]], ['R/pull/63/files', '_blank', 'noopener', 'ui.link.diff']);
  const branch = link({ branch: 'forja/a b' });
  assert.deepEqual([branch.props.href, branch.kids[0]], ['R/compare/main...forja%2Fa%20b', 'ui.link.compare']);
  assert.equal(link({}), null);
  assert.match(script, /h\('div',\{class:'nact'\},main,diffLink\(j,/);
});
