import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeNagiosCounts,
  filterNagiosServices,
  formatNagiosTimestamp,
  formatStateDuration
} from '../src/utils/nagiosFormat.ts';

test('computeNagiosCounts uses summary when present and falls back to hosts/services arrays', () => {
  const fromSummary = computeNagiosCounts({
    summary: {
      totalHosts: 6,
      hostsUp: 5,
      hostsDown: 1,
      hostsUnreachable: 0,
      totalServices: 14,
      ok: 12,
      warning: 1,
      critical: 1,
      unknown: 0
    }
  });
  assert.equal(fromSummary.totalHosts, 6);
  assert.equal(fromSummary.hostsDown, 1);
  assert.equal(fromSummary.warning, 1);
  assert.equal(fromSummary.critical, 1);

  const fromArrays = computeNagiosCounts({
    hosts: [
      { name: 'h1', status: 'UP' },
      { name: 'h2', status: 'UNREACHABLE' }
    ],
    services: [
      { hostName: 'h1', serviceName: 'API', status: 'OK' },
      { hostName: 'h1', serviceName: 'UI', status: 'WARNING' },
      { hostName: 'h2', serviceName: 'HTTP', status: 'CRITICAL' },
      { hostName: 'h2', serviceName: 'Misc', status: 'UNKNOWN' }
    ]
  });
  assert.equal(fromArrays.totalHosts, 2);
  assert.equal(fromArrays.hostsUp, 1);
  assert.equal(fromArrays.hostsUnreachable, 1);
  assert.equal(fromArrays.totalServices, 4);
  assert.equal(fromArrays.ok, 1);
  assert.equal(fromArrays.warning, 1);
  assert.equal(fromArrays.critical, 1);
  assert.equal(fromArrays.unknown, 1);

  const empty = computeNagiosCounts({});
  assert.equal(empty.totalHosts, 0);
  assert.equal(empty.totalServices, 0);
});

test('filterNagiosServices distinguishes WARNING vs CRITICAL and searches plugin output safely', () => {
  const services = [
    { hostName: 'localhost', serviceName: 'HTTP', category: 'http', status: 'CRITICAL', pluginOutput: 'Connection refused' },
    { hostName: 'localhost', serviceName: 'Nagios Web UI', category: 'http', status: 'WARNING', pluginOutput: '401 Unauthorized' },
    { hostName: 'opspilot-api', serviceName: 'Platform API', category: 'http', status: 'OK', pluginOutput: '200 OK' }
  ];

  const warnings = filterNagiosServices(services, { stateFilter: 'WARNING' });
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].serviceName, 'Nagios Web UI');

  const criticals = filterNagiosServices(services, { stateFilter: 'CRITICAL' });
  assert.equal(criticals.length, 1);
  assert.equal(criticals[0].serviceName, 'HTTP');

  const searched = filterNagiosServices(services, { query: 'unauthorized' });
  assert.equal(searched.length, 1);
  assert.equal(searched[0].status, 'WARNING');
});

test('formatStateDuration and formatNagiosTimestamp handle missing and valid timestamps', () => {
  assert.equal(formatStateDuration(null), '-');
  assert.equal(formatStateDuration('invalid-date'), '-');
  assert.equal(formatNagiosTimestamp(undefined), '-');

  const now = Date.parse('2026-12-10T20:00:00.000Z');
  assert.equal(formatStateDuration('2026-12-10T18:45:00.000Z', now), '1h 15m');
  assert.equal(formatStateDuration('2026-12-09T18:00:00.000Z', now), '1d 2h');
});
