// One editor session. Read the current store even if a save began before the latest edit.
export function projectSave(url: string, snapshot: () => string, loadedAt: string | null) {
  let saved = loadedAt === null ? null : snapshot();
  let version = loadedAt || '';
  let pending: Promise<void> | null = null;
  let leaving = false;

  async function write(body: string) {
    const response = await fetch(url, {method: 'POST', body, signal: AbortSignal.timeout(15000)});
    if (!response.ok) throw new Error('save failed');
    const result = await response.json();
    if (!result?.updatedAt) throw new Error('unconfirmed save');
    saved = body;
    version = result.updatedAt;
  }

  async function save() {
    while (pending) await pending;
    const body = snapshot();
    if (body === saved) return;
    pending = write(body);
    try {
      await pending;
    } finally {
      pending = null;
    }
  }

  async function leave(onSaved: () => void) {
    if (leaving) return;
    leaving = true;
    try {
      while (pending || snapshot() !== saved) await save();
      onSaved();
    } catch (error) {
      leaving = false;
      throw error;
    }
  }

  function acceptExternal(updatedAt: string, apply: () => void) {
    if (!updatedAt || updatedAt <= version || pending || leaving || snapshot() !== saved) return false;
    apply();
    saved = snapshot();
    version = updatedAt;
    return true;
  }

  return {save, leave, acceptExternal};
}
