type Job = {status?: string; label?: string; progress?: number; error?: string; file?: string};
const intervalMs = 1500;

export function pollJob(
  base: string,
  jobId: string,
  onProgress: (s: Job) => void,
  onDone: (s: Job) => void,
  onFail: (msg: string) => void,
  maxAttempts = 600,
  signal?: AbortSignal,
) {
  if (signal?.aborted) return;
  let pending = false;
  let stopped = false;
  let netFails = 0;
  const deadline = Date.now() + maxAttempts * intervalMs;
  const stop = () => {
    stopped = true;
    clearInterval(poll);
    signal?.removeEventListener('abort', stop);
  };
  const poll = setInterval(async () => {
    if (Date.now() > deadline) {
      stop();
      onFail('処理が時間切れになりました');
      return;
    }
    if (pending) return;
    pending = true;
    let s: Job;
    try {
      const response = await fetch(`${base}/${jobId}`, {signal: AbortSignal.timeout(15000)});
      if (!response.ok) throw new Error('status request failed');
      s = await response.json();
      netFails = 0;
    } catch {
      if (!stopped && ++netFails > 5) {
        stop();
        onFail('サーバーとの接続が切れました');
      }
      return;
    } finally {
      pending = false;
    }
    if (stopped) return;
    if (s?.status === 'running') {
      onProgress(s);
      return;
    }
    stop();
    if (s?.status === 'done') onDone(s);
    else onFail(s?.error || (s?.status === 'unknown' ? '処理が見つかりません。サーバーが再起動した可能性があります' : '処理に失敗しました'));
  }, intervalMs);
  signal?.addEventListener('abort', stop, {once: true});
}

export async function startRender(
  body: string,
  signal: AbortSignal,
  onProgress: (progress: number) => void,
  onDone: (file: string) => void,
  onFail: (message: string) => void,
) {
  try {
    const response = await fetch('/api/render', {
      method: 'POST', body, signal: AbortSignal.any([signal, AbortSignal.timeout(3600000)]),
    });
    if (!response.ok) throw new Error('render not accepted');
    const {jobId} = await response.json();
    if (!jobId) throw new Error('missing job ID');
    pollJob('/api/render', jobId, (s) => onProgress(s.progress ?? 0), (s) => {
      if (typeof s.file !== 'string' || !s.file.trim()) {
        onFail('書き出し先を確認できませんでした');
        return;
      }
      onDone(s.file);
    }, onFail, 2400, signal);
  } catch {
    if (!signal.aborted) onFail('動画の書き出しを開始できませんでした');
  }
}
