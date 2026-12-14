import { Fragment, useEffect, useState } from 'react';
import { ChevronDown, ChevronRight, RefreshCw } from 'lucide-react';
import { apiRequest } from '../api/client';
import { EmptyState, ErrorState, LoadingState, SectionCard } from '../components/DataStates';
import { GaugeBar, Sparkline } from '../components/MetricsChart';
import { StatusBadge } from '../components/StatusBadge';
import {
  computeNagiosCounts,
  filterNagiosServices,
  formatNagiosTimestamp,
  formatStateDuration,
  type NagiosAlert,
  type NagiosEvent,
  type NagiosHost,
  type NagiosService
} from '../utils/nagiosFormat';

export function MonitoringPage() {
  const [metrics, setMetrics] = useState<any>(null);
  const [health, setHealth] = useState<any>(null);
  const [nagiosRes, setNagiosRes] = useState<any>(null);
  const [nagiosLoading, setNagiosLoading] = useState(false);
  const [nagiosError, setNagiosError] = useState<string | null>(null);
  const [stateFilter, setStateFilter] = useState<string>('ALL');
  const [hostFilter, setHostFilter] = useState<string>('ALL');
  const [serviceSearch, setServiceSearch] = useState<string>('');
  const [expandedServiceKey, setExpandedServiceKey] = useState<string | null>(null);
  const [latencyHistory, setLatencyHistory] = useState<number[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    setLoading(true);
    setError(null);
    setNagiosError(null);
    try {
      const [mRes, hRes, nRes] = await Promise.all([
        apiRequest('/api/monitoring/metrics'),
        apiRequest('/api/monitoring/health'),
        apiRequest<{ nagios: any }>('/api/monitoring/nagios').catch((nErr: any) => {
          setNagiosError(nErr.message || 'Failed to query Nagios endpoint.');
          return null;
        })
      ]);
      setMetrics(mRes);
      setHealth(hRes.services);
      if (nRes?.nagios) {
        setNagiosRes(nRes.nagios);
      } else if (mRes?.nagios) {
        setNagiosRes(mRes.nagios);
      }
      setLatencyHistory((prev) => [...prev.slice(-14), mRes.api?.avgLatencyMs ?? 0]);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const refreshNagiosOnly = async () => {
    setNagiosLoading(true);
    setNagiosError(null);
    try {
      const res = await apiRequest<{ nagios: any }>('/api/monitoring/nagios');
      setNagiosRes(res.nagios);
    } catch (err: any) {
      setNagiosError(err.message || 'Failed to refresh Nagios status.');
    } finally {
      setNagiosLoading(false);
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
  const nagios = nagiosRes || metrics?.nagios || {};
  const containers = metrics?.containers?.stats || [];

  const nagiosHosts: NagiosHost[] = Array.isArray(nagios?.hosts) ? nagios.hosts : [];
  const nagiosServices: NagiosService[] = Array.isArray(nagios?.services) ? nagios.services : [];
  const nagiosAlerts: NagiosAlert[] = Array.isArray(nagios?.alerts) ? nagios.alerts : [];
  const nagiosEvents: NagiosEvent[] = Array.isArray(nagios?.recentEvents) ? nagios.recentEvents : [];
  const nagiosCounts = computeNagiosCounts(nagios);
  const filteredServices = filterNagiosServices(nagiosServices, {
    stateFilter,
    hostFilter,
    query: serviceSearch
  });
  const nagiosConnectionStatus = nagios?.available && nagios?.authenticated
    ? 'connected'
    : (!nagios?.configured ? 'not_configured' : 'unavailable');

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

      {/* Nagios Core Host & Service Monitoring */}
      <SectionCard
        title="Nagios Core Host & Service Monitoring"
        subtitle={
          nagios?.available && nagios?.authenticated
            ? `Hosts: ${nagiosCounts.hostsUp}/${nagiosCounts.totalHosts} UP • Services: ${nagiosCounts.ok} OK, ${nagiosCounts.warning} WARNING, ${nagiosCounts.critical} CRITICAL, ${nagiosCounts.unknown} UNKNOWN`
            : (nagios?.url ? `Endpoint: ${nagios.url}` : 'Optional host, threshold, endpoint, TCP, and PostgreSQL checks')
        }
        actions={
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={refreshNagiosOnly}
              disabled={nagiosLoading}
              className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
            >
              <RefreshCw className={`h-3 w-3 ${nagiosLoading ? 'animate-spin' : ''}`} />
              Refresh Nagios
            </button>
            <StatusBadge status={nagiosConnectionStatus} />
          </div>
        }
      >
        {nagiosError ? (
          <ErrorState message={nagiosError} onRetry={refreshNagiosOnly} />
        ) : !nagios?.configured ? (
          <EmptyState
            title="Nagios Core is not configured"
            description={nagios?.message || nagios?.error || 'Set NAGIOS_URL, NAGIOS_USER, and NAGIOS_PASSWORD to enable live Nagios host/service checks.'}
          />
        ) : !nagios?.available || !nagios?.authenticated ? (
          <ErrorState
            message={nagios?.error || nagios?.message || 'Nagios Core is unreachable or authentication failed.'}
            onRetry={refreshNagiosOnly}
          />
        ) : (
          <div className="space-y-6">
            {/* Overview Counts */}
            <div className="grid grid-cols-2 gap-3 text-xs sm:grid-cols-3 lg:grid-cols-9">
              <div className="rounded-lg bg-slate-50 p-2.5 dark:bg-slate-800/60">
                <div className="text-slate-500">Total Hosts</div>
                <div className="mt-0.5 text-base font-bold text-slate-900 dark:text-white">{nagiosCounts.totalHosts}</div>
              </div>
              <div className="rounded-lg bg-slate-50 p-2.5 dark:bg-slate-800/60">
                <div className="text-slate-500">Hosts UP</div>
                <div className="mt-0.5 text-base font-bold text-emerald-600">{nagiosCounts.hostsUp}</div>
              </div>
              <div className="rounded-lg bg-slate-50 p-2.5 dark:bg-slate-800/60">
                <div className="text-slate-500">Hosts DOWN</div>
                <div className="mt-0.5 text-base font-bold text-rose-600">{nagiosCounts.hostsDown}</div>
              </div>
              <div className="rounded-lg bg-slate-50 p-2.5 dark:bg-slate-800/60">
                <div className="text-slate-500">Unreachable</div>
                <div className="mt-0.5 text-base font-bold text-amber-600">{nagiosCounts.hostsUnreachable}</div>
              </div>
              <div className="rounded-lg bg-slate-50 p-2.5 dark:bg-slate-800/60">
                <div className="text-slate-500">Total Services</div>
                <div className="mt-0.5 text-base font-bold text-slate-900 dark:text-white">{nagiosCounts.totalServices}</div>
              </div>
              <div className="rounded-lg bg-slate-50 p-2.5 dark:bg-slate-800/60">
                <div className="text-slate-500">OK</div>
                <div className="mt-0.5 text-base font-bold text-emerald-600">{nagiosCounts.ok}</div>
              </div>
              <div className="rounded-lg bg-slate-50 p-2.5 dark:bg-slate-800/60">
                <div className="text-slate-500">WARNING</div>
                <div className="mt-0.5 text-base font-bold text-amber-600">{nagiosCounts.warning}</div>
              </div>
              <div className="rounded-lg bg-slate-50 p-2.5 dark:bg-slate-800/60">
                <div className="text-slate-500">CRITICAL</div>
                <div className="mt-0.5 text-base font-bold text-rose-600">{nagiosCounts.critical}</div>
              </div>
              <div className="rounded-lg bg-slate-50 p-2.5 dark:bg-slate-800/60">
                <div className="text-slate-500">UNKNOWN</div>
                <div className="mt-0.5 text-base font-bold text-slate-600 dark:text-slate-300">{nagiosCounts.unknown}</div>
              </div>
            </div>

            {/* Active Alerts */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-600 dark:text-slate-300">
                  Active Alerts ({nagiosAlerts.length})
                </h3>
                <span className="text-[11px] text-slate-500">Current non-OK hosts & services</span>
              </div>
              {nagiosAlerts.length === 0 ? (
                <div className="rounded-lg border border-emerald-200 bg-emerald-50/60 px-3 py-2 text-xs text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-300">
                  No active alerts — all monitored hosts and services are healthy.
                </div>
              ) : (
                <div className="space-y-1.5">
                  {nagiosAlerts.map((al, idx) => {
                    const isCritical = al.status === 'CRITICAL' || al.status === 'DOWN' || al.status === 'UNREACHABLE';
                    const boxClass = isCritical
                      ? 'border-rose-300 bg-rose-50/80 dark:border-rose-900 dark:bg-rose-950/30'
                      : 'border-amber-300 bg-amber-50/80 dark:border-amber-900 dark:bg-amber-950/30';
                    return (
                      <div
                        key={`${al.hostName}-${al.serviceName || 'host'}-${idx}`}
                        className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs ${boxClass}`}
                      >
                        <div className="min-w-0 flex-1">
                          <div className="font-semibold text-slate-900 dark:text-white">
                            {al.hostName}{al.serviceName ? ` / ${al.serviceName}` : ' (Host)'}
                          </div>
                          <div className="mt-0.5 truncate text-slate-700 dark:text-slate-300">
                            {al.output || 'No plugin output reported'}
                          </div>
                        </div>
                        <div className="flex items-center gap-3 shrink-0">
                          <span className="text-[11px] text-slate-500">
                            {formatNagiosTimestamp(al.lastCheck || al.lastStateChange)}
                          </span>
                          <StatusBadge status={al.status} />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Monitored Hosts */}
            {nagiosHosts.length > 0 && (
              <div className="space-y-2">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-600 dark:text-slate-300">
                  Monitored Hosts ({nagiosHosts.length})
                </h3>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                  {nagiosHosts.map((h) => (
                    <div key={h.name} className="rounded-lg border border-slate-200 p-2.5 text-xs dark:border-slate-800">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono font-semibold text-slate-900 dark:text-white">{h.name}</span>
                        <StatusBadge status={h.status} />
                      </div>
                      <div className="mt-1 truncate text-slate-500" title={h.pluginOutput || ''}>
                        {h.pluginOutput || '-'}
                      </div>
                      <div className="mt-1 flex justify-between text-[11px] text-slate-400">
                        <span>Checked: {formatStateDuration(h.lastCheck)} ago</span>
                        <span>State age: {formatStateDuration(h.lastStateChange)}</span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Service Health Table */}
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-600 dark:text-slate-300">
                  Service Health ({filteredServices.length}/{nagiosServices.length})
                </h3>
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <select
                    aria-label="Filter Nagios services by state"
                    value={stateFilter}
                    onChange={(e) => setStateFilter(e.target.value)}
                    className="rounded-md border border-slate-300 bg-white px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-950"
                  >
                    <option value="ALL">All States</option>
                    <option value="CRITICAL">CRITICAL</option>
                    <option value="WARNING">WARNING</option>
                    <option value="OK">OK</option>
                    <option value="UNKNOWN">UNKNOWN</option>
                  </select>
                  <select
                    aria-label="Filter Nagios services by host"
                    value={hostFilter}
                    onChange={(e) => setHostFilter(e.target.value)}
                    className="rounded-md border border-slate-300 bg-white px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-950"
                  >
                    <option value="ALL">All Hosts</option>
                    {nagiosHosts.map((h) => (
                      <option key={h.name} value={h.name}>{h.name}</option>
                    ))}
                  </select>
                  <input
                    type="text"
                    value={serviceSearch}
                    onChange={(e) => setServiceSearch(e.target.value)}
                    placeholder="Search service or output..."
                    className="rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>
              </div>

              {filteredServices.length === 0 ? (
                <EmptyState title="No matching Nagios services" description="Adjust filters or check Nagios service definitions." />
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-slate-200 uppercase text-slate-500 dark:border-slate-800">
                      <tr>
                        <th className="py-2 pr-2 w-6"></th>
                        <th className="py-2 pr-4">Host</th>
                        <th className="py-2 pr-4">Service</th>
                        <th className="py-2 pr-4">Category</th>
                        <th className="py-2 pr-4">State</th>
                        <th className="py-2 pr-4">Duration / Checked</th>
                        <th className="py-2">Plugin Output</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {filteredServices.map((svc) => {
                        const rowKey = `${svc.hostName}::${svc.serviceName}`;
                        const isExpanded = expandedServiceKey === rowKey;
                        return (
                          <Fragment key={rowKey}>
                            <tr
                              onClick={() => setExpandedServiceKey(isExpanded ? null : rowKey)}
                              className="cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/40"
                            >
                              <td className="py-2 pr-2 text-slate-400">
                                {isExpanded ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                              </td>
                              <td className="py-2 pr-4 font-mono">{svc.hostName}</td>
                              <td className="py-2 pr-4 font-semibold">{svc.serviceName}</td>
                              <td className="py-2 pr-4 uppercase text-slate-500">{svc.category || 'other'}</td>
                              <td className="py-2 pr-4"><StatusBadge status={svc.status} /></td>
                              <td className="py-2 pr-4 text-slate-500">
                                <div>{formatStateDuration(svc.lastStateChange)}</div>
                                <div className="text-[11px] text-slate-400">{formatNagiosTimestamp(svc.lastCheck)}</div>
                              </td>
                              <td className="py-2 text-slate-600 dark:text-slate-300 max-w-md truncate">
                                {svc.pluginOutput || '-'}
                              </td>
                            </tr>
                            {isExpanded && (
                              <tr key={`${rowKey}::details`} className="bg-slate-50/70 dark:bg-slate-900/60">
                                <td colSpan={7} className="px-4 py-3 text-xs">
                                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-4">
                                    <div>
                                      <span className="text-slate-500">Last Check:</span>{' '}
                                      <span className="font-mono">{formatNagiosTimestamp(svc.lastCheck)}</span>
                                    </div>
                                    <div>
                                      <span className="text-slate-500">Last State Change:</span>{' '}
                                      <span className="font-mono">{formatNagiosTimestamp(svc.lastStateChange)}</span>
                                    </div>
                                    <div>
                                      <span className="text-slate-500">Acknowledged:</span>{' '}
                                      <span>{svc.isAcknowledged ? 'Yes' : 'No'}</span>
                                    </div>
                                    <div>
                                      <span className="text-slate-500">Notifications:</span>{' '}
                                      <span>{svc.notificationsEnabled ? 'Enabled' : 'Disabled'}</span>
                                    </div>
                                  </div>
                                  <div className="mt-2 font-mono text-[11px] text-slate-700 dark:text-slate-200 whitespace-pre-wrap">
                                    {svc.pluginOutput || 'No plugin output'}
                                  </div>
                                </td>
                              </tr>
                            )}
                          </Fragment>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {/* Recent Alert & Recovery Events */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-600 dark:text-slate-300">
                  Recent Alert & Recovery Events ({nagiosEvents.length})
                </h3>
                <span className="text-[11px] text-slate-500">Last 24 hours from Nagios archive</span>
              </div>
              {nagios?.eventsAvailable === false ? (
                <EmptyState
                  title="Nagios event history unavailable"
                  description="Nagios archivejson.cgi did not return alert history."
                />
              ) : nagiosEvents.length === 0 ? (
                <EmptyState
                  title="No recent alert or recovery events"
                  description="No Nagios state transitions were recorded in the last 24 hours."
                />
              ) : (
                <div className="max-h-64 overflow-auto divide-y divide-slate-100 rounded-lg border border-slate-200 dark:divide-slate-800 dark:border-slate-800">
                  {nagiosEvents.map((ev, idx) => (
                    <div key={idx} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="font-mono font-semibold text-slate-900 dark:text-white">
                            {ev.hostName}{ev.serviceName ? ` / ${ev.serviceName}` : ' (Host)'}
                          </span>
                          {ev.stateType && (
                            <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                              {ev.stateType}
                            </span>
                          )}
                        </div>
                        {ev.output && <div className="mt-0.5 truncate text-slate-500">{ev.output}</div>}
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <span className="text-[11px] text-slate-400">{formatNagiosTimestamp(ev.timestamp)}</span>
                        <StatusBadge status={ev.state} />
                        <StatusBadge status={ev.type} />
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </SectionCard>
    </div>
  );
}
