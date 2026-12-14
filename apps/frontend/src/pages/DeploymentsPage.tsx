import React, { useEffect, useState } from 'react';
import { Check, RefreshCw, Rocket, RotateCcw, X } from 'lucide-react';
import { apiRequest } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { ConfirmModal } from '../components/ConfirmModal';
import { EmptyState, ErrorState, LoadingState, SectionCard } from '../components/DataStates';
import { StatusBadge } from '../components/StatusBadge';
import type { ApprovalRecord, DeploymentRecord, JobLogEntry, Project, RollbackRecord } from '../types/api';

export function DeploymentsPage() {
  const { user } = useAuth();
  const { notify } = useToast();
  const canDeploy = user?.role !== 'viewer';
  const canApprove = user?.role === 'devops' || user?.role === 'admin';

  const [projects, setProjects] = useState<Project[]>([]);
  const [deployments, setDeployments] = useState<DeploymentRecord[]>([]);
  const [rollbacks, setRollbacks] = useState<RollbackRecord[]>([]);
  const [approvals, setApprovals] = useState<ApprovalRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [projectId, setProjectId] = useState('');
  const [environment, setEnvironment] = useState<'development' | 'staging' | 'production'>('development');
  const [tag, setTag] = useState('');
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const [rollbackTarget, setRollbackTarget] = useState<DeploymentRecord | null>(null);
  const [selectedLogs, setSelectedLogs] = useState<{ jobId: string; logs: JobLogEntry[] } | null>(null);

  const loadData = async () => {
    setLoading(true);
    setError(null);
    try {
      const [projRes, depRes, rbkRes, appRes] = await Promise.all([
        apiRequest<{ projects: Project[] }>('/api/projects?limit=100'),
        apiRequest<{ deployments: DeploymentRecord[] }>('/api/deployments?limit=30'),
        apiRequest<{ rollbacks: RollbackRecord[] }>('/api/rollbacks?limit=20'),
        apiRequest<{ approvals: ApprovalRecord[] }>('/api/approvals?status=pending&limit=20')
      ]);
      setProjects(projRes.projects || []);
      if (!projectId && projRes.projects?.length) {
        setProjectId(projRes.projects[0].id);
      }
      setDeployments(depRes.deployments || []);
      setRollbacks(rbkRes.rollbacks || []);
      setApprovals(appRes.approvals || []);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, []);

  const handleDeploy = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!projectId) return;
    setSubmitting(true);
    try {
      const res = await apiRequest<{ approvalRequired: boolean; jobId: string; deployment: DeploymentRecord }>(
        `/api/projects/${projectId}/deploy`,
        {
          method: 'POST',
          body: JSON.stringify({ tag: tag.trim(), environment, reason: reason.trim() || undefined })
        }
      );
      if (res.approvalRequired) {
        notify('info', `Production deployment ${res.deployment.release_id} queued for approval.`);
      } else {
        notify('success', `Deployment ${res.deployment.release_id} queued for ${environment}.`);
      }
      setReason('');
      await loadData();
      if (res.jobId) await viewLogs(res.jobId);
    } catch (err: any) {
      notify('error', err.message);
    } finally {
      setSubmitting(false);
    }
  };

  const confirmRollback = async () => {
    if (!rollbackTarget) return;
    try {
      const res = await apiRequest<{ approvalRequired: boolean; rollbackId: string; targetImage: string }>(
        `/api/deployments/${rollbackTarget.id}/rollback`,
        {
          method: 'POST',
          body: JSON.stringify({ reason: 'Triggered from OpsPilot Dashboard' })
        }
      );
      notify(
        res.approvalRequired ? 'info' : 'success',
        res.approvalRequired
          ? `Rollback ${res.rollbackId} awaiting approval.`
          : `Rollback ${res.rollbackId} queued to restore ${res.targetImage}.`
      );
      setRollbackTarget(null);
      await loadData();
    } catch (err: any) {
      notify('error', err.message);
    }
  };

  const handleApproval = async (id: string, action: 'approve' | 'reject') => {
    try {
      await apiRequest(`/api/approvals/${id}/${action}`, {
        method: 'POST',
        body: JSON.stringify({ note: `${action}d via dashboard` })
      });
      notify('success', `Approval request ${action}d.`);
      await loadData();
    } catch (err: any) {
      notify('error', err.message);
    }
  };

  const viewLogs = async (jobId: string) => {
    try {
      const res = await apiRequest<{ logs: JobLogEntry[] }>(`/api/jobs/${jobId}/logs?limit=200`);
      setSelectedLogs({ jobId, logs: res.logs || [] });
    } catch (err: any) {
      notify('error', err.message);
    }
  };

  if (loading && deployments.length === 0) return <LoadingState label="Loading deployments and release history..." />;
  if (error && deployments.length === 0) return <ErrorState message={error} onRetry={loadData} />;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white">Deployment & Release Management</h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Transactional Compose deployments with health verification, production approval gates, and automated rollback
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

      {/* Pending Approvals */}
      {approvals.length > 0 && (
        <SectionCard title="Pending Approval Gates" subtitle="Production deployments and destructive changes requiring DevOps/Admin sign-off">
          <div className="space-y-3">
            {approvals.map((app) => (
              <div
                key={app.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-200 bg-amber-50/70 p-3 text-sm dark:border-amber-900 dark:bg-amber-950/30"
              >
                <div>
                  <div className="font-semibold text-slate-900 dark:text-white">
                    {app.resource_type.toUpperCase()} • {app.action} ({app.environment})
                  </div>
                  <div className="text-xs text-slate-600 dark:text-slate-300">
                    {app.reason} • Requested by {app.requested_by_email || 'user'}
                  </div>
                </div>
                {canApprove && (
                  <div className="flex gap-2">
                    <button
                      onClick={() => handleApproval(app.id, 'approve')}
                      className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-700"
                    >
                      <Check className="h-3.5 w-3.5" /> Approve
                    </button>
                    <button
                      onClick={() => handleApproval(app.id, 'reject')}
                      className="inline-flex items-center gap-1 rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-rose-700"
                    >
                      <X className="h-3.5 w-3.5" /> Reject
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        </SectionCard>
      )}

      {/* Trigger Deployment */}
      {canDeploy && (
        <SectionCard title="Trigger Deployment" subtitle="Executes build & inspect -> Compose validate -> capture previous -> deploy -> health check">
          {projects.length === 0 ? (
            <EmptyState title="No projects registered" description="Register a project first before deploying." />
          ) : (
            <form onSubmit={handleDeploy} className="grid grid-cols-1 gap-3 md:grid-cols-4">
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-300">Project</label>
                <select
                  value={projectId}
                  onChange={(e) => setProjectId(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                >
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-300">Environment</label>
                <select
                  value={environment}
                  onChange={(e) => setEnvironment(e.target.value as any)}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                >
                  <option value="development">development</option>
                  <option value="staging">staging</option>
                  <option value="production">production (approval gated)</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-300">Release Tag</label>
                <input
                  type="text"
                  required
                  value={tag}
                  onChange={(e) => setTag(e.target.value)}
                  placeholder="v1.0.1"
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-mono dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <div className="flex items-end">
                <button
                  type="submit"
                  disabled={submitting}
                  className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700 disabled:opacity-50"
                >
                  <Rocket className="h-4 w-4" />
                  {submitting ? 'Deploying...' : 'Deploy Release'}
                </button>
              </div>
              <div className="md:col-span-4">
                <input
                  type="text"
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="Change reason / release note (optional)"
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
            </form>
          )}
        </SectionCard>
      )}

      {/* Release History */}
      <SectionCard title="Release & Deployment History" subtitle="Every release captures previous image references, stage, and health verification">
        {deployments.length === 0 ? (
          <EmptyState title="No deployments yet" description="Trigger a deployment above to begin tracking releases." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 text-xs uppercase text-slate-500 dark:border-slate-800 dark:text-slate-400">
                <tr>
                  <th className="py-2 pr-4">Release</th>
                  <th className="py-2 pr-4">Project / Env</th>
                  <th className="py-2 pr-4">Image</th>
                  <th className="py-2 pr-4">Stage</th>
                  <th className="py-2 pr-4">Status</th>
                  <th className="py-2">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {deployments.map((d) => (
                  <tr key={d.id}>
                    <td className="py-2.5 pr-4 font-mono text-xs">{d.release_id}</td>
                    <td className="py-2.5 pr-4">
                      <div className="font-medium">{d.project_name}</div>
                      <div className="flex items-center gap-1.5 text-xs text-slate-500">
                        <span>{d.environment_name}</span>
                        <span>•</span>
                        <span>{d.deployment_target || 'compose'}</span>
                      </div>
                    </td>
                    <td className="py-2.5 pr-4 font-mono text-xs">
                      <div>{d.image_reference}</div>
                      {d.previous_image_reference && (
                        <div className="text-[11px] text-slate-400">prev: {d.previous_image_reference}</div>
                      )}
                    </td>
                    <td className="py-2.5 pr-4 text-xs">{d.stage}</td>
                    <td className="py-2.5 pr-4">
                      <StatusBadge status={d.status} />
                    </td>
                    <td className="py-2.5">
                      <div className="flex items-center gap-3 text-xs">
                        {d.job_id && (
                          <button onClick={() => viewLogs(d.job_id!)} className="text-indigo-600 hover:underline dark:text-indigo-400">
                            Logs
                          </button>
                        )}
                        {canDeploy && d.previous_image_reference && (
                          <button
                            onClick={() => setRollbackTarget(d)}
                            className="inline-flex items-center gap-1 font-medium text-rose-600 hover:underline dark:text-rose-400"
                          >
                            <RotateCcw className="h-3 w-3" /> Rollback
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </SectionCard>

      {selectedLogs && (
        <SectionCard title={`Deployment Job Logs (${selectedLogs.jobId.slice(0, 8)}...)`}>
          <div className="max-h-60 overflow-auto rounded-lg bg-slate-950 p-3 font-mono text-xs text-slate-200 space-y-1">
            {selectedLogs.logs.map((entry) => (
              <div key={entry.id}>
                <span className="text-slate-500">[{new Date(entry.created_at).toLocaleTimeString()}]</span>{' '}
                <span className={entry.level === 'error' ? 'text-rose-400' : entry.level === 'warn' ? 'text-amber-400' : 'text-emerald-400'}>
                  [{entry.source}]
                </span>{' '}
                {entry.message}
              </div>
            ))}
          </div>
        </SectionCard>
      )}

      {/* Rollback History */}
      <SectionCard title="Rollback History" subtitle="Automatic and manual rollbacks with post-restore health verification">
        {rollbacks.length === 0 ? (
          <EmptyState title="No rollbacks recorded" description="Rollbacks triggered by failed health checks or manual operators appear here." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 uppercase text-slate-500 dark:border-slate-800">
                <tr>
                  <th className="py-2 pr-4">Rollback ID</th>
                  <th className="py-2 pr-4">Project / Env</th>
                  <th className="py-2 pr-4">Target Image</th>
                  <th className="py-2 pr-4">Outcome</th>
                  <th className="py-2">Timestamp</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {rollbacks.map((r) => (
                  <tr key={r.id}>
                    <td className="py-2 pr-4 font-mono">{r.rollback_id}</td>
                    <td className="py-2 pr-4">{r.project_name} ({r.environment_name})</td>
                    <td className="py-2 pr-4 font-mono">{r.target_image_reference || '-'}</td>
                    <td className="py-2 pr-4">
                      <StatusBadge status={r.outcome} />
                    </td>
                    <td className="py-2 text-slate-500">{new Date(r.created_at).toLocaleString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </SectionCard>

      <ConfirmModal
        open={Boolean(rollbackTarget)}
        title="Confirm Deployment Rollback"
        message={`Restore '${rollbackTarget?.previous_image_reference}' for ${rollbackTarget?.project_name} (${rollbackTarget?.environment_name})? Health checks will verify the restored service.`}
        confirmLabel="Trigger Rollback"
        danger
        onConfirm={confirmRollback}
        onCancel={() => setRollbackTarget(null)}
      />
    </div>
  );
}
