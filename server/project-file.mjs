import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';

// The editor and offline MCP must never truncate the last good project.
export function saveProject(file, project) {
  const prev = fs.statSync(file, {throwIfNoEntry: false});
  if (prev) fs.accessSync(file, fs.constants.W_OK);
  const createdAt = prev && JSON.parse(fs.readFileSync(file, 'utf8')).createdAt;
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
    return saveProject(file, project);
  }
  if (!response.ok) throw new Error(`プロジェクトを保存できませんでした (HTTP ${response.status})`);
  const {updatedAt} = await response.json();
  if (!updatedAt) throw new Error('プロジェクトの保存結果を確認できませんでした');
  return updatedAt;
}
