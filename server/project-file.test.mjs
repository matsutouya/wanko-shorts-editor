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

test('a read error is not treated as invalid JSON', (t) => {
  const file = project(t);
  saveProject(file, {name: '変更前'});
  const readFailure = t.mock.method(fs, 'readFileSync', () => {
    throw Object.assign(new Error('read failed'), {code: 'EIO'});
  });
  assert.throws(() => saveProject(file, {name: '更新'}), {code: 'EIO'});
  readFailure.mock.restore();
  assert.equal(read(file).name, '変更前');
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['edit.json']);
});

test('repair preserves unreadable JSON in a separate backup', (t) => {
  const file = project(t);
  fs.writeFileSync(file, '{"clips":[');
  saveProject(file, {clips: []});
  assert.deepEqual(read(file).clips, []);
  const dir = path.dirname(file);
  const backups = fs.readdirSync(dir).filter((f) => f.endsWith('.bak'));
  assert.equal(backups.length, 1);
  assert.equal(fs.readFileSync(path.join(dir, backups[0]), 'utf8'), '{"clips":[');
});

test('if the recovery backup fails the original remains untouched', (t) => {
  const file = project(t);
  fs.writeFileSync(file, '{"clips":[');
  t.mock.method(fs, 'copyFileSync', () => { throw new Error('disk full'); });
  assert.throws(() => saveProject(file, {clips: []}), /disk full/);
  assert.equal(fs.readFileSync(file, 'utf8'), '{"clips":[');
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['edit.json']);
});

test('offline MCP creates missing directories and retains the original creation date', async (t) => {
  const file = path.join(path.dirname(project(t)), 'projects', 'copy.json');
  t.mock.method(globalThis, 'fetch', async () => {
    throw new TypeError('offline', {cause: {code: 'ECONNREFUSED'}});
  });
  const createdAt = '2026-01-01T00:00:00.000Z';
  const updatedAt = await saveViaBackend('/mock', file, {name: '新規', createdAt});
  assert.deepEqual(read(file), {name: '新規', createdAt, updatedAt});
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
