import test from 'node:test';
import assert from 'node:assert/strict';
import { pollJobUntilComplete } from '../src/utils/jobPolling.ts';

test('pollJobUntilComplete tracks queued -> running -> succeeded transitions', async () => {
  const states = [
    { id: 'job-1', status: 'queued', result: null },
    { id: 'job-1', status: 'running', result: null },
    {
      id: 'job-1',
      status: 'succeeded',
      result: {
        images: [{ repository: 'opspilot-fastapi-demo', tag: 'v1.0.0', imageId: 'sha256:abc', size: '120MB' }]
      }
    }
  ];

  let idx = 0;
  const seenStatuses = [];
  const finalJob = await pollJobUntilComplete(
    async () => states[idx++],
    'job-1',
    {
      intervalMs: 1,
      sleepImpl: async () => {},
      onUpdate: (job) => seenStatuses.push(job.status)
    }
  );

  assert.deepEqual(seenStatuses, ['queued', 'running', 'succeeded']);
  assert.equal(finalJob.status, 'succeeded');
  assert.equal(finalJob.result.images.length, 1);
});

test('pollJobUntilComplete returns failed job with error_message', async () => {
  const finalJob = await pollJobUntilComplete(
    async () => ({
      id: 'job-2',
      status: 'failed',
      error_message: 'Docker daemon unavailable'
    }),
    'job-2',
    { intervalMs: 1, sleepImpl: async () => {} }
  );

  assert.equal(finalJob.status, 'failed');
  assert.equal(finalJob.error_message, 'Docker daemon unavailable');
});

test('pollJobUntilComplete backs off exponentially on 429 and respects Retry-After', async () => {
  const sleepDurations = [];
  let calls = 0;

  const finalJob = await pollJobUntilComplete(
    async () => {
      calls += 1;
      if (calls === 1) {
        const err = new Error('Too many requests');
        err.status = 429;
        err.retryAfterMs = 2500;
        throw err;
      }
      if (calls === 2) {
        const err = new Error('Too many requests');
        err.status = 429;
        throw err;
      }
      return { id: 'job-429', status: 'succeeded', result: { ok: true } };
    },
    'job-429',
    {
      intervalMs: 1000,
      maxBackoffMs: 15000,
      sleepImpl: async (ms) => {
        sleepDurations.push(ms);
      }
    }
  );

  assert.equal(finalJob.status, 'succeeded');
  assert.deepEqual(sleepDurations, [2500, 4000]);
});

test('pollJobUntilComplete deduplicates concurrent polls for the same jobId and supports AbortController', async () => {
  let fetchCount = 0;
  let releasePoll;
  const gate = new Promise((resolve) => {
    releasePoll = resolve;
  });

  const first = pollJobUntilComplete(
    async () => {
      fetchCount += 1;
      await gate;
      return { id: 'job-dedup', status: 'succeeded' };
    },
    'job-dedup',
    { intervalMs: 1, sleepImpl: async () => {} }
  );

  const second = pollJobUntilComplete(
    async () => {
      fetchCount += 1;
      return { id: 'job-dedup', status: 'succeeded' };
    },
    'job-dedup',
    { intervalMs: 1, sleepImpl: async () => {} }
  );

  releasePoll();
  const [res1, res2] = await Promise.all([first, second]);
  assert.equal(fetchCount, 1);
  assert.equal(res1.status, 'succeeded');
  assert.equal(res2.status, 'succeeded');

  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    () =>
      pollJobUntilComplete(
        async () => ({ id: 'job-abort', status: 'queued' }),
        'job-abort',
        { signal: controller.signal, deduplicate: false }
      ),
    { name: 'AbortError' }
  );
});
