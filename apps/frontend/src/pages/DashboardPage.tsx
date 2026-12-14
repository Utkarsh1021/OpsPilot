import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Activity, AlertTriangle, CheckCircle2, FolderGit2, RefreshCw, Rocket } from 'lucide-react';
import { apiRequest } from '../api/client';
import { EmptyState, ErrorState, LoadingState, SectionCard } from '../components/DataStates';
import { StatusBadge } from '../components/StatusBadge';
import { GaugeBar } from '../components/MetricsChart';

export function DashboardPage() {
  const [data, setData] = useState<any>(null);
  const [selectedProjectId, setSelectedProjectId] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = async (projectId = selectedProjectId) => {
    setLoading(true);
    setError(null);
    try {
      const qs = projectId ? `?projectId=${encodeURIComponent(projectId)}` : '';
      const res = await apiRequest(`/api/monitoring/overview${qs}`);
      setData(res);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load(selectedProjectId);
  }, [selectedProjectId]);

  if (loading && !data) return <LoadingState label="Loading platform overview..." />;
  if (error && !data) return <ErrorState message={error} onRetry={() => load()} />;

  const summary = data?.summary || {};
  const monitoring = data?.monitoring || {};
  const host = monitoring.host || {};
  const integrations = monitoring.integrations || {};
  const projectsList: Array<{ id: string; name: string; slug: string; deployment_target?: string }> = data?.projects || [];

  const cards = [
    {
      label: 'Total Projects',
      value: summary.totalProjects ?? 0,
      icon: FolderGit2,
      tone: 'text-indigo-600 dark:text-indigo-400'
    },
    {
      label: 'Active Deployments',
      value: summary.deployments?.active ?? 0,
      icon: Rocket,
      tone: 'text-amber-600 dark:text-amber-400'
    },
    {
      label: 'Successful Builds',
      value: summary.builds?.succeeded ?? 0,
      icon: CheckCircle2,
      tone: 'text-emerald-600 dark:text-emerald-400'
    },
    {
      label: 'Failed Builds',
      value: summary.builds?.failed ?? 0,
      icon: AlertTriangle,
      tone: 'text-rose-600 dark:text-rose-400'
    }
  ];

  const infraStatuses: Array<{ name: string; status: string; detail?: string }> = Array.isArray(monitoring.integrationStatuses)
    ? monitoring.integrationStatuses.map((item: any) => ({
        name: item.name,
        status: item.status,
        detail: item.detail
      }))
    : [
        {
          name: 'Background Worker',
          status: integrations.worker?.available ? 'online' : 'offline',
          detail: integrations.worker?.available
            ? `${integrations.worker.workerId || 'worker'}${integrations.worker.lastHeartbeatAt ? ` • ${new Date(integrations.worker.lastHeartbeatAt).toLocaleTimeString()}` : ''}`
            : (integrations.worker?.error || 'No heartbeat recorded')
        },
        { name: 'Docker Engine', status: integrations.docker?.available ? 'connected' : 'unavailable', detail: integrations.docker?.serverVersion || integrations.docker?.error || 'Unavailable' },
        { name: 'Kubernetes', status: integrations.kubernetes?.available ? 'connected' : 'not_required', detail: integrations.kubernetes?.available ? `${integrations.kubernetes.pods} pods` : integrations.kubernetes?.error },
        { name: 'Jenkins CI/CD', status: integrations.jenkins?.available && integrations.jenkins?.authenticated ? 'connected' : 'not_required', detail: integrations.jenkins?.error || `${integrations.jenkins?.jobCount || 0} jobs` },
        { name: 'Prometheus', status: integrations.prometheus?.available ? 'connected' : 'unavailable', detail: integrations.prometheus?.available ? `${integrations.prometheus.healthyTargets}/${integrations.prometheus.activeTargetCount} targets up` : integrations.prometheus?.error },
        { name: 'Grafana', status: integrations.grafana?.available ? 'connected' : 'unavailable', detail: integrations.grafana?.version || integrations.grafana?.error },
        { name: 'Nagios Core', status: integrations.nagios?.available && integrations.nagios?.authenticated ? 'connected' : 'not_configured', detail: integrations.nagios?.message || integrations.nagios?.error }
      ];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white">Platform Overview</h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Live control plane metrics, release state, and connected infrastructure status
          </p>
        </div>
        <button
          onClick={() => load()}
          className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          Refresh
        </button>
      </div>

      {/* Stat Cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {cards.map(({ label, value, icon: Icon, tone }) => (
          <div
            key={label}
            className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs dark:border-slate-800 dark:bg-slate-900"
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-slate-500 dark:text-slate-400">{label}</span>
              <Icon className={`h-4 w-4 ${tone}`} />
            </div>
            <div className="mt-2 text-3xl font-bold text-slate-900 dark:text-white">{value}</div>
          </div>
        ))}
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {/* Infrastructure & Tool Status */}
        <SectionCard
          title="Infrastructure & Monitoring Status"
          subtitle="Dynamic status evaluated from project requirements and live connectivity"
          actions={
            <div className="flex items-center gap-2">
              {projectsList.length > 0 && (
                <select
                  aria-label="Scope integrations by project"
                  value={selectedProjectId}
                  onChange={(e) => setSelectedProjectId(e.target.value)}
                  className="rounded-md border border-slate-300 bg-white px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-950"
                >
                  <option value="">All Projects</option>
                  {projectsList.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({p.deployment_target || 'compose'})
                    </option>
                  ))}
                </select>
              )}
              <Link to="/settings" className="text-xs font-medium text-indigo-600 hover:underline dark:text-indigo-400">
                View Integrations
              </Link>
            </div>
          }
        >
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {infraStatuses.map((item) => (
              <div key={item.name} className="flex items-center justify-between py-2.5 text-sm">
                <div>
                  <div className="font-medium text-slate-800 dark:text-slate-200">{item.name}</div>
                  {item.detail && <div className="text-xs text-slate-500 dark:text-slate-400">{item.detail}</div>}
                </div>
                <StatusBadge status={item.status} />
              </div>
            ))}
          </div>
        </SectionCard>

        {/* Host Resource Utilization */}
        <SectionCard
          title="Host Telemetry"
          subtitle={host.hostname ? `${host.hostname} (${host.platform}/${host.arch})` : 'System resources'}
          actions={<Activity className="h-4 w-4 text-slate-400" />}
        >
          <div className="space-y-4">
            <GaugeBar
              label="CPU Load Estimate"
              percent={host.cpu?.estimatedUtilizationPercent ?? 0}
              detail={`${host.cpu?.cores ?? 0} cores • load ${host.cpu?.loadAvg1m ?? 0}`}
              color="indigo"
            />
            <GaugeBar
              label="Memory Usage"
              percent={host.memory?.usedPercent ?? 0}
              detail={`${host.memory?.usedPercent ?? 0}% (${Math.round((host.memory?.usedBytes ?? 0) / 1024 / 1024 / 1024 * 10) / 10} GB used)`}
              color="emerald"
            />
            {host.disk && (
              <GaugeBar
                label={`Disk (${host.disk.mount})`}
                percent={host.disk.usedPercent ?? 0}
                detail={`${host.disk.usedPercent}% used`}
                color="amber"
              />
            )}
            <div className="grid grid-cols-3 gap-2 pt-2 text-center text-xs">
              <div className="rounded-lg bg-slate-50 p-2 dark:bg-slate-800/60">
                <div className="text-slate-500 dark:text-slate-400">Deploy Success</div>
                <div className="font-semibold text-emerald-600 dark:text-emerald-400">{summary.deployments?.succeeded ?? 0}</div>
              </div>
              <div className="rounded-lg bg-slate-50 p-2 dark:bg-slate-800/60">
                <div className="text-slate-500 dark:text-slate-400">Rolled Back</div>
                <div className="font-semibold text-indigo-600 dark:text-indigo-400">{summary.deployments?.rolled_back ?? 0}</div>
              </div>
              <div className="rounded-lg bg-slate-50 p-2 dark:bg-slate-800/60">
                <div className="text-slate-500 dark:text-slate-400">Deploy Failed</div>
                <div className="font-semibold text-rose-600 dark:text-rose-400">{summary.deployments?.failed ?? 0}</div>
              </div>
            </div>
          </div>
        </SectionCard>
      </div>

      {/* Recent Activity */}
      <SectionCard
        title="Recent Platform Activity"
        subtitle="Latest queued, running, and completed background jobs"
        actions={
          <Link to="/logs" className="text-xs font-medium text-indigo-600 hover:underline dark:text-indigo-400">
            View All Logs
          </Link>
        }
      >
        {!summary.recentActivity || summary.recentActivity.length === 0 ? (
          <EmptyState
            title="No background jobs recorded yet"
            description="Register a project and trigger a build, deployment, or infrastructure run to see live activity."
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 text-xs uppercase text-slate-500 dark:border-slate-800 dark:text-slate-400">
                <tr>
                  <th className="py-2 pr-4">Job Type</th>
                  <th className="py-2 pr-4">Project</th>
                  <th className="py-2 pr-4">Status</th>
                  <th className="py-2">Created</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {summary.recentActivity.map((job: any) => (
                  <tr key={job.id}>
                    <td className="py-2.5 pr-4 font-mono text-xs">{job.type}</td>
                    <td className="py-2.5 pr-4">{job.project_name || job.project_slug || 'platform'}</td>
                    <td className="py-2.5 pr-4">
                      <StatusBadge status={job.status} />
                    </td>
                    <td className="py-2.5 text-xs text-slate-500 dark:text-slate-400">
                      {new Date(job.created_at).toLocaleString()}
                    </td>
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
