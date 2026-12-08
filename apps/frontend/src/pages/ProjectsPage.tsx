import React, { useEffect, useState } from 'react';
import { CheckCircle2, FolderGit2, Plus, Search, ShieldCheck, Trash2 } from 'lucide-react';
import { apiRequest } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { ConfirmModal } from '../components/ConfirmModal';
import { EmptyState, ErrorState, LoadingState, SectionCard } from '../components/DataStates';
import { StatusBadge } from '../components/StatusBadge';
import type { EnvironmentConfig, Project } from '../types/api';

export function ProjectsPage() {
  const { user } = useAuth();
  const { notify } = useToast();
  const canWrite = user?.role !== 'viewer';
  const canDelete = user?.role === 'admin' || user?.role === 'devops';

  const [projects, setProjects] = useState<Project[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [runtimeFilter, setRuntimeFilter] = useState('');

  // Discovery / Register form
  const [regMode, setRegMode] = useState<'config' | 'source'>('config');
  const [configPath, setConfigPath] = useState('configs/projects/fastapi-demo.yaml');
  const [sourcePath, setSourcePath] = useState('apps/fastapi-demo');
  const [projectName, setProjectName] = useState('');
  const [description, setDescription] = useState('');
  const [discovery, setDiscovery] = useState<any>(null);
  const [submitting, setSubmitting] = useState(false);

  // Selected project detail & environment editor
  const [selected, setSelected] = useState<{ project: Project; environments: EnvironmentConfig[] } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Project | null>(null);

  const loadProjects = async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams();
      if (search.trim()) qs.set('search', search.trim());
      if (runtimeFilter) qs.set('runtime', runtimeFilter);
      const res = await apiRequest<{ projects: Project[] }>(`/api/projects?${qs.toString()}`);
      setProjects(res.projects || []);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadProjects();
  }, [runtimeFilter]);

  const handleDiscover = async () => {
    try {
      const res = await apiRequest<{ discovery: any }>('/api/projects/discover', {
        method: 'POST',
        body: JSON.stringify({ sourcePath })
      });
      setDiscovery(res.discovery);
      notify('info', `Detected runtime: ${res.discovery.runtime.language} (${res.discovery.runtime.packageManager})`);
    } catch (err: any) {
      notify('error', err.message);
    }
  };

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      const payload =
        regMode === 'config'
          ? { configPath, name: projectName || undefined, description: description || undefined }
          : { sourcePath, name: projectName || undefined, description: description || undefined };
      const res = await apiRequest<{ project: Project }>('/api/projects', {
        method: 'POST',
        body: JSON.stringify(payload)
      });
      notify('success', `Project '${res.project.name}' registered.`);
      setProjectName('');
      setDescription('');
      await loadProjects();
      await openProject(res.project.id);
    } catch (err: any) {
      notify('error', err.message);
    } finally {
      setSubmitting(false);
    }
  };

  const openProject = async (id: string) => {
    try {
      const res = await apiRequest<{ project: Project; environments: EnvironmentConfig[] }>(`/api/projects/${id}`);
      setSelected({ project: res.project, environments: res.environments });
    } catch (err: any) {
      notify('error', err.message);
    }
  };

  const handleValidate = async (id: string) => {
    try {
      const res = await apiRequest<{ validation: any }>(`/api/projects/${id}/validate`, { method: 'POST' });
      if (res.validation.valid) {
        notify('success', `Configuration valid for ${res.validation.project} (${res.validation.runtime}).`);
      } else {
        notify('error', `Validation failed: ${JSON.stringify(res.validation.errors)}`);
      }
    } catch (err: any) {
      notify('error', err.message);
    }
  };

  const handleEnvSave = async (env: EnvironmentConfig, nextBaseUrl: string, nextComposeName: string, nextApproval: boolean) => {
    if (!selected) return;
    try {
      await apiRequest(`/api/projects/${selected.project.id}/environments/${env.name}`, {
        method: 'PUT',
        body: JSON.stringify({
          baseUrl: nextBaseUrl.trim() || null,
          composeProjectName: nextComposeName.trim(),
          requiresApproval: nextApproval
        })
      });
      notify('success', `Updated '${env.name}' environment configuration.`);
      await openProject(selected.project.id);
    } catch (err: any) {
      notify('error', err.message);
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    try {
      await apiRequest(`/api/projects/${deleteTarget.id}`, { method: 'DELETE' });
      notify('success', `Removed project '${deleteTarget.name}'.`);
      if (selected?.project.id === deleteTarget.id) setSelected(null);
      setDeleteTarget(null);
      await loadProjects();
    } catch (err: any) {
      notify('error', err.message);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900 dark:text-white">Projects & Discovery</h1>
        <p className="text-sm text-slate-500 dark:text-slate-400">
          Register applications from YAML config or auto-detect source runtime, Dockerfile, and Compose targets
        </p>
      </div>

      {canWrite && (
        <SectionCard title="Register Application" subtitle="Validate configuration against OpsPilot JSON schema before onboarding">
          <div className="mb-4 flex gap-2">
            <button
              type="button"
              onClick={() => setRegMode('config')}
              className={`rounded-lg px-3 py-1.5 text-xs font-medium ${
                regMode === 'config' ? 'bg-indigo-600 text-white' : 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
              }`}
            >
              From Config YAML
            </button>
            <button
              type="button"
              onClick={() => setRegMode('source')}
              className={`rounded-lg px-3 py-1.5 text-xs font-medium ${
                regMode === 'source' ? 'bg-indigo-600 text-white' : 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
              }`}
            >
              Auto-Discover from Source
            </button>
          </div>

          <form onSubmit={handleRegister} className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {regMode === 'config' ? (
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-300">Config Path (repo-relative)</label>
                <input
                  type="text"
                  required
                  value={configPath}
                  onChange={(e) => setConfigPath(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
            ) : (
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-300">Source Directory (repo-relative)</label>
                <div className="mt-1 flex gap-2">
                  <input
                    type="text"
                    required
                    value={sourcePath}
                    onChange={(e) => setSourcePath(e.target.value)}
                    className="flex-1 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                  />
                  <button
                    type="button"
                    onClick={handleDiscover}
                    className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-medium hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
                  >
                    Detect Runtime
                  </button>
                </div>
              </div>
            )}

            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300">Override Display Name (optional)</label>
              <input
                type="text"
                value={projectName}
                onChange={(e) => setProjectName(e.target.value)}
                placeholder="Optional custom name"
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
              />
            </div>

            <div className="md:col-span-2 flex flex-wrap items-center gap-3">
              <input
                type="text"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Description (optional)"
                className="flex-1 min-w-[220px] rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
              />
              <button
                type="submit"
                disabled={submitting}
                className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700 disabled:opacity-50"
              >
                <Plus className="h-4 w-4" />
                {submitting ? 'Registering...' : 'Register Project'}
              </button>
            </div>
          </form>

          {discovery && regMode === 'source' && (
            <div className="mt-4 rounded-lg border border-indigo-200 bg-indigo-50/70 p-3 text-xs dark:border-indigo-900 dark:bg-indigo-950/30">
              <div className="font-semibold text-indigo-900 dark:text-indigo-200">
                Discovered: {discovery.runtime.language} {discovery.runtime.version} ({discovery.runtime.packageManager})
              </div>
              <div className="mt-1 text-indigo-800 dark:text-indigo-300">
                Dockerfile: {discovery.detectedFiles?.dockerfile || 'none'} • Compose: {discovery.detectedFiles?.composeFile || 'none'} • Port: {discovery.detectedPort || 'default'}
              </div>
            </div>
          )}
        </SectionCard>
      )}

      {/* Registered Projects List */}
      <SectionCard
        title="Registered Applications"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-slate-400" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && loadProjects()}
                placeholder="Search..."
                className="rounded-lg border border-slate-300 bg-white pl-8 pr-3 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
              />
            </div>
            <select
              value={runtimeFilter}
              onChange={(e) => setRuntimeFilter(e.target.value)}
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
            >
              <option value="">All Runtimes</option>
              <option value="node">Node.js</option>
              <option value="python">Python</option>
              <option value="java">Java</option>
            </select>
            <button
              onClick={loadProjects}
              className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-medium hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
            >
              Filter
            </button>
          </div>
        }
      >
        {loading ? (
          <LoadingState label="Loading registered projects..." />
        ) : error ? (
          <ErrorState message={error} onRetry={loadProjects} />
        ) : projects.length === 0 ? (
          <EmptyState
            title="No projects registered"
            description="Register FastAPI Demo (configs/projects/fastapi-demo.yaml) or TaskFlow (configs/projects/taskflow.yaml) above."
          />
        ) : (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {projects.map((p) => (
              <div
                key={p.id}
                className={`rounded-xl border p-4 transition ${
                  selected?.project.id === p.id
                    ? 'border-indigo-500 bg-indigo-50/40 dark:border-indigo-500 dark:bg-indigo-950/20'
                    : 'border-slate-200 dark:border-slate-800'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2">
                      <FolderGit2 className="h-4 w-4 text-indigo-500" />
                      <h3 className="font-semibold text-slate-900 dark:text-white">{p.name}</h3>
                      <StatusBadge status={p.runtime_language} />
                    </div>
                    <p className="mt-1 font-mono text-xs text-slate-500 dark:text-slate-400">
                      {p.slug} • {p.repository}
                    </p>
                  </div>
                  <div className="flex items-center gap-1">
                    {canWrite && (
                      <button
                        onClick={() => handleValidate(p.id)}
                        title="Validate Config"
                        className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100 hover:text-emerald-600 dark:hover:bg-slate-800"
                      >
                        <ShieldCheck className="h-4 w-4" />
                      </button>
                    )}
                    {canDelete && (
                      <button
                        onClick={() => setDeleteTarget(p)}
                        title="Delete Project"
                        className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100 hover:text-rose-600 dark:hover:bg-slate-800"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    )}
                  </div>
                </div>
                <div className="mt-3 flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
                  <span>{p.build_count ?? 0} builds • {p.deployment_count ?? 0} deployments</span>
                  <button
                    onClick={() => openProject(p.id)}
                    className="font-medium text-indigo-600 hover:underline dark:text-indigo-400"
                  >
                    Configure & Inspect
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </SectionCard>

      {/* Selected Project Configuration & Environments */}
      {selected && (
        <SectionCard
          title={`${selected.project.name} — Configuration & Environments`}
          subtitle={`Config: ${selected.project.config_path} • Source: ${selected.project.source_path}`}
        >
          <div className="space-y-4">
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
              {selected.environments.map((env) => (
                <EnvironmentEditorCard
                  key={env.id}
                  env={env}
                  canEdit={user?.role === 'admin' || user?.role === 'devops'}
                  onSave={handleEnvSave}
                />
              ))}
            </div>
            <div>
              <div className="mb-1.5 text-xs font-semibold text-slate-600 dark:text-slate-300">Validated Spec (JSON)</div>
              <pre className="max-h-60 overflow-auto rounded-lg bg-slate-950 p-3 text-xs text-slate-200">
                {JSON.stringify(selected.project.config_json, null, 2)}
              </pre>
            </div>
          </div>
        </SectionCard>
      )}

      <ConfirmModal
        open={Boolean(deleteTarget)}
        title="Delete Project"
        message={`Remove '${deleteTarget?.name}' from OpsPilot? Historical metadata associated with this project will be deleted from the platform database (running containers and source files are untouched).`}
        confirmLabel="Delete Project"
        danger
        onConfirm={handleDelete}
        onCancel={() => setDeleteTarget(null)}
      />
    </div>
  );
}

function EnvironmentEditorCard({
  env,
  canEdit,
  onSave
}: {
  env: EnvironmentConfig;
  canEdit: boolean;
  onSave: (env: EnvironmentConfig, baseUrl: string, composeName: string, approval: boolean) => Promise<void>;
}) {
  const [baseUrl, setBaseUrl] = useState(env.base_url || '');
  const [composeName, setComposeName] = useState(env.compose_project_name);
  const [requiresApproval, setRequiresApproval] = useState(env.requires_approval);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setBaseUrl(env.base_url || '');
    setComposeName(env.compose_project_name);
    setRequiresApproval(env.requires_approval);
  }, [env]);

  return (
    <div className="rounded-xl border border-slate-200 p-4 text-xs dark:border-slate-800">
      <div className="mb-3 flex items-center justify-between">
        <span className="font-semibold uppercase tracking-wide text-slate-800 dark:text-slate-200">{env.name}</span>
        {env.requires_approval && <StatusBadge status="approval_gate" />}
      </div>
      <div className="space-y-2.5">
        <div>
          <label className="block text-[11px] text-slate-500">Health Base URL</label>
          <input
            type="text"
            disabled={!canEdit}
            value={baseUrl}
            onChange={(e) => setBaseUrl(e.target.value)}
            placeholder="http://127.0.0.1:8001"
            className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs disabled:opacity-60 dark:border-slate-700 dark:bg-slate-950"
          />
        </div>
        <div>
          <label className="block text-[11px] text-slate-500">Compose Project Name</label>
          <input
            type="text"
            disabled={!canEdit}
            value={composeName}
            onChange={(e) => setComposeName(e.target.value)}
            className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-mono disabled:opacity-60 dark:border-slate-700 dark:bg-slate-950"
          />
        </div>
        <label className="flex items-center gap-2 pt-1 text-slate-700 dark:text-slate-300">
          <input
            type="checkbox"
            disabled={!canEdit}
            checked={requiresApproval}
            onChange={(e) => setRequiresApproval(e.target.checked)}
          />
          Require approval before deploy/rollback
        </label>
        {canEdit && (
          <button
            type="button"
            disabled={saving}
            onClick={async () => {
              setSaving(true);
              await onSave(env, baseUrl, composeName, requiresApproval);
              setSaving(false);
            }}
            className="mt-2 inline-flex items-center gap-1 rounded-md bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-700 dark:bg-indigo-600 dark:hover:bg-indigo-700"
          >
            <CheckCircle2 className="h-3.5 w-3.5" />
            {saving ? 'Saving...' : 'Save Environment'}
          </button>
        )}
      </div>
    </div>
  );
}
