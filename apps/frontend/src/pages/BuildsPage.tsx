import React, { useEffect, useRef, useState } from 'react';
import { Hammer, RefreshCw, RotateCcw, Search, Square, Trash2, XCircle } from 'lucide-react';
import { apiRequest } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { ConfirmModal } from '../components/ConfirmModal';
import { EmptyState, ErrorState, LoadingState, SectionCard } from '../components/DataStates';
import { StatusBadge } from '../components/StatusBadge';
import { pollJobUntilComplete } from '../utils/jobPolling';
import type { BuildRecord, JobLogEntry, JobRecord, Project } from '../types/api';

interface ImageCleanupResult {
  dryRun: boolean;
  candidates: string[];
  removed: string[];
  skipped: Array<{ reference: string; imageId?: string | null; reason: string }>;
  failed: Array<{ reference: string; error: string }>;
}

export function BuildsPage() {
  const { user } = useAuth();
  const { notify } = useToast();
  const canBuild = user?.role !== 'viewer';
  const canCleanup = user?.role === 'devops' || user?.role === 'admin';

  const [projects, setProjects] = useState<Project[]>([]);
  const [builds, setBuilds] = useState<BuildRecord[]>([]);
  const [images, setImages] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [confirmCleanup, setConfirmCleanup] = useState(false);

  const [projectId, setProjectId] = useState('');
  const [tag, setTag] = useState(`v${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-1`);
  const [submitting, setSubmitting] = useState(false);

  const [activeLogs, setActiveLogs] = useState<{ jobId: string; logs: JobLogEntry[] } | null>(null);
  const [imageListJob, setImageListJob] = useState<{ jobId: string; status: string; error?: string | null } | null>(null);
  const [cleanupJob, setCleanupJob] = useState<{
    jobId: string;
    status: string;
    dryRun: boolean;
    error?: string | null;
    result?: ImageCleanupResult | null;
  } | null>(null);

  const pollControllersRef = useRef<Map<string, AbortController>>(new Map());

  useEffect(() => {
    return () => {
      for (const controller of pollControllersRef.current.values()) {
        controller.abort();
      }
      pollControllersRef.current.clear();
    };
  }, []);

  const createPollController = (id: string) => {
    pollControllersRef.current.get(id)?.abort();
    const controller = new AbortController();
    pollControllersRef.current.set(id, controller);
    return controller;
  };

  const fetchJobStatus = async (id: string, signal?: AbortSignal) => {
    const res = await apiRequest<{ job: JobRecord }>(`/api/jobs/${id}`, { signal });
    return res.job;
  };

  const stopJobProcess = async (jobId: string) => {
    pollControllersRef.current.get(jobId)?.abort();
    pollControllersRef.current.delete(jobId);
    try {
      await apiRequest(`/api/jobs/${jobId}/cancel`, { method: 'POST' });
      notify('info', `Cancelled job ${jobId.slice(0, 8)}.`);
      await loadData();
    } catch (err: any) {
      notify('error', err.message);
    }
  };

  const cancelAllProcesses = async () => {
    for (const controller of pollControllersRef.current.values()) {
      controller.abort();
    }
    pollControllersRef.current.clear();
    try {
      const res = await apiRequest<{ cancelledCount: number }>('/api/jobs/cancel-all', { method: 'POST' });
      notify('info', `Cancelled ${res.cancelledCount} active job(s).`);
      await loadData();
    } catch (err: any) {
      notify('error', err.message);
    }
  };

  const retryBuildJob = async (jobId: string) => {
    try {
      const res = await apiRequest<{ jobId: string }>(`/api/jobs/${jobId}/retry`, { method: 'POST' });
      notify('success', `Retried build job (${res.jobId.slice(0, 8)}).`);
      await loadData();
    } catch (err: any) {
      notify('error', err.message);
    }
  };

  const refreshImages = async () => {
    if (imageListJob && (imageListJob.status === 'queued' || imageListJob.status === 'running')) {
      return;
    }
    try {
      const enqueueRes = await apiRequest<{ jobId: string; status: string }>('/api/images');
      setImageListJob({ jobId: enqueueRes.jobId, status: enqueueRes.status || 'queued', error: null });
      const controller = createPollController(enqueueRes.jobId);

      const finalJob = await pollJobUntilComplete<{ images: any[] }>(
        fetchJobStatus,
        enqueueRes.jobId,
        {
          signal: controller.signal,
          onUpdate: (job) => {
            setImageListJob({ jobId: job.id, status: job.status, error: job.error_message || null });
          }
        }
      );

      pollControllersRef.current.delete(enqueueRes.jobId);
      if (finalJob.status === 'succeeded') {
        setImages(finalJob.result?.images || []);
      } else {
        setImageListJob({
          jobId: finalJob.id,
          status: finalJob.status,
          error: finalJob.error_message || 'Failed to list OpsPilot Docker images.'
        });
      }
    } catch (err: any) {
      if (err?.name === 'AbortError') return;
      setImageListJob((prev) => ({
        jobId: prev?.jobId || 'unknown',
        status: 'failed',
        error: err.message
      }));
    }
  };

  const loadData = async () => {
    setLoading(true);
    setError(null);
    try {
      const [projRes, buildRes, cachedImagesRes] = await Promise.all([
        apiRequest<{ projects: Project[] }>('/api/projects?limit=100'),
        apiRequest<{ builds: BuildRecord[] }>('/api/builds?limit=30'),
        apiRequest<{ jobs: JobRecord[] }>('/api/jobs?type=image_list&status=succeeded&limit=1').catch(() => ({ jobs: [] }))
      ]);
      setProjects(projRes.projects || []);
      if (!projectId && projRes.projects?.length) {
        setProjectId(projRes.projects[0].id);
      }
      setBuilds(buildRes.builds || []);
      const latestImageJob = cachedImagesRes.jobs?.[0];
      if (latestImageJob?.result?.images) {
        setImages(latestImageJob.result.images);
        setImageListJob({ jobId: latestImageJob.id, status: latestImageJob.status, error: null });
      }
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, []);

  const handleBuild = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!projectId) return;
    setSubmitting(true);
    try {
      const res = await apiRequest<{ jobId: string; build: BuildRecord }>(`/api/projects/${projectId}/build`, {
        method: 'POST',
        body: JSON.stringify({ tag: tag.trim() })
      });
      notify('success', `Build queued: ${res.build.image_reference}`);
      await loadData();
      if (res.jobId) await viewLogs(res.jobId);
    } catch (err: any) {
      notify('error', err.message);
    } finally {
      setSubmitting(false);
    }
  };

  const viewLogs = async (jobId: string) => {
    try {
      const res = await apiRequest<{ logs: JobLogEntry[] }>(`/api/jobs/${jobId}/logs?limit=200`);
      setActiveLogs({ jobId, logs: res.logs || [] });
    } catch (err: any) {
      notify('error', err.message);
    }
  };

  const runImageCleanup = async (dryRun: boolean) => {
    try {
      const enqueueRes = await apiRequest<{ jobId: string; status: string; dryRun: boolean }>('/api/images/cleanup', {
        method: 'POST',
        body: JSON.stringify({ dryRun })
      });
      setConfirmCleanup(false);
      setCleanupJob({
        jobId: enqueueRes.jobId,
        status: enqueueRes.status || 'queued',
        dryRun: enqueueRes.dryRun,
        error: null,
        result: null
      });

      const finalJob = await pollJobUntilComplete<ImageCleanupResult>(
        fetchJobStatus,
        enqueueRes.jobId,
        {
          onUpdate: (job) => {
            setCleanupJob({
              jobId: job.id,
              status: job.status,
              dryRun,
              error: job.error_message || null,
              result: job.result || null
            });
          }
        }
      );

      if (finalJob.status === 'succeeded' && finalJob.result) {
        const res = finalJob.result;
        if (res.dryRun) {
          notify('success', `Dry-run complete: ${res.candidates.length} candidate(s), ${res.skipped.length} protected/in-use.`);
        } else {
          notify('success', `Removed ${res.removed.length} unused OpsPilot image(s); preserved ${res.skipped.length} active/protected image(s).`);
          await refreshImages();
        }
      } else {
        notify('error', finalJob.error_message || 'Image cleanup job failed.');
      }
    } catch (err: any) {
      notify('error', err.message);
      setConfirmCleanup(false);
    }
  };

  const handleCleanupImages = async () => {
    await runImageCleanup(false);
  };

  if (loading && builds.length === 0) return <LoadingState label="Loading builds and Docker images..." />;
  if (error && builds.length === 0) return <ErrorState message={error} onRetry={loadData} />;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white">Build Management</h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Build versioned Docker images using explicit release tags (mutable :latest tags are disallowed)
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canBuild && (
            <button
              onClick={cancelAllProcesses}
              className="inline-flex items-center gap-1.5 rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-700 hover:bg-rose-100 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-300"
            >
              <XCircle className="h-3.5 w-3.5" />
              Cancel All
            </button>
          )}
          <button
            onClick={loadData}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium dark:border-slate-700 dark:bg-slate-900"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh
          </button>
        </div>
      </div>

      {canBuild && (
        <SectionCard title="Trigger Docker Image Build" subtitle="Queues an asynchronous worker job for image build & inspection">
          {projects.length === 0 ? (
            <EmptyState title="No projects available" description="Register a project on the Projects page before triggering builds." />
          ) : (
            <form onSubmit={handleBuild} className="flex flex-wrap items-end gap-3">
              <div className="min-w-[220px] flex-1">
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-300">Project</label>
                <select
                  value={projectId}
                  onChange={(e) => setProjectId(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                >
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({p.repository})
                    </option>
                  ))}
                </select>
              </div>
              <div className="min-w-[200px]">
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-300">Release Tag</label>
                <input
                  type="text"
                  required
                  value={tag}
                  onChange={(e) => setTag(e.target.value)}
                  placeholder="v1.0.0"
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-mono dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <button
                type="submit"
                disabled={submitting}
                className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700 disabled:opacity-50"
              >
                <Hammer className="h-4 w-4" />
                {submitting ? 'Queuing...' : 'Build Image'}
              </button>
            </form>
          )}
        </SectionCard>
      )}

      <SectionCard title="Build History" subtitle="Tracked image builds, digests, durations, and logs">
        {builds.length === 0 ? (
          <EmptyState title="No builds executed yet" description="Trigger a build above to create a versioned image." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 text-xs uppercase text-slate-500 dark:border-slate-800 dark:text-slate-400">
                <tr>
                  <th className="py-2 pr-4">Project</th>
                  <th className="py-2 pr-4">Image</th>
                  <th className="py-2 pr-4">Status</th>
                  <th className="py-2 pr-4">Duration</th>
                  <th className="py-2 pr-4">Image ID</th>
                  <th className="py-2">Logs</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {builds.map((b) => (
                  <tr key={b.id}>
                    <td className="py-2.5 pr-4 font-medium">{b.project_name || b.project_slug}</td>
                    <td className="py-2.5 pr-4 font-mono text-xs">{b.image_reference}</td>
                    <td className="py-2.5 pr-4">
                      <StatusBadge status={b.status} />
                    </td>
                    <td className="py-2.5 pr-4 text-xs text-slate-500">{b.duration_ms ? `${b.duration_ms} ms` : '-'}</td>
                    <td className="py-2.5 pr-4 font-mono text-xs text-slate-500">{b.image_id ? b.image_id.slice(0, 19) : '-'}</td>
                    <td className="py-2.5">
                      <div className="flex flex-wrap items-center gap-2">
                        {b.job_id && (
                          <button
                            onClick={() => viewLogs(b.job_id!)}
                            className="text-xs font-medium text-indigo-600 hover:underline dark:text-indigo-400"
                          >
                            View Logs
                          </button>
                        )}
                        {canBuild && b.job_id && (b.status === 'queued' || b.status === 'running') && (
                          <button
                            onClick={() => stopJobProcess(b.job_id!)}
                            className="inline-flex items-center gap-1 text-xs font-medium text-rose-600 hover:underline dark:text-rose-400"
                          >
                            <Square className="h-3 w-3" />
                            Stop
                          </button>
                        )}
                        {canBuild && b.job_id && (b.status === 'failed' || b.status === 'cancelled') && (
                          <button
                            onClick={() => retryBuildJob(b.job_id!)}
                            className="inline-flex items-center gap-1 text-xs font-medium text-emerald-600 hover:underline dark:text-emerald-400"
                          >
                            <RotateCcw className="h-3 w-3" />
                            Retry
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

      {activeLogs && (
        <SectionCard
          title={`Build Job Logs (${activeLogs.jobId.slice(0, 8)}...)`}
          actions={
            <button onClick={() => viewLogs(activeLogs.jobId)} className="text-xs text-indigo-600 hover:underline">
              Reload Logs
            </button>
          }
        >
          <div className="max-h-64 overflow-auto rounded-lg bg-slate-950 p-3 font-mono text-xs text-slate-200 space-y-1">
            {activeLogs.logs.length === 0 ? (
              <div className="text-slate-400">No log entries yet.</div>
            ) : (
              activeLogs.logs.map((entry) => (
                <div key={entry.id}>
                  <span className="text-slate-500">[{new Date(entry.created_at).toLocaleTimeString()}]</span>{' '}
                  <span className={entry.level === 'error' ? 'text-rose-400' : 'text-emerald-400'}>[{entry.source}]</span>{' '}
                  {entry.message}
                </div>
              ))
            )}
          </div>
        </SectionCard>
      )}

      <SectionCard
        title="OpsPilot Managed Local Docker Images"
        subtitle="Images matching opspilot-* repository ownership (queried via background worker)"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {imageListJob && <StatusBadge status={imageListJob.status} />}
            {canBuild && imageListJob && (imageListJob.status === 'queued' || imageListJob.status === 'running') && (
              <button
                onClick={() => stopJobProcess(imageListJob.jobId)}
                className="inline-flex items-center gap-1 rounded-lg border border-rose-300 px-2.5 py-1 text-xs font-medium text-rose-600 hover:bg-rose-50 dark:border-rose-800 dark:text-rose-300"
              >
                <Square className="h-3 w-3" />
                Stop Process
              </button>
            )}
            <button
              onClick={refreshImages}
              disabled={imageListJob?.status === 'queued' || imageListJob?.status === 'running'}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Refresh Images
            </button>
            {canCleanup && (
              <>
                <button
                  onClick={() => runImageCleanup(true)}
                  disabled={cleanupJob?.status === 'queued' || cleanupJob?.status === 'running'}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  <Search className="h-3.5 w-3.5" />
                  Dry-Run Cleanup
                </button>
                <button
                  onClick={() => setConfirmCleanup(true)}
                  disabled={cleanupJob?.status === 'queued' || cleanupJob?.status === 'running'}
                  className="inline-flex items-center gap-1 rounded-lg border border-rose-300 px-2.5 py-1 text-xs font-medium text-rose-600 hover:bg-rose-50 disabled:opacity-50 dark:border-rose-900 dark:text-rose-400 dark:hover:bg-rose-950/30"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Clean Unused Images
                </button>
              </>
            )}
          </div>
        }
      >
        {imageListJob?.status === 'failed' && imageListJob.error && (
          <div className="mb-4 rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-300">
            Image listing failed: {imageListJob.error}
          </div>
        )}

        {cleanupJob && (
          <div className="mb-4 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs dark:border-slate-800 dark:bg-slate-900/60 space-y-2">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-slate-800 dark:text-slate-200">
                Image Cleanup ({cleanupJob.dryRun ? 'Dry Run' : 'Delete'}) • Job {cleanupJob.jobId.slice(0, 8)}
              </span>
              <StatusBadge status={cleanupJob.status} />
            </div>
            {cleanupJob.error && (
              <div className="text-rose-600 dark:text-rose-400">{cleanupJob.error}</div>
            )}
            {cleanupJob.result && (
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4 pt-1">
                <div>
                  <div className="font-medium text-slate-500">Candidates ({cleanupJob.result.candidates.length})</div>
                  <ul className="mt-1 space-y-0.5 font-mono text-[11px]">
                    {cleanupJob.result.candidates.length === 0 ? <li className="text-slate-400">None</li> : cleanupJob.result.candidates.map((ref) => <li key={ref}>{ref}</li>)}
                  </ul>
                </div>
                <div>
                  <div className="font-medium text-emerald-600 dark:text-emerald-400">Removed ({cleanupJob.result.removed.length})</div>
                  <ul className="mt-1 space-y-0.5 font-mono text-[11px]">
                    {cleanupJob.result.removed.length === 0 ? <li className="text-slate-400">None</li> : cleanupJob.result.removed.map((ref) => <li key={ref}>{ref}</li>)}
                  </ul>
                </div>
                <div>
                  <div className="font-medium text-amber-600 dark:text-amber-400">Skipped ({cleanupJob.result.skipped.length})</div>
                  <ul className="mt-1 space-y-0.5 font-mono text-[11px]">
                    {cleanupJob.result.skipped.length === 0 ? <li className="text-slate-400">None</li> : cleanupJob.result.skipped.map((item, idx) => <li key={`${item.reference}-${idx}`}>{item.reference} ({item.reason})</li>)}
                  </ul>
                </div>
                <div>
                  <div className="font-medium text-rose-600 dark:text-rose-400">Failed ({cleanupJob.result.failed.length})</div>
                  <ul className="mt-1 space-y-0.5 font-mono text-[11px]">
                    {cleanupJob.result.failed.length === 0 ? <li className="text-slate-400">None</li> : cleanupJob.result.failed.map((item, idx) => <li key={`${item.reference}-${idx}`}>{item.reference}: {item.error}</li>)}
                  </ul>
                </div>
              </div>
            )}
          </div>
        )}

        {images.length === 0 ? (
          <EmptyState
            title={imageListJob?.status === 'queued' || imageListJob?.status === 'running' ? 'Loading OpsPilot Docker images...' : 'No OpsPilot Docker images found'}
            description={imageListJob?.error || 'Build an image or verify background worker Docker daemon access.'}
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 uppercase text-slate-500 dark:border-slate-800">
                <tr>
                  <th className="py-2 pr-4">Repository</th>
                  <th className="py-2 pr-4">Tag</th>
                  <th className="py-2 pr-4">ID</th>
                  <th className="py-2">Size</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800 font-mono">
                {images.map((img, i) => (
                  <tr key={`${img.imageId || img.id || img.repository}-${i}`}>
                    <td className="py-2 pr-4">{img.repository}</td>
                    <td className="py-2 pr-4">{img.tag}</td>
                    <td className="py-2 pr-4">{(img.imageId || img.id || '-').slice(0, 19)}</td>
                    <td className="py-2">{img.size}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </SectionCard>

      <ConfirmModal
        open={confirmCleanup}
        title="Clean Up Unused OpsPilot Images"
        message="Remove unused opspilot-* Docker images that are not referenced by any container? Running container images and non-OpsPilot images are never removed."
        confirmLabel="Clean Up Images"
        danger
        onConfirm={handleCleanupImages}
        onCancel={() => setConfirmCleanup(false)}
      />
    </div>
  );
}
