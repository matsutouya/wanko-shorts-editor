import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {saveProject, saveViaBackend} from './project-file.mjs';

function project(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wanko-project-'));
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  return path.join(dir, 'edit.json');
}

const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

test('create and replace retain creation time, owner and permissions', (t) => {
  const file = project(t);
  const createdAt = saveProject(file, {name: '最初', clips: [{id: 'dog'}]});
  fs.chmodSync(file, 0o640);
  const before = fs.statSync(file);
  const updatedAt = saveProject(file, {name: '更新', clips: []});
  assert.deepEqual(read(file), {name: '更新', clips: [], createdAt, updatedAt});
  const after = fs.statSync(file);
  for (const k of ['uid', 'gid', 'mode']) assert.equal(after[k], before[k]);
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['edit.json']);
});

for (const operation of ['writeFileSync', 'renameSync']) {
  test(`${operation} failure leaves old project intact and no temporary file`, (t) => {
    const file = project(t);
    const before = JSON.stringify({name: '保存していたプロジェクト', clips: [{id: 'a'}]});
    fs.writeFileSync(file, before);
    const write = fs.writeFileSync;
    t.mock.method(fs, operation, (target) => {
      if (operation === 'writeFileSync') write(target, '{');
      throw Object.assign(new Error('disk full'), {code: 'ENOSPC'});
    });
    assert.throws(() => saveProject(file, {name: '更新'}), {code: 'ENOSPC'});
    assert.equal(fs.readFileSync(file, 'utf8'), before);
    assert.deepEqual(fs.readdirSync(path.dirname(file)), ['edit.json']);
  });
}

test('two overlapping writes use distinct temporary files and expose only complete JSON', (t) => {
  const file = project(t);
  const createdAt = saveProject(file, {name: '初期'});
  const rename = fs.renameSync;
  const temps = new Set();
  t.mock.method(fs, 'renameSync', (src, dest) => {
    temps.add(src);
    if (temps.size === 1) {
      assert.equal(read(file).name, '初期');
      saveProject(file, {name: '先に完了'});
      assert.equal(read(file).name, '先に完了');
    }
    rename(src, dest);
  });
  const updatedAt = saveProject(file, {name: '後に完了'});
  assert.equal(temps.size, 2);
  assert.deepEqual(read(file), {name: '後に完了', createdAt, updatedAt});
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['edit.json']);
});

test('unreadable previous JSON is not silently replaced', (t) => {
  const file = project(t);
  fs.writeFileSync(file, '{"clips":[');
  assert.throws(() => saveProject(file, {clips: []}), SyntaxError);
  assert.equal(fs.readFileSync(file, 'utf8'), '{"clips":[');
});

test('MCP saves locally if the backend is offline', async (t) => {
  const file = project(t);
  t.mock.method(globalThis, 'fetch', async () => {
    throw new TypeError('offline', {cause: {code: 'ECONNREFUSED'}});
  });
  const updatedAt = await saveViaBackend('/mock', file, {name: '新規'});
  assert.deepEqual(read(file), {name: '新規', createdAt: updatedAt, updatedAt});
});

test('MCP never writes twice on success, HTTP failure or a lost acknowledgement', async (t) => {
  const file = project(t);
  const save = () => saveViaBackend('/mock', file, {name: '更新'});
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({updatedAt: 'ok'}));
  assert.equal(await save(), 'ok');
  fetch.mock.mockImplementation(async () => new Response('', {status: 500}));
  await assert.rejects(save, /HTTP 500/);
  fetch.mock.mockImplementation(async () => Response.json({}));
  await assert.rejects(save, /保存結果/);
  fetch.mock.mockImplementation(async () => { throw new Error('reset'); });
  await assert.rejects(save, /reset/);
  assert.equal(fs.existsSync(file), false);
});
