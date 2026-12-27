import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';

// The editor and offline MCP must never truncate the last good project.
export function saveProject(file, project, originalCreationTime) {
  const prev = fs.statSync(file, {throwIfNoEntry: false});
  let createdAt = originalCreationTime;
  let damaged = false;
  if (prev) {
    fs.accessSync(file, fs.constants.W_OK);
    const existing = fs.readFileSync(file, 'utf8');
    try {
      createdAt = JSON.parse(existing)?.createdAt || createdAt;
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      damaged = true;
    }
  }
  const now = new Date().toISOString();
  const data = JSON.stringify({...project, createdAt: createdAt || now, updatedAt: now}, null, 2);
  const tmp = `${file}.${randomUUID()}.tmp`;
  const fd = fs.openSync(tmp, 'wx', prev ? 0o600 : 0o666);
  try {
    try {
      fs.writeFileSync(fd, data);
      if (prev) {
        const current = fs.fstatSync(fd);
        if (current.uid !== prev.uid || current.gid !== prev.gid) fs.fchownSync(fd, prev.uid, prev.gid);
        fs.fchmodSync(fd, prev.mode & 0o777);
      }
    } finally {
      fs.closeSync(fd);
    }
    // Recovery is allowed only if the previous bytes can be kept outside the .json listing.
    if (damaged) fs.copyFileSync(file, `${file}.${randomUUID()}.bak`, fs.constants.COPYFILE_EXCL);
    fs.renameSync(tmp, file);
  } catch (error) {
    fs.rmSync(tmp, {force: true});
    throw error;
  }
  return now;
}

// A refused connection means no server accepted the write. A failed HTTP
// response or a lost acknowledgement must not trigger a second local write.
export async function saveViaBackend(url, file, project) {
  let response;
  try {
    response = await fetch(url, {method: 'POST', body: JSON.stringify(project)});
  } catch (error) {
    if (error.cause?.code !== 'ECONNREFUSED') throw error;
    fs.mkdirSync(path.dirname(file), {recursive: true});
    return saveProject(file, project, project.createdAt);
  }
  if (!response.ok) throw new Error(`プロジェクトを保存できませんでした (HTTP ${response.status})`);
  const {updatedAt} = await response.json();
  if (!updatedAt) throw new Error('プロジェクトの保存結果を確認できませんでした');
  return updatedAt;
}
