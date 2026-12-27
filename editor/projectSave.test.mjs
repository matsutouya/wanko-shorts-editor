import assert from 'node:assert/strict';
import test from 'node:test';
import {projectSave} from './projectSave.ts';

function setup(t, version = '2026-10-01') {
  const state = {name: '変更前', clips: [{id: 'dog'}]};
  const posts = [];
  const home = t.mock.fn();
  t.mock.method(globalThis, 'fetch', async (url, {body}) => {
    assert.equal(url, '/api/projects/test');
    return new Promise((resolve, reject) => {
      posts.push({body: JSON.parse(body), resolve, reject});
    });
  });
  const saver = projectSave('/api/projects/test', () => JSON.stringify(state), version);
  return {state, posts, home, saver};
}

test('new project saves immediately on back and duplicate clicks only leave once', async (t) => {
  const {saver, home, posts} = setup(t, null);
  const first = saver.leave(home);
  await saver.leave(home);
  assert.equal(posts.length, 1);
  assert.equal(home.mock.callCount(), 0);
  posts[0].resolve(Response.json({updatedAt: '2026-10-02'}));
  await first;
  assert.equal(home.mock.callCount(), 1);
});

test('saved project leaves synchronously without a POST', (t) => {
  const {saver, home, posts} = setup(t);
  void saver.leave(home);
  assert.equal(home.mock.callCount(), 1);
  assert.equal(posts.length, 0);
});

test('back waits for the autosave and persists edits made while waiting, including the last deletion', async (t) => {
  const {saver, state, posts, home} = setup(t);
  state.name = '変更中';
  const pending = saver.save();
  const leaving = saver.leave(home);
  state.name = '変更後';
  state.clips = [];
  assert.equal(posts.length, 1);
  assert.equal(posts[0].body.name, '変更中');
  posts[0].resolve(Response.json({updatedAt: '2026-10-02'}));
  await pending;
  assert.equal(home.mock.callCount(), 0);
  assert.equal(posts.length, 2);
  assert.deepEqual(posts[1].body, state);
  posts[1].resolve(Response.json({updatedAt: '2026-10-03'}));
  await leaving;
  assert.equal(home.mock.callCount(), 1);
});

test('HTTP failures, connection loss and missing acknowledgements preserve the new edit and allow retry', async (t) => {
  const {saver, state, posts, home} = setup(t);
  state.name = '未保存';
  const first = saver.leave(home);
  posts[0].resolve(new Response('', {status: 500}));
  await assert.rejects(first);
  const second = saver.leave(home);
  posts[1].reject(new Error('disconnected'));
  await assert.rejects(second);
  const third = saver.leave(home);
  posts[2].resolve(Response.json({}));
  await assert.rejects(third);
  assert.equal(home.mock.callCount(), 0);
  state.name = '再編集';
  const last = saver.leave(home);
  assert.deepEqual(posts[3].body, state);
  posts[3].resolve(Response.json({updatedAt: '2026-10-02'}));
  await last;
  assert.equal(home.mock.callCount(), 1);
});

test('an external update is not echoed, and a late poll cannot replace local edits', async (t) => {
  const {saver, state, posts} = setup(t);
  assert.equal(saver.acceptExternal('2026-10-02', () => { state.name = '外部変更'; }), true);
  await saver.save();
  assert.equal(posts.length, 0);
  assert.equal(saver.acceptExternal('2026-10-01', assert.fail), false);
  state.name = '編集中';
  assert.equal(saver.acceptExternal('2026-10-03', assert.fail), false);
  const saving = saver.save();
  assert.equal(saver.acceptExternal('2026-10-03', assert.fail), false);
  posts[0].resolve(Response.json({updatedAt: '2026-10-04'}));
  await saving;
  assert.equal(saver.acceptExternal('2026-10-04', assert.fail), false);
  assert.equal(state.name, '編集中');
});
