import {createHash, randomUUID} from 'node:crypto';
import fs from 'node:fs';
import {link, lstat, mkdir, open, unlink} from 'node:fs/promises';
import path from 'node:path';
import {pipeline} from 'node:stream/promises';

async function digest(file) {
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

// A browser upload and an MCP import share the same project-relative namespace.
export async function storeMusic(publicDir, filename, source) {
  const dir = path.join(publicDir, 'music');
  const safe = filename.replace(/[^\w.\-]/g, '_');
  const {name, ext} = path.parse(safe);
  await mkdir(dir, {recursive: true});
  const tmp = path.join(dir, `.upload-${randomUUID()}.tmp`);
  const handle = await open(tmp, 'wx');
  try {
    const input = typeof source === 'string' ? fs.createReadStream(source) : source;
    await pipeline(input, handle.createWriteStream());
    const {size} = await lstat(tmp);
    let hash;
    for (let i = 1; ; i++) {
      const suffix = i === 1 ? '' : `-${i}`;
      const candidate = name.slice(0, Math.max(1, 255 - suffix.length - ext.length)) + suffix + ext;
      const dest = path.join(dir, candidate);
      try {
        // Publish only the complete file. Another import may have claimed this name.
        await link(tmp, dest);
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
        const previous = await lstat(dest);
        if (!previous.isFile() || previous.size !== size) continue;
        hash ??= await digest(tmp);
        if (hash !== await digest(dest)) continue;
      }
      return `music/${candidate}`;
    }
  } finally {
    await handle.close();
    await unlink(tmp);
  }
}
