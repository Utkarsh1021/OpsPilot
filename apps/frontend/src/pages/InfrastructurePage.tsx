import React, { useEffect, useState } from 'react';
import { Play, RefreshCw, Server } from 'lucide-react';
import { apiRequest } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { ConfirmModal } from '../components/ConfirmModal';
import { EmptyState, ErrorState, LoadingState, SectionCard } from '../components/DataStates';
import { StatusBadge } from '../components/StatusBadge';
import type { InfrastructureRun } from '../types/api';

const PROVIDER_ACTIONS: Record<string, string[]> = {
  terraform: ['validate', 'plan', 'output', 'apply', 'destroy'],
  ansible: ['syntax-check', 'execute'],
  puppet: ['validate', 'noop', 'apply'],
  helm: ['status', 'install', 'upgrade', 'rollback'],
  jenkins: ['trigger']
};

export function InfrastructurePage() {
  const { user } = useAuth();
  const { notify } = useToast();
  const canRun = user?.role !== 'viewer';

  const [data, setData] = useState<{ runs: InfrastructureRun[]; inventory: any } | null>(null);
  const [jenkins, setJenkins] = useState<any>(null);
  const [jenkinsLog, setJenkinsLog] = useState<{ jobName: string; log: string } | null>(null);
  const [jenkinsStages, setJenkinsStages] = useState<{ jobName: string; stages: any[] } | null>(null);
  const [jenkinsBuildStatus, setJenkinsBuildStatus] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [provider, setProvider] = useState('terraform');
  const [action, setAction] = useState('plan');
  const [environment, setEnvironment] = useState<'development' | 'staging' | 'production'>('development');
  const [target, setTarget] = useState('infrastructure/terraform/docker-lab');
  const [reason, setReason] = useState('');
  const [confirmDestroy, setConfirmDestroy] = useState(false);

  const loadData = async () => {
    setLoading(true);
    setError(null);
    try {
      const [infraRes, jenkinsRes] = await Promise.all([
        apiRequest<{ runs: InfrastructureRun[]; inventory: any }>('/api/infrastructure?limit=25'),
        apiRequest<{ jenkins: any }>('/api/jenkins/jobs')
      ]);
      setData({ runs: infraRes.runs || [], inventory: infraRes.inventory || {} });
      setJenkins(jenkinsRes.jenkins);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, []);

  const handleProviderChange = (next: string) => {
    setProvider(next);
    const actions = PROVIDER_ACTIONS[next] || [];
    setAction(actions[0] || '');
    if (next === 'terraform') setTarget('infrastructure/terraform/docker-lab');
    else if (next === 'ansible') setTarget('infrastructure/ansible/playbooks/setup.yml');
    else if (next === 'puppet') setTarget('infrastructure/puppet/manifests/site.pp');
    else if (next === 'helm') setTarget('opspilot');
    else if (next === 'jenkins') setTarget(jenkins?.jobs?.[0]?.name || 'OpsPilot-CI-CD');
  };

  const executeProvision = async () => {
    try {
      const res = await apiRequest<{ approvalRequired: boolean; run: InfrastructureRun }>('/api/infrastructure/provision', {
        method: 'POST',
        body: JSON.stringify({
          provider,
          action,
          environment,
          target: target.trim() || undefined,
          reason: reason.trim() || undefined
        })
      });
      notify(
        res.approvalRequired ? 'info' : 'success',
        res.approvalRequired
          ? `${provider}:${action} queued for approval.`
          : `${provider}:${action} queued for worker execution.`
      );
      setReason('');
      setConfirmDestroy(false);
      await loadData();
    } catch (err: any) {
      notify('error', err.message);
      setConfirmDestroy(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (action === 'destroy' || action === 'apply' || action === 'execute' || action === 'install' || action === 'upgrade' || action === 'rollback') {
      setConfirmDestroy(true);
      return;
    }
    executeProvision();
  };

  const loadJenkinsLog = async (jobName: string) => {
    try {
      const res = await apiRequest<{ jobName: string; log: string }>(`/api/jenkins/jobs/${encodeURIComponent(jobName)}/logs`);
      setJenkinsLog({ jobName: res.jobName, log: res.log });
    } catch (err: any) {
      notify('error', err.message);
    }
  };

  const loadJenkinsStages = async (jobName: string) => {
    try {
      const res = await apiRequest<{ available: boolean; jobName: string; stages: any[]; error?: string }>(
        `/api/jenkins/jobs/${encodeURIComponent(jobName)}/stages`
      );
      if (!res.available) {
        notify('info', res.error || 'Pipeline stages not available for this job.');
      }
      setJenkinsStages({ jobName: res.jobName, stages: res.stages || [] });
    } catch (err: any) {
      notify('error', err.message);
    }
  };

  const loadJenkinsBuildStatus = async (jobName: string) => {
    try {
      const res = await apiRequest<{ build: any }>(`/api/jenkins/jobs/${encodeURIComponent(jobName)}/status`);
      setJenkinsBuildStatus(res.build);
    } catch (err: any) {
      notify('error', err.message);
    }
  };

  if (loading && !data) return <LoadingState label="Loading infrastructure inventory and runs..." />;
  if (error && !data) return <ErrorState message={error} onRetry={loadData} />;

  const inv = data?.inventory || {};

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white">Infrastructure Automation</h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Allowlisted Terraform, Ansible, Puppet, Docker, and Jenkins operations via background worker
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

      {canRun && (
        <SectionCard title="Run Infrastructure Operation" subtitle="Mutating actions (apply, destroy, execute) require approval">
          <form onSubmit={handleSubmit} className="grid grid-cols-1 gap-3 md:grid-cols-4">
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300">Provider</label>
              <select
                value={provider}
                onChange={(e) => handleProviderChange(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
              >
                <option value="terraform">Terraform</option>
                <option value="ansible">Ansible</option>
                <option value="puppet">Puppet</option>
                <option value="helm">Helm</option>
                <option value="jenkins">Jenkins</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300">Action</label>
              <select
                value={action}
                onChange={(e) => setAction(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
              >
                {(PROVIDER_ACTIONS[provider] || []).map((act) => (
                  <option key={act} value={act}>
                    {act}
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
                <option value="production">production</option>
              </select>
            </div>
            <div className="flex items-end">
              <button
                type="submit"
                className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700"
              >
                <Play className="h-4 w-4" />
                Execute Action
              </button>
            </div>
            <div className="md:col-span-2">
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300">Target Path / Job Name</label>
              <input
                type="text"
                value={target}
                onChange={(e) => setTarget(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-mono dark:border-slate-700 dark:bg-slate-950"
              />
            </div>
            <div className="md:col-span-2">
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300">Reason (optional)</label>
              <input
                type="text"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="Change justification"
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
              />
            </div>
          </form>
        </SectionCard>
      )}

      {/* Discovered Repository Assets */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        <SectionCard title="Terraform Workspaces">
          {(inv.terraformWorkspaces || []).map((w: any) => (
            <div key={w.path} className="flex items-center justify-between text-xs py-1">
              <span className="font-mono">{w.path}</span>
              <StatusBadge status={w.initialized ? 'active' : 'pending'} />
            </div>
          ))}
        </SectionCard>
        <SectionCard title="Ansible Playbooks, Roles & Inventories">
          <div className="space-y-1 text-xs font-mono">
            {(inv.ansible?.playbooks || []).map((pb: string) => (
              <div key={pb} className="truncate text-slate-600 dark:text-slate-300">{pb}</div>
            ))}
            {(inv.ansible?.inventories || []).map((invFile: string) => (
              <div key={invFile} className="truncate text-indigo-600 dark:text-indigo-400">{invFile}</div>
            ))}
          </div>
        </SectionCard>
        <SectionCard title="Puppet Manifests">
          <div className="space-y-1 text-xs font-mono">
            {(inv.puppet?.manifests || []).map((m: string) => (
              <div key={m} className="truncate text-slate-600 dark:text-slate-300">{m}</div>
            ))}
          </div>
        </SectionCard>
      </div>

      {/* Jenkins Live Status */}
      <SectionCard
        title="Jenkins CI/CD Integration"
        subtitle={jenkins?.url ? `Endpoint: ${jenkins.url}` : undefined}
        actions={
          <StatusBadge
            status={
              jenkins?.available
                ? (jenkins.authenticated ? 'connected' : 'not_configured')
                : (jenkins?.configured === false ? 'not_configured' : 'unavailable')
            }
          />
        }
      >
        {jenkins?.error && <p className="mb-2 text-xs text-amber-600 dark:text-amber-400">{jenkins.error}</p>}
        <div className="mb-3 flex flex-wrap items-center gap-2 text-xs">
          <span className="text-slate-500">Known Pipelines:</span>
          {['OpsPilot-CI-CD', 'OpsPilot-Feature-Validation'].map((pipelineName) => (
            <button
              key={pipelineName}
              type="button"
              onClick={() => {
                setProvider('jenkins');
                setAction('trigger');
                setTarget(pipelineName);
              }}
              className="rounded-md border border-slate-300 px-2 py-0.5 font-mono text-[11px] hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
            >
              {pipelineName}
            </button>
          ))}
        </div>
        {jenkins?.jobs?.length > 0 ? (
          <div className="space-y-2">
            {jenkins.jobs.map((j: any) => (
              <div key={j.name} className="flex items-center justify-between rounded-lg border border-slate-200 p-2.5 text-xs dark:border-slate-800">
                <span className="font-semibold">{j.name}</span>
                <div className="flex items-center gap-3">
                  <StatusBadge status={j.lastBuild?.result || j.color} />
                  <button onClick={() => loadJenkinsBuildStatus(j.name)} className="text-indigo-600 hover:underline dark:text-indigo-400">
                    Build Status
                  </button>
                  <button onClick={() => loadJenkinsStages(j.name)} className="text-indigo-600 hover:underline dark:text-indigo-400">
                    Stages
                  </button>
                  <button onClick={() => loadJenkinsLog(j.name)} className="text-indigo-600 hover:underline dark:text-indigo-400">
                    Console Log
                  </button>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="text-xs text-slate-500">No Jenkins jobs listed (configure JENKINS_USER & JENKINS_API_TOKEN for authenticated API queries).</div>
        )}
        {jenkinsBuildStatus && (
          <div className="mt-3 flex flex-wrap items-center gap-3 rounded-lg border border-slate-200 p-2.5 text-xs dark:border-slate-800">
            <span className="font-semibold">{jenkinsBuildStatus.jobName} #{jenkinsBuildStatus.buildNumber}</span>
            <StatusBadge status={jenkinsBuildStatus.result || (jenkinsBuildStatus.building ? 'in_progress' : 'unknown')} />
            {jenkinsBuildStatus.duration != null && (
              <span className="text-slate-500">{Math.round(jenkinsBuildStatus.duration / 1000)}s</span>
            )}
          </div>
        )}
        {jenkinsStages && jenkinsStages.stages.length > 0 && (
          <div className="mt-3 flex flex-wrap gap-2">
            {jenkinsStages.stages.map((st: any) => (
              <div key={st.id} className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs dark:border-slate-800">
                <span className="font-medium mr-2">{st.name}</span>
                <StatusBadge status={st.status} />
              </div>
            ))}
          </div>
        )}
        {jenkinsLog && (
          <pre className="mt-3 max-h-56 overflow-auto rounded-lg bg-slate-950 p-3 text-xs text-slate-200">
            {jenkinsLog.log}
          </pre>
        )}
      </SectionCard>

      {/* Worker CLI Toolchain */}
      {inv.toolchain && Object.keys(inv.toolchain).length > 0 && (
        <SectionCard title="Worker Infrastructure Toolchain" subtitle="CLI tools detected in the active background worker container">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6 text-xs">
            {Object.entries(inv.toolchain).map(([tool, info]: [string, any]) => (
              <div key={tool} className="rounded-lg border border-slate-200 p-2.5 dark:border-slate-800">
                <div className="flex items-center justify-between gap-1">
                  <span className="font-semibold uppercase">{tool}</span>
                  <StatusBadge status={info?.installed ? 'ready' : 'not_installed'} />
                </div>
                <div className="mt-1 truncate font-mono text-[11px] text-slate-500">
                  {info?.version || info?.error || 'unavailable'}
                </div>
              </div>
            ))}
          </div>
        </SectionCard>
      )}

      {/* Running Docker Containers */}
      <SectionCard
        title="Docker Runtime Containers"
        subtitle={`Server: ${inv.docker?.serverVersion || 'unavailable'}${inv.worker && !inv.worker.available ? ' (worker offline)' : ''}`}
        actions={<Server className="h-4 w-4 text-slate-400" />}
      >
        {!inv.docker?.containers?.length ? (
          <EmptyState title="No running containers reported" description={inv.docker?.error || 'Docker daemon returned 0 running containers.'} />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 uppercase text-slate-500 dark:border-slate-800">
                <tr>
                  <th className="py-2 pr-4">Name</th>
                  <th className="py-2 pr-4">Image</th>
                  <th className="py-2 pr-4">State</th>
                  <th className="py-2">Ports</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800 font-mono">
                {inv.docker.containers.map((c: any) => (
                  <tr key={c.id}>
                    <td className="py-2 pr-4">{c.name}</td>
                    <td className="py-2 pr-4">{c.image}</td>
                    <td className="py-2 pr-4"><StatusBadge status={c.state} /></td>
                    <td className="py-2 text-slate-500">{c.ports || '-'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </SectionCard>

      {/* Execution History */}
      <SectionCard title="Infrastructure Execution Runs">
        {!data?.runs?.length ? (
          <EmptyState title="No infrastructure runs yet" description="Run a Terraform plan, Ansible syntax check, or Puppet validation above." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 uppercase text-slate-500 dark:border-slate-800">
                <tr>
                  <th className="py-2 pr-4">Provider</th>
                  <th className="py-2 pr-4">Action</th>
                  <th className="py-2 pr-4">Target</th>
                  <th className="py-2 pr-4">Status</th>
                  <th className="py-2">Created</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {data.runs.map((r) => (
                  <tr key={r.id}>
                    <td className="py-2 pr-4 font-semibold">{r.provider}</td>
                    <td className="py-2 pr-4 font-mono">{r.action}</td>
                    <td className="py-2 pr-4 font-mono text-slate-500">{r.target || '-'}</td>
                    <td className="py-2 pr-4"><StatusBadge status={r.status} /></td>
                    <td className="py-2 text-slate-500">{new Date(r.created_at).toLocaleString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </SectionCard>

      <ConfirmModal
        open={confirmDestroy}
        title="Confirm Infrastructure Mutation"
        message={`Queue '${provider}:${action}' against '${target}' in '${environment}'? This creates an approval request before execution.`}
        confirmLabel="Queue Operation"
        danger={action === 'destroy'}
        onConfirm={executeProvision}
        onCancel={() => setConfirmDestroy(false)}
      />
    </div>
  );
}
