import { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { apiRequest } from '../api/client';
import { EmptyState, ErrorState, LoadingState, SectionCard } from '../components/DataStates';
import { GaugeBar, Sparkline } from '../components/MetricsChart';
import { StatusBadge } from '../components/StatusBadge';

export function MonitoringPage() {
  const [metrics, setMetrics] = useState<any>(null);
  const [health, setHealth] = useState<any>(null);
  const [latencyHistory, setLatencyHistory] = useState<number[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const [mRes, hRes] = await Promise.all([
        apiRequest('/api/monitoring/metrics'),
        apiRequest('/api/monitoring/health')
      ]);
      setMetrics(mRes);
      setHealth(hRes.services);
      setLatencyHistory((prev) => [...prev.slice(-14), mRes.api?.avgLatencyMs ?? 0]);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  if (loading && !metrics) return <LoadingState label="Collecting real-time observability metrics..." />;
  if (error && !metrics) return <ErrorState message={error} onRetry={load} />;

  const host = metrics?.host || {};
  const api = metrics?.api || {};
  const prom = metrics?.prometheus || {};
  const grafana = metrics?.grafana || {};
  const nagios = metrics?.nagios || {};
  const containers = metrics?.containers?.stats || [];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white">Monitoring & Observability</h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Host telemetry, container resource stats, API request metrics, Prometheus targets, Grafana, and Nagios
          </p>
        </div>
        <div className="flex items-center gap-2">
          {grafana.available && grafana.dashboardUrl && (
            <a
              href={grafana.dashboardUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-300 bg-indigo-50 px-3 py-2 text-xs font-medium text-indigo-700 hover:bg-indigo-100 dark:border-indigo-800 dark:bg-indigo-950/40 dark:text-indigo-300"
            >
              Open Grafana Dashboard
            </a>
          )}
          <button
            onClick={load}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium dark:border-slate-700 dark:bg-slate-900"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Sample Now
          </button>
        </div>
      </div>

      {/* Host & API Metrics */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <SectionCard title="System Resources" subtitle={`Uptime: ${host.uptimeSeconds ?? 0}s`}>
          <div className="space-y-4">
            <GaugeBar
              label="CPU Load"
              percent={host.cpu?.estimatedUtilizationPercent ?? 0}
              detail={`${host.cpu?.loadAvg1m ?? 0} / ${host.cpu?.cores ?? 1} cores`}
              color="indigo"
            />
            <GaugeBar
              label="Memory"
              percent={host.memory?.usedPercent ?? 0}
              detail={`${host.memory?.usedPercent ?? 0}%`}
              color="emerald"
            />
            {host.disk && (
              <GaugeBar
                label={`Disk (${host.disk.mount})`}
                percent={host.disk.usedPercent ?? 0}
                detail={`${host.disk.usedPercent ?? 0}%`}
                color="amber"
              />
            )}
          </div>
        </SectionCard>

        <SectionCard title="API Telemetry & Availability" subtitle="Live Express middleware counters">
          <div className="grid grid-cols-2 gap-3 text-xs sm:grid-cols-4">
            <div className="rounded-lg bg-slate-50 p-3 dark:bg-slate-800/60">
              <div className="text-slate-500">Total Requests</div>
              <div className="mt-1 text-lg font-bold">{api.totalRequests ?? 0}</div>
            </div>
            <div className="rounded-lg bg-slate-50 p-3 dark:bg-slate-800/60">
              <div className="text-slate-500">5xx Errors</div>
              <div className="mt-1 text-lg font-bold text-rose-600">{api.totalErrors ?? 0}</div>
            </div>
            <div className="rounded-lg bg-slate-50 p-3 dark:bg-slate-800/60">
              <div className="text-slate-500">Error Rate</div>
              <div className="mt-1 text-lg font-bold">{api.errorRatePercent ?? 0}%</div>
            </div>
            <div className="rounded-lg bg-slate-50 p-3 dark:bg-slate-800/60">
              <div className="text-slate-500">Avg Latency</div>
              <div className="mt-1 text-lg font-bold">{api.avgLatencyMs ?? 0} ms</div>
            </div>
          </div>
          <div className="mt-4">
            <Sparkline points={latencyHistory} label="Recent API Latency Samples (ms)" />
          </div>
        </SectionCard>
      </div>

      {/* Service Health Matrix */}
      <SectionCard title="Service Health Matrix" subtitle="Real-time probes across database, orchestrator, and monitoring stack">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {health &&
            Object.entries(health).map(([name, info]: [string, any]) => (
              <div key={name} className="rounded-lg border border-slate-200 p-3 text-xs dark:border-slate-800">
                <div className="flex items-center justify-between">
                  <span className="font-semibold uppercase">{name}</span>
                  <StatusBadge status={info.available ? (info.authenticated === false ? 'auth_required' : 'healthy') : 'unavailable'} />
                </div>
                <div className="mt-1.5 text-slate-500 truncate">
                  {info.error || info.message || info.database || info.version || info.workerId || (info.url ? info.url : 'OK')}
                </div>
              </div>
            ))}
        </div>
      </SectionCard>

      {/* Container Stats */}
      <SectionCard title="Live Container Resource Usage" subtitle="Reported via background worker Docker heartbeat">
        {containers.length === 0 ? (
          <EmptyState title="No container metrics available" description={metrics?.containers?.error || 'No running containers sampled.'} />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 uppercase text-slate-500 dark:border-slate-800">
                <tr>
                  <th className="py-2 pr-4">Container</th>
                  <th className="py-2 pr-4">CPU %</th>
                  <th className="py-2 pr-4">Memory</th>
                  <th className="py-2 pr-4">Net I/O</th>
                  <th className="py-2">Block I/O</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800 font-mono">
                {containers.map((c: any) => (
                  <tr key={c.id}>
                    <td className="py-2 pr-4 font-semibold">{c.container}</td>
                    <td className="py-2 pr-4">{c.cpuPercent}</td>
                    <td className="py-2 pr-4">{c.memoryUsage} ({c.memoryPercent})</td>
                    <td className="py-2 pr-4">{c.netIO}</td>
                    <td className="py-2">{c.blockIO}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </SectionCard>

      {/* Prometheus Targets & Alerts */}
      <SectionCard
        title="Prometheus Scrape Targets & Alerts"
        subtitle={
          nagios?.summary
            ? `Nagios services: ${nagios.summary.ok}/${nagios.summary.totalServices} OK (${nagios.summary.warning} warn, ${nagios.summary.critical} crit)`
            : undefined
        }
        actions={<StatusBadge status={prom.available ? 'connected' : 'unavailable'} />}
      >
        {prom.alerts && prom.alerts.length > 0 && (
          <div className="mb-4 space-y-1.5">
            {prom.alerts.map((al: any, i: number) => (
              <div key={i} className="flex items-center justify-between rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs dark:border-amber-900 dark:bg-amber-950/30">
                <span className="font-semibold">{al.name}: {al.summary}</span>
                <StatusBadge status={al.state} />
              </div>
            ))}
          </div>
        )}
        {!prom.available ? (
          <EmptyState title="Prometheus is unreachable" description={prom.error || `Configured URL: ${prom.url}`} />
        ) : prom.targets.length === 0 ? (
          <EmptyState title="No active scrape targets" description="Prometheus reported 0 active targets." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 uppercase text-slate-500 dark:border-slate-800">
                <tr>
                  <th className="py-2 pr-4">Job</th>
                  <th className="py-2 pr-4">Instance</th>
                  <th className="py-2 pr-4">Health</th>
                  <th className="py-2">Last Error</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {prom.targets.map((t: any, idx: number) => (
                  <tr key={`${t.job}-${idx}`}>
                    <td className="py-2 pr-4 font-semibold">{t.job}</td>
                    <td className="py-2 pr-4 font-mono">{t.instance}</td>
                    <td className="py-2 pr-4"><StatusBadge status={t.health} /></td>
                    <td className="py-2 text-rose-500">{t.lastError || '-'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </SectionCard>
    </div>
  );
}
