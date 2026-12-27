import assert from 'node:assert/strict';
import test from 'node:test';
import {projectOpen} from './projectOpen.ts';

function setup(t) {
  const requests = [];
  const timers = new Set();
  t.mock.method(globalThis, 'setTimeout', (fn, ms) => {
    assert.equal(ms, 15000);
    timers.add(fn);
    return fn;
  });
  t.mock.method(globalThis, 'clearTimeout', (fn) => timers.delete(fn));
  // Deliberately ignore abort, so even a superseded request can resolve or fail.
  t.mock.method(globalThis, 'fetch', (url, {signal}) =>
    new Promise((resolve, reject) => requests.push({url, signal, resolve, reject})));
  const reports = [];
  const opener = projectOpen((s) => reports.push(s));
  const state = {project: null};
  const open = (id) => opener.open(id, (p) => { state.project = p; });
  return {requests, reports, timers, state, open, cancel: opener.cancel};
}

test('a delayed A cannot replace B after the user starts editing B', async (t) => {
  const m = setup(t);
  const first = m.open('A');
  const second = m.open('B');
  assert.equal(m.requests[0].signal.aborted, true);
  m.requests[1].resolve(Response.json({name: 'B', clips: []}));
  await second;
  m.state.project.clips.push({id: 'editing'});
  m.requests[0].resolve(Response.json({name: 'A', clips: []}));
  await first;
  assert.deepEqual(m.state.project, {name: 'B', clips: [{id: 'editing'}]});
  assert.deepEqual(m.reports, [{loadingId: 'A'}, {loadingId: 'B'}, {}]);
  assert.equal(m.timers.size, 0);
});

test('switch during JSON decoding ignores the old body and preserves the new error', async (t) => {
  const m = setup(t);
  const old = m.open('A');
  let finish;
  m.requests[0].resolve({ok: true, json: () => new Promise((resolve) => { finish = resolve; })});
  await Promise.resolve();
  const next = m.open('B');
  m.requests[1].resolve(new Response('', {status: 404}));
  await next;
  finish({name: 'A'});
  await old;
  assert.equal(m.state.project, null);
  assert.match(m.reports.at(-1).error, /開けません/);
});

test('repeat clicks keep the current request and old failures cannot stop its loader', async (t) => {
  const m = setup(t);
  const old = m.open('A');
  const next = m.open('B');
  m.requests[0].reject(new Error('late failure'));
  await old;
  await m.open('B');
  assert.equal(m.requests.length, 2);
  assert.equal(m.requests[1].signal.aborted, false);
  assert.deepEqual(m.reports.at(-1), {loadingId: 'B'});
  m.requests[1].resolve(Response.json({clips: []}));
  await next;
  assert.deepEqual(m.state.project, {clips: []});
});

test('switching to a new project invalidates the pending selection', async (t) => {
  const m = setup(t);
  const old = m.open('A');
  m.cancel();
  m.state.project = {name: '新規'};
  m.requests[0].resolve(Response.json({name: 'A'}));
  await old;
  assert.deepEqual(m.state.project, {name: '新規'});
  assert.equal(m.timers.size, 0);
});

test('a timeout allows retrying the same ID even when the old fetch ignores abort', async (t) => {
  const m = setup(t);
  const old = m.open('A');
  const [expire] = m.timers;
  expire();
  assert.match(m.reports.at(-1).error, /時間切れ/);
  assert.equal(m.requests[0].signal.aborted, true);
  const retry = m.open('A');
  m.requests[0].reject(new Error('old'));
  await old;
  assert.deepEqual(m.reports.at(-1), {loadingId: 'A'});
  m.requests[1].resolve(Response.json({name: '復旧', clips: []}));
  await retry;
  assert.equal(m.state.project.name, '復旧');
  assert.deepEqual(m.reports.at(-1), {});
});

test('connection failure, malformed JSON and invalid collections do not open an empty editor', async (t) => {
  const m = setup(t);
  for (const failure of [new Error('offline'), new Response('{'), Response.json({clips: 'invalid'})]) {
    const pending = m.open('A');
    const req = m.requests.at(-1);
    if (failure instanceof Error) req.reject(failure);
    else req.resolve(failure);
    await pending;
    assert.equal(m.state.project, null);
    assert.match(m.reports.at(-1).error, /開けません/);
  }
});
