import React, { useEffect, useMemo, useState } from 'react';
import { CheckCircle2, FolderGit2, GitBranch, Plus, Search, ShieldCheck, Trash2, Upload } from 'lucide-react';
import { apiRequest } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { ConfirmModal } from '../components/ConfirmModal';
import { EmptyState, ErrorState, LoadingState, SectionCard } from '../components/DataStates';
import { StatusBadge } from '../components/StatusBadge';
import type { EnvironmentConfig, Project } from '../types/api';

type RegistrationMode = 'github' | 'files' | 'source' | 'config';

interface ImportedFileItem {
  path: string;
  contentBase64: string;
  size: number;
}

const SKIPPED_IMPORT_DIRS = new Set(['.git', 'node_modules', '__pycache__', '.venv', 'venv', 'dist', '.next']);

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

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

  // Discovery / Register / Import form
  const [regMode, setRegMode] = useState<RegistrationMode>('github');
  const [configPath, setConfigPath] = useState('configs/projects/fastapi-demo.yaml');
  const [sourcePath, setSourcePath] = useState('apps/fastapi-demo');
  const [githubUrl, setGithubUrl] = useState('');
  const [githubBranch, setGithubBranch] = useState('');
  const [githubSubdir, setGithubSubdir] = useState('');
  const [importedFiles, setImportedFiles] = useState<ImportedFileItem[]>([]);
  const [projectSlug, setProjectSlug] = useState('');
  const [projectName, setProjectName] = useState('');
  const [description, setDescription] = useState('');
  const [discovery, setDiscovery] = useState<any>(null);
  const [importErrorDetails, setImportErrorDetails] = useState<string[]>([]);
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

  const importPreflight = useMemo(() => {
    const names = importedFiles.map((f) => f.path);
    const hasFileNamed = (target: string) => names.some((p) => p === target || p.endsWith(`/${target}`));
    const hasPkgJson = hasFileNamed('package.json');
    const hasNpm = hasPkgJson && hasFileNamed('package-lock.json');
    const hasPnpm = hasPkgJson && hasFileNamed('pnpm-lock.yaml');
    const hasYarn = hasPkgJson && hasFileNamed('yarn.lock');
    const hasPythonPip = hasFileNamed('requirements.txt') || hasFileNamed('pyproject.toml');
    const hasPoetry = hasFileNamed('poetry.lock');
    const hasUv = hasFileNamed('uv.lock');
    const hasMaven = hasFileNamed('pom.xml');
    const hasGradle = hasFileNamed('build.gradle') || hasFileNamed('build.gradle.kts');
    const hasTs = hasFileNamed('tsconfig.json');
    const hasDockerfile = names.some((p) => /(^|\/)Dockerfile(\.|$)/i.test(p));
    const hasCompose = names.some((p) => /(^|\/)(docker-compose|compose)\.ya?ml$/i.test(p));
    const hasK8s = names.some((p) => /(^|\/)(k8s|kubernetes|manifests|deploy\/k8s)\//i.test(p));
    const hasAnsible =
      names.some((p) => /(^|\/)(ansible\/)?(playbook|deploy)\.ya?ml$/i.test(p)) &&
      names.some((p) => /(^|\/)(ansible\/)?roles\/[^/]+\//i.test(p));

    let runtimeLabel = 'Not detected';
    if (hasNpm) runtimeLabel = hasTs ? 'Node.js / TypeScript (npm)' : 'Node.js (npm)';
    else if (hasPnpm) runtimeLabel = hasTs ? 'Node.js / TypeScript (pnpm)' : 'Node.js (pnpm)';
    else if (hasYarn) runtimeLabel = hasTs ? 'Node.js / TypeScript (yarn)' : 'Node.js (yarn)';
    else if (hasPkgJson) runtimeLabel = 'Node.js (missing lockfile)';
    else if (hasUv) runtimeLabel = 'Python (uv)';
    else if (hasPoetry) runtimeLabel = 'Python (poetry)';
    else if (hasPythonPip) runtimeLabel = 'Python (pip)';
    else if (hasMaven) runtimeLabel = 'Java (Maven)';
    else if (hasGradle) runtimeLabel = 'Java (Gradle)';

    return {
      hasRuntime: hasNpm || hasPnpm || hasYarn || hasPythonPip || hasPoetry || hasUv || hasMaven || hasGradle,
      runtimeLabel,
      hasDockerfile,
      hasTarget: hasCompose || hasK8s || hasAnsible,
      targetLabel: hasCompose ? 'Docker Compose' : hasK8s ? 'Kubernetes manifests' : hasAnsible ? 'Ansible playbook/role' : 'Not detected'
    };
  }, [importedFiles]);

  const handleFilesSelected = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    setImportErrorDetails([]);
    const rawFiles = Array.from(fileList);

    const relativePaths = rawFiles.map((file) => {
      const rel = (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
      return rel.replace(/\\/g, '/').replace(/^\/+/, '');
    });

    const firstSegments = new Set(relativePaths.map((p) => p.split('/')[0]).filter(Boolean));
    const stripRootFolder = firstSegments.size === 1 && relativePaths.every((p) => p.includes('/'));

    const prepared: ImportedFileItem[] = [];
    for (let i = 0; i < rawFiles.length; i += 1) {
      const file = rawFiles[i];
      let rel = relativePaths[i];
      if (stripRootFolder) {
        rel = rel.slice(rel.indexOf('/') + 1);
      }
      if (!rel) continue;
      const segments = rel.split('/');
      if (segments.some((seg) => SKIPPED_IMPORT_DIRS.has(seg))) {
        continue;
      }
      const buf = await file.arrayBuffer();
      prepared.push({
        path: rel,
        contentBase64: arrayBufferToBase64(buf),
        size: file.size
      });
    }

    setImportedFiles(prepared);
    if (!projectName && stripRootFolder) {
      const rootName = Array.from(firstSegments)[0];
      if (rootName) setProjectName(rootName);
    }
    notify('info', `Prepared ${prepared.length} application file(s) for import.`);
  };

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setImportErrorDetails([]);
    try {
      let res: { project: Project };
      if (regMode === 'github' || regMode === 'files') {
        const payload =
          regMode === 'github'
            ? {
                mode: 'github',
                githubUrl: githubUrl.trim(),
                branch: githubBranch.trim() || undefined,
                subdirectory: githubSubdir.trim() || undefined,
                name: projectName.trim() || undefined,
                slug: projectSlug.trim() || undefined,
                description: description.trim() || undefined
              }
            : {
                mode: 'files',
                files: importedFiles.map(({ path, contentBase64 }) => ({ path, contentBase64 })),
                name: projectName.trim() || undefined,
                slug: projectSlug.trim() || undefined,
                description: description.trim() || undefined
              };
        res = await apiRequest<{ project: Project }>('/api/projects/import', {
          method: 'POST',
          body: JSON.stringify(payload)
        });
      } else {
        const payload =
          regMode === 'config'
            ? { configPath, name: projectName || undefined, description: description || undefined }
            : { sourcePath, name: projectName || undefined, description: description || undefined };
        res = await apiRequest<{ project: Project }>('/api/projects', {
          method: 'POST',
          body: JSON.stringify(payload)
        });
      }
      notify('success', `Project '${res.project.name}' registered.`);
      setProjectName('');
      setProjectSlug('');
      setDescription('');
      setGithubUrl('');
      setGithubBranch('');
      setGithubSubdir('');
      setImportedFiles([]);
      await loadProjects();
      await openProject(res.project.id);
    } catch (err: any) {
      if (Array.isArray(err?.details)) {
        setImportErrorDetails(
          err.details.map((d: any) => (typeof d === 'string' ? d : `${d.path || ''}: ${d.message || JSON.stringify(d)}`))
        );
      }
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

  const handleTargetSwitch = async (projectId: string, deploymentTarget: 'compose' | 'kubernetes') => {
    try {
      await apiRequest(`/api/projects/${projectId}`, {
        method: 'PUT',
        body: JSON.stringify({ deploymentTarget })
      });
      notify('success', `Deployment target switched to ${deploymentTarget === 'kubernetes' ? 'Kubernetes' : 'Docker Compose'}. Existing deployments are preserved.`);
      await Promise.all([openProject(projectId), loadProjects()]);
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
          Import applications from GitHub or local code, or register repo-local configs with runtime & deployment validation
        </p>
      </div>

      {canWrite && (
        <SectionCard
          title="Register Application"
          subtitle="Supports Node.js (npm + package.json + package-lock.json) or Python (pip + requirements.txt), Dockerfile, and Compose/Kubernetes/Ansible"
        >
          <div className="mb-4 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => {
                setRegMode('github');
                setImportErrorDetails([]);
              }}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium ${
                regMode === 'github' ? 'bg-indigo-600 text-white' : 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
              }`}
            >
              <GitBranch className="h-3.5 w-3.5" />
              Clone from GitHub
            </button>
            <button
              type="button"
              onClick={() => {
                setRegMode('files');
                setImportErrorDetails([]);
              }}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium ${
                regMode === 'files' ? 'bg-indigo-600 text-white' : 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
              }`}
            >
              <Upload className="h-3.5 w-3.5" />
              Import App Code
            </button>
            <button
              type="button"
              onClick={() => {
                setRegMode('source');
                setImportErrorDetails([]);
              }}
              className={`rounded-lg px-3 py-1.5 text-xs font-medium ${
                regMode === 'source' ? 'bg-indigo-600 text-white' : 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
              }`}
            >
              Auto-Discover from Repo
            </button>
            <button
              type="button"
              onClick={() => {
                setRegMode('config');
                setImportErrorDetails([]);
              }}
              className={`rounded-lg px-3 py-1.5 text-xs font-medium ${
                regMode === 'config' ? 'bg-indigo-600 text-white' : 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
              }`}
            >
              From Config YAML
            </button>
          </div>

          <form onSubmit={handleRegister} className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {regMode === 'github' ? (
              <>
                <div className="md:col-span-2">
                  <label className="block text-xs font-medium text-slate-600 dark:text-slate-300">
                    GitHub Repository URL (HTTPS)
                  </label>
                  <input
                    type="url"
                    required
                    value={githubUrl}
                    onChange={(e) => setGithubUrl(e.target.value)}
                    placeholder="https://github.com/username/my-app"
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 dark:text-slate-300">
                    Branch (optional, defaults to repo default)
                  </label>
                  <input
                    type="text"
                    value={githubBranch}
                    onChange={(e) => setGithubBranch(e.target.value)}
                    placeholder="main"
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 dark:text-slate-300">
                    Subdirectory in Repo (optional, for monorepos)
                  </label>
                  <input
                    type="text"
                    value={githubSubdir}
                    onChange={(e) => setGithubSubdir(e.target.value)}
                    placeholder="apps/my-service"
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>
              </>
            ) : regMode === 'files' ? (
              <div className="md:col-span-2 space-y-3">
                <div className="rounded-lg border border-dashed border-slate-300 bg-slate-50/70 p-4 dark:border-slate-700 dark:bg-slate-900/40">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <div className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                        Select your application folder or files
                      </div>
                      <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                        Automatically excludes <code>node_modules/</code>, <code>.git/</code>, <code>.venv/</code>, and <code>dist/</code>
                      </div>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <label className="cursor-pointer rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 dark:bg-slate-700 dark:hover:bg-slate-600">
                        Choose Folder
                        <input
                          type="file"
                          className="hidden"
                          multiple
                          {...({ webkitdirectory: '', directory: '' } as React.InputHTMLAttributes<HTMLInputElement>)}
                          onChange={(e) => handleFilesSelected(e.target.files)}
                        />
                      </label>
                      <label className="cursor-pointer rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800">
                        Choose Files
                        <input
                          type="file"
                          className="hidden"
                          multiple
                          onChange={(e) => handleFilesSelected(e.target.files)}
                        />
                      </label>
                    </div>
                  </div>

                  {importedFiles.length > 0 && (
                    <div className="mt-3 grid grid-cols-1 gap-2 border-t border-slate-200 pt-3 text-xs sm:grid-cols-3 dark:border-slate-800">
                      <div className={importPreflight.hasRuntime ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'}>
                        Runtime: {importPreflight.runtimeLabel}
                      </div>
                      <div className={importPreflight.hasDockerfile ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'}>
                        Dockerfile: {importPreflight.hasDockerfile ? 'Found' : 'Missing'}
                      </div>
                      <div className={importPreflight.hasTarget ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'}>
                        Target: {importPreflight.targetLabel}
                      </div>
                      <div className="sm:col-span-3 text-[11px] text-slate-500 dark:text-slate-400">
                        {importedFiles.length} file(s) staged (
                        {(importedFiles.reduce((sum, f) => sum + f.size, 0) / 1024).toFixed(1)} KB)
                      </div>
                    </div>
                  )}
                </div>
              </div>
            ) : regMode === 'config' ? (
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
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300">
                {regMode === 'github' || regMode === 'files' ? 'Project Name (optional)' : 'Override Display Name (optional)'}
              </label>
              <input
                type="text"
                value={projectName}
                onChange={(e) => setProjectName(e.target.value)}
                placeholder="Optional custom name"
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
              />
            </div>

            {(regMode === 'github' || regMode === 'files') && (
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-300">Custom Slug (optional, lowercase)</label>
                <input
                  type="text"
                  value={projectSlug}
                  onChange={(e) => setProjectSlug(e.target.value.toLowerCase())}
                  placeholder="my-awesome-app"
                  pattern="^[a-z0-9]+(?:-[a-z0-9]+)*$"
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
            )}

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
                disabled={submitting || (regMode === 'files' && importedFiles.length === 0)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700 disabled:opacity-50"
              >
                <Plus className="h-4 w-4" />
                {submitting
                  ? regMode === 'github'
                    ? 'Cloning & Validating...'
                    : regMode === 'files'
                      ? 'Importing & Validating...'
                      : 'Registering...'
                  : regMode === 'github'
                    ? 'Clone & Register'
                    : regMode === 'files'
                      ? 'Import & Register'
                      : 'Register Project'}
              </button>
            </div>
          </form>

          {importErrorDetails.length > 0 && (
            <div className="mt-4 rounded-lg border border-rose-200 bg-rose-50/80 p-3 text-xs text-rose-800 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-200">
              <div className="font-semibold">Validation errors:</div>
              <ul className="mt-1 list-disc pl-4 space-y-0.5">
                {importErrorDetails.map((msg, idx) => (
                  <li key={idx}>{msg}</li>
                ))}
              </ul>
            </div>
          )}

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
                    <div className="flex flex-wrap items-center gap-2">
                      <FolderGit2 className="h-4 w-4 text-indigo-500" />
                      <h3 className="font-semibold text-slate-900 dark:text-white">{p.name}</h3>
                      <StatusBadge status={p.runtime_language} />
                      <StatusBadge status={p.deployment_target || 'compose'} />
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
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50/70 p-3 dark:border-slate-800 dark:bg-slate-950/50">
              <div>
                <div className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                  Active Deployment Target
                </div>
                <div className="text-xs text-slate-500 dark:text-slate-400">
                  Switch between Docker Compose and Kubernetes for future deployments (previous deployments remain intact).
                </div>
              </div>
              <div className="flex items-center gap-2">
                <StatusBadge status={selected.project.deployment_target || 'compose'} />
                {canWrite && (
                  <div className="inline-flex rounded-lg border border-slate-300 bg-white p-0.5 dark:border-slate-700 dark:bg-slate-900">
                    <button
                      type="button"
                      onClick={() => handleTargetSwitch(selected.project.id, 'compose')}
                      className={`rounded-md px-2.5 py-1 text-xs font-medium ${
                        (selected.project.deployment_target || 'compose') === 'compose'
                          ? 'bg-indigo-600 text-white'
                          : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
                      }`}
                    >
                      Docker Compose
                    </button>
                    <button
                      type="button"
                      onClick={() => handleTargetSwitch(selected.project.id, 'kubernetes')}
                      className={`rounded-md px-2.5 py-1 text-xs font-medium ${
                        selected.project.deployment_target === 'kubernetes'
                          ? 'bg-indigo-600 text-white'
                          : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
                      }`}
                    >
                      Kubernetes
                    </button>
                  </div>
                )}
              </div>
            </div>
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
