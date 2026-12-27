import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Readable} from 'node:stream';
import test from 'node:test';
import {storeMusic} from './music-file.mjs';

// Plain marker strings only. No media or network access.
function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wanko-import-'));
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  const upload = (name, marker) => storeMusic(root, name, Readable.from([marker]));
  const read = (src) => fs.readFileSync(path.join(root, src), 'utf8');
  const list = () => fs.readdirSync(path.join(root, 'music')).sort();
  return {root, upload, read, list};
}

test('Japanese names that normalize to the same path do not change earlier project references', async (t) => {
  const {upload, read, list} = setup(t);
  const first = await upload('秋の空.mp3', 'placeholder-A');
  const second = await upload('冬の朝.mp3', 'placeholder-B');
  assert.equal(first, 'music/___.mp3');
  assert.equal(second, 'music/___-2.mp3');
  assert.equal(read(first), 'placeholder-A');
  assert.equal(read(second), 'placeholder-B');
  assert.equal(await upload('冬の朝.mp3', 'placeholder-B'), second);
  assert.equal(list().length, 2);
});

test('absolute imports preserve source files, existing names and extension case', async (t) => {
  const {root, upload, read, list} = setup(t);
  const name = 'my.track.WAV';
  const existing = await upload(name, 'old');
  const original = path.join(root, name);
  fs.writeFileSync(original, 'another');
  const imported = await storeMusic(root, path.basename(original), original);
  assert.equal(imported, 'music/my.track-2.WAV');
  assert.equal(read(existing), 'old');
  assert.equal(read(imported), 'another');
  assert.equal(fs.readFileSync(original, 'utf8'), 'another');
  assert.equal(await storeMusic(root, name, original), imported);
  assert.equal(await storeMusic(root, name, path.join(root, existing)), existing);
  assert.deepEqual(list(), ['my.track-2.WAV', 'my.track.WAV']);
});

test('concurrent uploads coalesce identical data without exposing or deleting a competing write', async (t) => {
  const {upload, read, list} = setup(t);
  const contents = ['A', 'B', 'A', 'C', 'B', 'C'];
  const refs = await Promise.all(contents.map((value) => upload('sound.mp3', value)));
  assert.deepEqual(refs.map(read), contents);
  assert.equal(new Set(refs).size, 3);
  assert.deepEqual(list(), ['sound-2.mp3', 'sound-3.mp3', 'sound.mp3']);
});

test('interruption removes only the failed upload, even during another import', async (t) => {
  const {root, upload, read, list} = setup(t);
  const name = 'track.mp3';
  const old = await upload(name, 'old');
  const failed = Readable.from((async function* () {
    yield 'incomplete';
    throw new Error('cancelled');
  })());
  const [, added] = await Promise.all([
    assert.rejects(storeMusic(root, name, failed), /cancelled/),
    upload(name, 'new'),
  ]);
  await assert.rejects(storeMusic(root, name, path.join(root, 'missing')), {code: 'ENOENT'});
  assert.equal(read(old), 'old');
  assert.equal(read(added), 'new');
  assert.deepEqual(list(), ['track-2.mp3', 'track.mp3']);
});

test('long names retain the extension when a suffix is required', async (t) => {
  const {upload, read} = setup(t);
  const name = 'x'.repeat(251) + '.mp3';
  const first = await upload(name, 'A');
  const next = await upload(name, 'B');
  assert.equal(read(first), 'A');
  assert.equal(read(next), 'B');
  assert.equal(path.basename(next).length, 255);
  assert.ok(next.endsWith('-2.mp3'));
});
