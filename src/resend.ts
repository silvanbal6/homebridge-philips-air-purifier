// UDP can lose a request or its reply. Start another copy when nothing arrives,
// but keep earlier copies waiting so that slow firmware can still answer them.
const waits = [1000, 2000, 4000, 8000];

export async function resend<T>(signal: AbortSignal, run: (signal: AbortSignal) => Promise<T>,
  discard?: (unused: T) => unknown): Promise<T> {
  signal.throwIfAborted();
  const finished = new AbortController();
  const active = AbortSignal.any([signal, finished.signal]);
  const {promise, resolve, reject} = Promise.withResolvers<T>();
  const abort = () => reject(signal.reason);
  signal.addEventListener('abort', abort, {once: true});
  let timer: NodeJS.Timeout | undefined;
  let settled = false;
  const launch = (attempt: number) => {
    if (attempt < waits.length) timer = setTimeout(() => launch(attempt + 1), waits[attempt]);
    run(active).then(value => {
      if (settled || signal.aborted) return discard?.(value);
      settled = true;
      resolve(value);
    }).catch(reject);
  };
  try {
    launch(0);
    return await promise;
  } finally {
    settled = true;
    clearTimeout(timer);
    signal.removeEventListener('abort', abort);
    finished.abort();
  }
}
