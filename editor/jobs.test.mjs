import assert from 'node:assert/strict';
import test from 'node:test';
import {startRender, pollJob} from './jobs.ts';

function monitor(t, status) {
  const ticks = new Set();
  t.mock.method(globalThis, 'setInterval', (fn) => { ticks.add(fn); return fn; });
  t.mock.method(globalThis, 'clearInterval', (fn) => ticks.delete(fn));
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    calls.push(url);
    if (opts?.method === 'POST') return Response.json({jobId: JSON.parse(opts.body).id});
    return Response.json(await status(url));
  });
  const events = [];
  const callbacks = [
    (n) => events.push(['progress', n]),
    (file) => events.push(['done', file]),
    (msg) => events.push(['error', msg]),
  ];
  return {
    calls, events, callbacks,
    tick: () => Promise.all([...ticks].map((fn) => fn())),
    start: (id = 'job', controller = new AbortController()) =>
      startRender(JSON.stringify({id}), controller.signal, ...callbacks),
  };
}

test('render uses the terminal response even if another read would fail', async (t) => {
  const queue = [{status: 'running', progress: 80}, {status: 'done', file: '/exports/example.mp4'}];
  const m = monitor(t, () => { assert.ok(queue.length); return queue.shift(); });
  await m.start();
  await m.tick();
  await m.tick();
  await m.tick();
  assert.deepEqual(m.calls, ['/api/render', '/api/render/job', '/api/render/job']);
  assert.deepEqual(m.events, [['progress', 80], ['done', '/exports/example.mp4']]);
});

test('completion without a file and a vanished job are errors', async (t) => {
  const queue = [{status: 'done'}, {status: 'unknown'}];
  const m = monitor(t, () => queue.shift());
  await m.start();
  await m.tick();
  await m.start();
  await m.tick();
  assert.deepEqual(m.events.map(([kind]) => kind), ['error', 'error']);
});

test('a slow request is not duplicated and an old response cannot end a new render', async (t) => {
  let finish;
  const m = monitor(t, (url) => url.endsWith('/old')
    ? new Promise((resolve) => { finish = resolve; })
    : {status: 'done', file: '/exports/new.mp4'});
  const old = new AbortController();
  await m.start('old', old);
  const waiting = m.tick();
  await m.tick();
  assert.equal(m.calls.length, 2);
  old.abort();
  await m.start('new');
  await m.tick();
  finish({status: 'done', file: '/exports/old.mp4'});
  await waiting;
  assert.deepEqual(m.events, [['done', '/exports/new.mp4']]);
});

test('a stalled response cannot outlive the deadline', async (t) => {
  let finish;
  const m = monitor(t, () => new Promise((resolve) => { finish = resolve; }));
  const now = t.mock.method(Date, 'now', () => 0);
  pollJob('/api/render', 'job', ...m.callbacks, 1);
  const waiting = m.tick();
  now.mock.mockImplementation(() => 3000);
  await m.tick();
  finish({status: 'running'});
  await waiting;
  assert.deepEqual(m.events, [['error', '処理が時間切れになりました']]);
});

test('six consecutive failed polls report one error and stop', async (t) => {
  const m = monitor(t, () => { throw new Error('disconnected'); });
  await m.start();
  for (let n = 0; n < 8; n++) await m.tick();
  assert.equal(m.calls.length, 7);
  assert.deepEqual(m.events, [['error', 'サーバーとの接続が切れました']]);
});

test('missing job ID never starts polling', async (t) => {
  const m = monitor(t, () => ({}));
  await m.start('');
  await m.tick();
  assert.equal(m.calls.length, 1);
  assert.deepEqual(m.events.map(([kind]) => kind), ['error']);
});
