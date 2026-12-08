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
