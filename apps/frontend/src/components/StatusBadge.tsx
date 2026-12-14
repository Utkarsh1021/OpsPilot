const STATUS_LABELS: Record<string, string> = {
  connected: 'Connected',
  not_required: 'Not Required',
  not_configured: 'Not Configured',
  unavailable: 'Unavailable',
  online: 'Online',
  offline: 'Offline',
  compose: 'Docker Compose',
  kubernetes: 'Kubernetes'
};

export function StatusBadge({ status }: { status: string | null | undefined }) {
  const s = (status || 'unknown').toLowerCase();

  let classes = 'bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700';

  if (['success', 'succeeded', 'healthy', 'connected', 'online', 'approved', 'running', 'up', 'active', 'ready', 'ok', 'recovery'].includes(s)) {
    classes = 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-800';
  }
  if (['running', 'queued', 'pending', 'awaiting_approval', 'deploying', 'auth_required', 'not_configured', 'in_progress', 'warning', 'alert'].includes(s)) {
    classes = 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-800';
  }
  if (['rolled_back', 'kubernetes'].includes(s)) {
    classes = 'bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-950/60 dark:text-indigo-300 dark:border-indigo-800';
  }
  if (['failed', 'error', 'rollback_failed', 'rollback_unavailable', 'unavailable', 'offline', 'rejected', 'unhealthy', 'down', 'failure', 'critical', 'unreachable'].includes(s)) {
    classes = 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/60 dark:text-rose-300 dark:border-rose-800';
  }
  if (['cancelled', 'not_installed', 'not_required', 'aborted', 'unknown'].includes(s)) {
    classes = 'bg-slate-100 text-slate-600 border-slate-300 dark:bg-slate-800 dark:text-slate-400 dark:border-slate-700';
  }

  return (
    <span className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium ${classes}`}>
      {STATUS_LABELS[s] || status || 'unknown'}
    </span>
  );
}
