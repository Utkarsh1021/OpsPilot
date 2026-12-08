import { useEffect, useState } from 'react';
import { RefreshCw, RotateCcw } from 'lucide-react';
import { apiRequest } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { ConfirmModal } from '../components/ConfirmModal';
import { EmptyState, ErrorState, LoadingState, SectionCard } from '../components/DataStates';
import { StatusBadge } from '../components/StatusBadge';

export function KubernetesPage() {
  const { user } = useAuth();
  const { notify } = useToast();
  const canMutate = user?.role === 'devops' || user?.role === 'admin' || user?.role === 'developer';

  const [k8s, setK8s] = useState<any>(null);
  const [namespace, setNamespace] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [rollbackDep, setRollbackDep] = useState<{ namespace: string; name: string } | null>(null);

  const loadK8s = async (ns = namespace) => {
    setLoading(true);
    setError(null);
    try {
      const qs = ns ? `?namespace=${encodeURIComponent(ns)}` : '';
      const res = await apiRequest<{ kubernetes: any }>(`/api/kubernetes/overview${qs}`);
      setK8s(res.kubernetes);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadK8s('');
  }, []);

  const handleNamespaceChange = (ns: string) => {
    setNamespace(ns);
    loadK8s(ns);
  };

  const checkRollout = async (ns: string, name: string) => {
    try {
      await apiRequest('/api/infrastructure/provision', {
        method: 'POST',
        body: JSON.stringify({
          provider: 'kubernetes',
          action: 'rollout_status',
          environment: 'development',
          target: name,
          options: { namespace: ns }
        })
      });
      notify('success', `Queued rollout status check for ${ns}/${name}`);
    } catch (err: any) {
      notify('error', err.message);
    }
  };

  const confirmRollback = async () => {
    if (!rollbackDep) return;
    try {
      const res = await apiRequest<{ approvalRequired: boolean }>('/api/infrastructure/provision', {
        method: 'POST',
        body: JSON.stringify({
          provider: 'kubernetes',
          action: 'rollback',
          environment: 'development',
          target: rollbackDep.name,
          options: { namespace: rollbackDep.namespace },
          reason: `Kubernetes rollout undo for ${rollbackDep.namespace}/${rollbackDep.name}`
        })
      });
      notify(
        res.approvalRequired ? 'info' : 'success',
        `Kubernetes rollback for ${rollbackDep.name} queued (requires approval).`
      );
      setRollbackDep(null);
    } catch (err: any) {
      notify('error', err.message);
      setRollbackDep(null);
    }
  };

  if (loading && !k8s) return <LoadingState label="Inspecting Kubernetes cluster..." />;
  if (error && !k8s) return <ErrorState message={error} onRetry={() => loadK8s()} />;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white">Kubernetes Management</h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Live namespaces, deployments, pods, and services via kubectl adapter (system namespaces protected)
          </p>
        </div>
        <div className="flex items-center gap-2">
          <select
            value={namespace}
            onChange={(e) => handleNamespaceChange(e.target.value)}
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-900"
          >
            <option value="">All Namespaces</option>
            {(k8s?.namespaces || []).map((ns: any) => (
              <option key={ns.name} value={ns.name}>
                {ns.name}
              </option>
            ))}
          </select>
          <button
            onClick={() => loadK8s()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium dark:border-slate-700 dark:bg-slate-900"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh
          </button>
        </div>
      </div>

      {!k8s?.available ? (
        <ErrorState message={k8s?.error || 'Kubernetes cluster is not reachable.'} onRetry={() => loadK8s()} />
      ) : (
        <>
          <SectionCard title="Namespaces" subtitle={`${k8s.namespaces.length} cluster namespaces`}>
            <div className="flex flex-wrap gap-2">
              {k8s.namespaces.map((ns: any) => (
                <button
                  key={ns.name}
                  onClick={() => handleNamespaceChange(ns.name === namespace ? '' : ns.name)}
                  className={`inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 text-xs ${
                    namespace === ns.name
                      ? 'border-indigo-500 bg-indigo-50 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300'
                      : 'border-slate-200 dark:border-slate-800'
                  }`}
                >
                  <span className="font-mono font-medium">{ns.name}</span>
                  <StatusBadge status={ns.status} />
                </button>
              ))}
            </div>
          </SectionCard>

          <SectionCard title="Deployments" subtitle={`${k8s.deployments.length} workloads`}>
            {k8s.deployments.length === 0 ? (
              <EmptyState title="No deployments found" description="Select another namespace or verify cluster workloads." />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-200 uppercase text-slate-500 dark:border-slate-800">
                    <tr>
                      <th className="py-2 pr-4">Name</th>
                      <th className="py-2 pr-4">Namespace</th>
                      <th className="py-2 pr-4">Ready</th>
                      <th className="py-2 pr-4">Images</th>
                      <th className="py-2">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {k8s.deployments.map((d: any) => (
                      <tr key={`${d.namespace}/${d.name}`}>
                        <td className="py-2.5 pr-4 font-semibold">{d.name}</td>
                        <td className="py-2.5 pr-4 font-mono">{d.namespace}</td>
                        <td className="py-2.5 pr-4">
                          {d.readyReplicas}/{d.replicas}
                        </td>
                        <td className="py-2.5 pr-4 font-mono text-slate-500">{(d.images || []).join(', ')}</td>
                        <td className="py-2.5">
                          <div className="flex gap-3">
                            {canMutate && (
                              <>
                                <button
                                  onClick={() => checkRollout(d.namespace, d.name)}
                                  className="text-indigo-600 hover:underline dark:text-indigo-400"
                                >
                                  Rollout Status
                                </button>
                                {!['kube-system', 'kube-public', 'kube-node-lease', 'default', 'opspilot-monitoring'].includes(d.namespace) && (
                                  <button
                                    onClick={() => setRollbackDep({ namespace: d.namespace, name: d.name })}
                                    className="inline-flex items-center gap-1 text-rose-600 hover:underline dark:text-rose-400"
                                  >
                                    <RotateCcw className="h-3 w-3" /> Rollback
                                  </button>
                                )}
                              </>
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

          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            <SectionCard title="Pods" subtitle={`${k8s.pods.length} pods`}>
              <div className="max-h-80 overflow-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-200 uppercase text-slate-500 dark:border-slate-800">
                    <tr>
                      <th className="py-2 pr-3">Pod</th>
                      <th className="py-2 pr-3">Namespace</th>
                      <th className="py-2 pr-3">Phase</th>
                      <th className="py-2">Restarts</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {k8s.pods.map((p: any) => (
                      <tr key={`${p.namespace}/${p.name}`}>
                        <td className="py-2 pr-3 font-mono">{p.name}</td>
                        <td className="py-2 pr-3">{p.namespace}</td>
                        <td className="py-2 pr-3"><StatusBadge status={p.phase} /></td>
                        <td className="py-2">{p.restarts}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </SectionCard>

            <SectionCard title="Services" subtitle={`${k8s.services.length} services`}>
              <div className="max-h-80 overflow-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-200 uppercase text-slate-500 dark:border-slate-800">
                    <tr>
                      <th className="py-2 pr-3">Service</th>
                      <th className="py-2 pr-3">Namespace</th>
                      <th className="py-2 pr-3">Type</th>
                      <th className="py-2">Ports</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {k8s.services.map((s: any) => (
                      <tr key={`${s.namespace}/${s.name}`}>
                        <td className="py-2 pr-3 font-semibold">{s.name}</td>
                        <td className="py-2 pr-3">{s.namespace}</td>
                        <td className="py-2 pr-3">{s.type}</td>
                        <td className="py-2 font-mono text-slate-500">{(s.ports || []).join(', ')}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </SectionCard>
          </div>

          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            <SectionCard title="ConfigMaps" subtitle={`${(k8s.configMaps || []).length} ConfigMaps`}>
              {!(k8s.configMaps || []).length ? (
                <EmptyState title="No ConfigMaps found" description="Select a namespace to inspect ConfigMaps." />
              ) : (
                <div className="max-h-60 overflow-auto space-y-1.5 text-xs">
                  {(k8s.configMaps || []).map((cm: any) => (
                    <div key={`${cm.namespace}/${cm.name}`} className="flex items-center justify-between rounded-md border border-slate-200 px-3 py-1.5 dark:border-slate-800">
                      <span className="font-mono font-medium">{cm.namespace}/{cm.name}</span>
                      <span className="text-slate-500">{(cm.keys || []).length} keys</span>
                    </div>
                  ))}
                </div>
              )}
            </SectionCard>

            <SectionCard title="Secret References" subtitle="Metadata only (secret values are never exposed)">
              {!(k8s.secrets || []).length ? (
                <EmptyState title="No Secrets found" description="Select a namespace to inspect Secret references." />
              ) : (
                <div className="max-h-60 overflow-auto space-y-1.5 text-xs">
                  {(k8s.secrets || []).map((sec: any) => (
                    <div key={`${sec.namespace}/${sec.name}`} className="flex items-center justify-between rounded-md border border-slate-200 px-3 py-1.5 dark:border-slate-800">
                      <span className="font-mono font-medium">{sec.namespace}/{sec.name}</span>
                      <span className="text-slate-500">{sec.type}</span>
                    </div>
                  ))}
                </div>
              )}
            </SectionCard>
          </div>
        </>
      )}

      <ConfirmModal
        open={Boolean(rollbackDep)}
        title="Confirm Kubernetes Rollout Undo"
        message={`Queue kubectl rollout undo for deployment '${rollbackDep?.name}' in namespace '${rollbackDep?.namespace}'?`}
        confirmLabel="Queue Rollback"
        danger
        onConfirm={confirmRollback}
        onCancel={() => setRollbackDep(null)}
      />
    </div>
  );
}
