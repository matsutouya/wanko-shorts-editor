import type {useEditor} from './store';

type Project = Partial<Pick<ReturnType<typeof useEditor.getState>,
  'clips' | 'music' | 'captions' | 'accentColor' | 'brolls' | 'brollAssets'>> & {name?: string; updatedAt?: string};
export type OpenState = {loadingId?: string; error?: string};

export function projectOpen(report: (state: OpenState) => void) {
  let active: {id: string; controller: AbortController; timer: ReturnType<typeof setTimeout>} | null = null;

  function cancel() {
    if (!active) return;
    clearTimeout(active.timer);
    active.controller.abort();
    active = null;
  }

  async function open(id: string, apply: (project: Project) => void) {
    if (active?.id === id) return;
    cancel();
    const controller = new AbortController();
    const timer = setTimeout(() => {
      if (active?.controller !== controller) return;
      cancel();
      report({error: '読み込みが時間切れになりました。プロジェクトを選び直してください。'});
    }, 15000);
    active = {id, controller, timer};
    report({loadingId: id});
    try {
      const response = await fetch('/api/projects/' + id, {signal: controller.signal});
      if (!response.ok) throw new Error('project unavailable');
      const p = await response.json();
      // The user may have switched projects while the body was being decoded.
      if (active?.controller !== controller) return;
      if (!p || typeof p !== 'object' || Array.isArray(p) || p.error ||
          ![p.clips, p.captions, p.brolls, p.brollAssets].every((v) => v == null || Array.isArray(v))) {
        throw new Error('invalid project');
      }
      apply(p);
      report({});
    } catch {
      if (active?.controller === controller) {
        report({error: 'プロジェクトを開けませんでした。接続を確認して選び直してください。'});
      }
    } finally {
      clearTimeout(timer);
      if (active?.controller === controller) active = null;
    }
  }

  return {open, cancel};
}
