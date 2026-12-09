export interface PolledJob<TResult = any> {
  id: string;
  status: string;
  result?: TResult | null;
  error_message?: string | null;
}

export interface PollJobOptions<TResult = any> {
  intervalMs?: number;
  maxAttempts?: number;
  maxBackoffMs?: number;
  signal?: AbortSignal;
  deduplicate?: boolean;
  onUpdate?: (job: PolledJob<TResult>) => void;
  sleepImpl?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

const TERMINAL_STATUSES = new Set(['succeeded', 'failed', 'cancelled', 'rejected']);
const activePolls = new Map<string, Promise<PolledJob<any>>>();

function createAbortError(): Error {
  const err = new Error('Job polling aborted.');
  err.name = 'AbortError';
  return err;
}

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(createAbortError());
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(createAbortError());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export function isJobPollingActive(jobId: string): boolean {
  return activePolls.has(jobId);
}

export async function pollJobUntilComplete<TResult = any>(
  fetchJob: (jobId: string, signal?: AbortSignal) => Promise<PolledJob<TResult>>,
  jobId: string,
  options: PollJobOptions<TResult> = {}
): Promise<PolledJob<TResult>> {
  const deduplicate = options.deduplicate ?? true;
  if (deduplicate && activePolls.has(jobId)) {
    return activePolls.get(jobId) as Promise<PolledJob<TResult>>;
  }

  const intervalMs = Math.max(3000, options.intervalMs ?? 3500);
  const maxAttempts = options.maxAttempts ?? 60;
  const maxBackoffMs = options.maxBackoffMs ?? 30000;
  const sleep = options.sleepImpl ?? defaultSleep;

  const runLoop = (async (): Promise<PolledJob<TResult>> => {
    let consecutive429 = 0;

    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      if (options.signal?.aborted) {
        throw createAbortError();
      }

      try {
        const job = await fetchJob(jobId, options.signal);
        consecutive429 = 0;
        options.onUpdate?.(job);
        if (TERMINAL_STATUSES.has(job.status)) {
          return job;
        }
        if (attempt + 1 < maxAttempts) {
          await sleep(options.intervalMs ?? intervalMs, options.signal);
        }
      } catch (err: any) {
        if (err?.name === 'AbortError' || options.signal?.aborted) {
          throw createAbortError();
        }
        if (err?.status === 429 && attempt + 1 < maxAttempts) {
          consecutive429 += 1;
          const baseDelay = options.intervalMs ?? intervalMs;
          const exponentialDelay = Math.min(maxBackoffMs, baseDelay * Math.pow(2, consecutive429));
          const retryDelay =
            typeof err.retryAfterMs === 'number' && err.retryAfterMs > 0
              ? Math.min(maxBackoffMs, Math.max(err.retryAfterMs, baseDelay))
              : exponentialDelay;
          await sleep(retryDelay, options.signal);
          continue;
        }
        throw err;
      }
    }

    throw new Error(`Timed out waiting for background job ${jobId} to complete.`);
  })();

  if (deduplicate) {
    activePolls.set(jobId, runLoop);
  }

  try {
    return await runLoop;
  } finally {
    if (deduplicate && activePolls.get(jobId) === runLoop) {
      activePolls.delete(jobId);
    }
  }
}
