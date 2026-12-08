export interface PolledJob<TResult = any> {
  id: string;
  status: string;
  result?: TResult | null;
  error_message?: string | null;
}

export interface PollJobOptions<TResult = any> {
  intervalMs?: number;
  maxAttempts?: number;
  onUpdate?: (job: PolledJob<TResult>) => void;
  sleepImpl?: (ms: number) => Promise<void>;
}

const TERMINAL_STATUSES = new Set(['succeeded', 'failed', 'cancelled', 'rejected']);

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function pollJobUntilComplete<TResult = any>(
  fetchJob: (jobId: string) => Promise<PolledJob<TResult>>,
  jobId: string,
  options: PollJobOptions<TResult> = {}
): Promise<PolledJob<TResult>> {
  const intervalMs = options.intervalMs ?? 800;
  const maxAttempts = options.maxAttempts ?? 75;
  const sleep = options.sleepImpl ?? defaultSleep;

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const job = await fetchJob(jobId);
    options.onUpdate?.(job);
    if (TERMINAL_STATUSES.has(job.status)) {
      return job;
    }
    if (attempt + 1 < maxAttempts) {
      await sleep(intervalMs);
    }
  }

  throw new Error(`Timed out waiting for background job ${jobId} to complete.`);
}
