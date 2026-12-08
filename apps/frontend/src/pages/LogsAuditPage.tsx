import { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { apiRequest } from '../api/client';
import { EmptyState, ErrorState, LoadingState, SectionCard } from '../components/DataStates';
import { StatusBadge } from '../components/StatusBadge';
import type { AuditLogEntry, JobLogEntry } from '../types/api';

export function LogsAuditPage() {
  const [tab, setTab] = useState<'logs' | 'audit'>('logs');
  const [logs, setLogs] = useState<JobLogEntry[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>([]);
  const [levelFilter, setLevelFilter] = useState('');
  const [actionFilter, setActionFilter] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadData = async () => {
    setLoading(true);
    setError(null);
    try {
      const logQs = new URLSearchParams({ limit: '100' });
      if (levelFilter) logQs.set('level', levelFilter);
      const auditQs = new URLSearchParams({ limit: '100' });
      if (actionFilter.trim()) auditQs.set('action', actionFilter.trim());

      const [logRes, auditRes] = await Promise.all([
        apiRequest<{ logs: JobLogEntry[] }>(`/api/logs?${logQs.toString()}`),
        apiRequest<{ auditLogs: AuditLogEntry[] }>(`/api/audit?${auditQs.toString()}`)
      ]);
      setLogs(logRes.logs || []);
      setAuditLogs(auditRes.auditLogs || []);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, [levelFilter]);

  if (loading && logs.length === 0 && auditLogs.length === 0) return <LoadingState label="Loading platform logs and audit trail..." />;
  if (error) return <ErrorState message={error} onRetry={loadData} />;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white">Logs & Audit Trail</h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Redacted build, deployment, and infrastructure worker logs alongside immutable security audit events
          </p>
        </div>
        <button
          onClick={loadData}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium dark:border-slate-700 dark:bg-slate-900"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          Refresh
        </button>
      </div>

      <div className="flex gap-2">
        <button
          onClick={() => setTab('logs')}
          className={`rounded-lg px-4 py-2 text-xs font-semibold ${
            tab === 'logs' ? 'bg-indigo-600 text-white' : 'bg-white text-slate-700 border border-slate-200 dark:bg-slate-900 dark:border-slate-800 dark:text-slate-300'
          }`}
        >
          Execution Logs ({logs.length})
        </button>
        <button
          onClick={() => setTab('audit')}
          className={`rounded-lg px-4 py-2 text-xs font-semibold ${
            tab === 'audit' ? 'bg-indigo-600 text-white' : 'bg-white text-slate-700 border border-slate-200 dark:bg-slate-900 dark:border-slate-800 dark:text-slate-300'
          }`}
        >
          Audit Events ({auditLogs.length})
        </button>
      </div>

      {tab === 'logs' ? (
        <SectionCard
          title="Job Execution Logs"
          actions={
            <select
              value={levelFilter}
              onChange={(e) => setLevelFilter(e.target.value)}
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
            >
              <option value="">All Levels</option>
              <option value="info">info</option>
              <option value="warn">warn</option>
              <option value="error">error</option>
            </select>
          }
        >
          {logs.length === 0 ? (
            <EmptyState title="No logs found" description="Trigger builds, deployments, or infrastructure jobs to generate logs." />
          ) : (
            <div className="max-h-[32rem] overflow-auto rounded-lg bg-slate-950 p-4 font-mono text-xs text-slate-200 space-y-1.5">
              {logs.map((l) => (
                <div key={l.id} className="leading-relaxed">
                  <span className="text-slate-500">{new Date(l.created_at).toLocaleString()}</span>{' '}
                  <span className={l.level === 'error' ? 'text-rose-400' : l.level === 'warn' ? 'text-amber-400' : 'text-emerald-400'}>
                    [{l.level.toUpperCase()}]
                  </span>{' '}
                  <span className="text-indigo-400">[{l.job_type || l.source}]</span> {l.message}
                </div>
              ))}
            </div>
          )}
        </SectionCard>
      ) : (
        <SectionCard
          title="Security & Operations Audit Events"
          actions={
            <div className="flex gap-2">
              <input
                type="text"
                value={actionFilter}
                onChange={(e) => setActionFilter(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && loadData()}
                placeholder="Filter action..."
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
              />
              <button onClick={loadData} className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs dark:border-slate-700">
                Apply
              </button>
            </div>
          }
        >
          {auditLogs.length === 0 ? (
            <EmptyState title="No audit events found" description="Authentication and resource mutations are recorded here." />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 uppercase text-slate-500 dark:border-slate-800">
                  <tr>
                    <th className="py-2 pr-4">Timestamp</th>
                    <th className="py-2 pr-4">Actor</th>
                    <th className="py-2 pr-4">Action</th>
                    <th className="py-2 pr-4">Resource</th>
                    <th className="py-2">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {auditLogs.map((a) => (
                    <tr key={a.id}>
                      <td className="py-2 pr-4 text-slate-500">{new Date(a.created_at).toLocaleString()}</td>
                      <td className="py-2 pr-4">{a.user_email || 'anonymous'}</td>
                      <td className="py-2 pr-4 font-mono font-medium">{a.action}</td>
                      <td className="py-2 pr-4 font-mono text-slate-500">
                        {a.resource_type}
                        {a.resource_id ? `:${a.resource_id.slice(0, 8)}` : ''}
                      </td>
                      <td className="py-2"><StatusBadge status={a.status} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </SectionCard>
      )}
    </div>
  );
}
