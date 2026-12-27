// node --test    Runs the script of index.html against a stub page.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const html = readFileSync(new URL('index.html', import.meta.url), 'utf8');
const script = html.slice(html.lastIndexOf('<script>') + 8, html.lastIndexOf('</script>'));
const KEY = 'training-log.v1';

function app(stored = {}) {
  const store = new Map(Object.entries(stored));
  const el = () => ({ innerHTML: '', dataset: {}, style: {}, classList: { add() {}, remove() {} }, querySelector: el });
  const nodes = {};
  const handlers = {};
  const ctx = vm.createContext({
    console, JSON, Date, Math, Blob, File, URL,
    localStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k), key: (i) => [...store.keys()][i] ?? null, get length() { return store.size; } },
    document: { querySelector: (s) => (nodes[s] ??= el()), body: el(), documentElement: el(), hidden: false,
      addEventListener: (t, f) => { handlers[t] = f; } },
    navigator: {}, location: { protocol: 'file:' }, setInterval() {}, setTimeout() {},
    confirm: () => true, alert() {},
  });
  ctx.window = ctx;
  ctx.matchMedia = () => ({ addEventListener() {} });
  ctx.scrollTo = () => {};
  vm.runInContext(script, ctx);
  const run = (code) => vm.runInContext(code, ctx);
  const click = (d) => {
    const target = { dataset: d, classList: { contains: () => false }, closest: (q) => (q === '[data-a]' ? target : null) };
    handlers.click({ target });
  };
  return { run, store, nodes, click, state: () => JSON.parse(run('JSON.stringify(S)')) };
}

const entry = (a, ex) => a.state().active.entries.filter((e) => e.ex === ex && !e.warmup);
const tick = (a, ex, i, w, r) => {
  const { id } = entry(a, ex)[0];
  a.run(`(() => { const s = findEntry('${id}').sets[${i}]; s.w = '${w}'; s.r = '${r}'; toggleSet('${id}', ${i}); })()`);
};

test('starts fresh on a new phone', () => {
  const a = app();
  assert.equal(a.state().sessions.length, 0);
  assert.equal([...a.store.keys()].some((k) => k.includes('unreadable')), false);
});

for (const [name, raw] of [['damaged', '{"version":1,"sessions":[{"id'], ['newer', '{"version":2,"sessions":[1]}'], ['misshapen', '{"version":1}']]) {
  test(`never overwrites a ${name} log`, () => {
    const a = app({ [KEY]: raw });
    a.run('save()');
    const kept = [...a.store.entries()].filter(([k]) => k.includes('unreadable'));
    assert.deepEqual(kept.map(([, v]) => v), [raw]);
    assert.match(a.nodes['#view'].innerHTML, /could not be read/);
    // Opening the app again must not pile up copies.
    const b = app(Object.fromEntries(a.store));
    assert.equal([...b.store.keys()].filter((k) => k.includes('unreadable')).length, 1);
  });
}

test('fills in what an older or partial log is missing', () => {
  const s = app().state();
  delete s.settings; delete s.active; delete s.exercises['leg-press'];
  s.exercises.mine = { id: 'mine', name: 'Mine', kind: 'wr', subs: [] };
  const a = app({ [KEY]: JSON.stringify(s) });
  assert.equal(a.state().settings.unit, 'lb');
  assert.ok(a.state().exercises.mine && a.state().exercises['leg-press']);
});

test('swapping mid-exercise keeps the logged sets under the lift that was done', () => {
  const a = app();
  a.run("startWorkout('A')");
  tick(a, 'db-row', 0, '50', '10');
  a.run(`ui.pick = { mode: 'swap', entryId: '${entry(a, 'db-row')[0].id}' }; applyPick('seated-row-machine')`);
  const [row] = entry(a, 'db-row'), [machine] = entry(a, 'seated-row-machine');
  assert.deepEqual(row.sets.map((s) => s.done), [true]);
  assert.deepEqual(machine.sets.map((s) => [s.w, s.r, s.done]), [['', '', false], ['', '', false]]);
  const order = a.state().active.entries.map((e) => e.ex);
  assert.equal(order.indexOf('seated-row-machine'), order.indexOf('db-row') + 1);
  // Two of three sets is not a completed exercise for the progression rule.
  assert.equal(a.run(`(() => { const e = findEntry('${machine.id}'); e.sets.forEach(s => { s.w='80'; s.r='10'; s.done=true; }); return entryHit(e); })()`), false);
});

test('swapping an untouched or a finished exercise renames it', () => {
  const a = app();
  a.run("startWorkout('A')");
  a.run(`ui.pick = { mode: 'swap', entryId: '${entry(a, 'db-row')[0].id}' }; applyPick('seated-row-machine')`);
  assert.equal(entry(a, 'db-row').length, 0);
  for (const i of [0, 1, 2]) tick(a, 'seated-row-machine', i, '80', '10');
  a.run(`ui.pick = { mode: 'swap', entryId: '${entry(a, 'seated-row-machine')[0].id}' }; applyPick('seated-cable-row')`);
  assert.equal(entry(a, 'seated-cable-row')[0].sets.filter((s) => s.done).length, 3);
});

test('a swap between a hold and reps gets a target that makes sense', () => {
  const a = app();
  a.run("startWorkout('A')");
  a.run(`ui.pick = { mode: 'swap', entryId: '${entry(a, 'plank')[0].id}' }; applyPick('dead-bug')`);
  assert.ok(entry(a, 'dead-bug')[0].target.hi <= 12);
});

test('erasing leaves no screen pointing at the old log', () => {
  const a = app();
  a.run("startWorkout('A')");
  tick(a, 'bench-press', 0, '100', '8');
  a.click({ a: 'finish' });
  a.run("ui.progressEx = 'gone'; ui.tplEdit = 'gone'");
  a.click({ a: 'reset' });
  assert.equal(a.state().sessions.length, 0);
  assert.equal(a.run('[ui.pick, ui.progressEx, ui.editing, ui.tplEdit, ui.summary].every(x => x === null)'), true);
});

test('a workout left open ends at its last set', () => {
  const a = app();
  a.run("startWorkout('A')");
  tick(a, 'bench-press', 0, '100', '8');
  a.run('S.active.start -= 5 * 3600e3; S.active.lastSetAt -= 4 * 3600e3');
  a.click({ a: 'finish' });
  const [s] = a.state().sessions;
  assert.equal(Math.round((s.end - s.start) / 60000), 60);
});

test('suggests more weight after two full sessions at the same weight, not after one', () => {
  const a = app();
  const full = (w) => {
    a.run("startWorkout('A')");
    for (const i of [0, 1, 2]) tick(a, 'bench-press', i, w, '8');
    a.click({ a: 'finish' });
    a.run('S.sessions.forEach(s => { s.start -= 7 * 864e5; s.end -= 7 * 864e5; })');
    return a.run("(progression('bench-press', completed()) || {}).text") ?? null;
  };
  assert.equal(full('100'), null);
  assert.equal(full('100'), '↑ Add weight');
  assert.equal(full('105'), null);
});

test('a finished workout is first in History straight away', () => {
  const a = app();
  for (const w of ['100', '105']) {
    a.run("startWorkout('A')");
    tick(a, 'bench-press', 0, w, '8');
    a.click({ a: 'finish' });
    a.run('S.sessions.forEach(s => { s.start -= 864e5; s.end -= 864e5; })');
  }
  a.run("ui.summary = null; ui.tab = 'history'; render()");
  const html = a.nodes['#view'].innerHTML, ids = a.state().sessions.map((s) => s.id);
  assert.ok(html.indexOf(ids[1]) > 0 && html.indexOf(ids[1]) < html.indexOf(ids[0]));
});
