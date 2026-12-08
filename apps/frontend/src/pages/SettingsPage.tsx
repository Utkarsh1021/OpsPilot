import { useEffect, useState } from 'react';
import { RefreshCw, Shield } from 'lucide-react';
import { apiRequest } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../context/ThemeContext';
import { useToast } from '../context/ToastContext';
import { ErrorState, LoadingState, SectionCard } from '../components/DataStates';
import { StatusBadge } from '../components/StatusBadge';
import type { Role, User } from '../types/api';

export function SettingsPage() {
  const { user } = useAuth();
  const { theme, toggleTheme } = useTheme();
  const { notify } = useToast();

  const [integrations, setIntegrations] = useState<any[]>([]);
  const [users, setUsers] = useState<User[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadSettings = async () => {
    setLoading(true);
    setError(null);
    try {
      const intRes = await apiRequest<{ integrations: any[] }>('/api/settings/integrations');
      setIntegrations(intRes.integrations || []);
      if (user?.role === 'admin') {
        const usersRes = await apiRequest<{ users: User[] }>('/api/users');
        setUsers(usersRes.users || []);
      }
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadSettings();
  }, [user?.role]);

  const updateRole = async (targetUser: User, role: Role, isActive: boolean) => {
    try {
      await apiRequest(`/api/users/${targetUser.id}/role`, {
        method: 'PATCH',
        body: JSON.stringify({ role, isActive })
      });
      notify('success', `Updated permissions for ${targetUser.email}.`);
      await loadSettings();
    } catch (err: any) {
      notify('error', err.message);
    }
  };

  if (loading && integrations.length === 0) return <LoadingState label="Loading settings and integration status..." />;
  if (error && integrations.length === 0) return <ErrorState message={error} onRetry={loadSettings} />;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white">Platform Settings</h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Account profile, theme preferences, RBAC access control, and connected tool diagnostics
          </p>
        </div>
        <button
          onClick={loadSettings}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium dark:border-slate-700 dark:bg-slate-900"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          Re-check Integrations
        </button>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <SectionCard title="User Profile">
          <dl className="space-y-2 text-sm">
            <div className="flex justify-between">
              <dt className="text-slate-500">Name</dt>
              <dd className="font-medium">{user?.name}</dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-slate-500">Email</dt>
              <dd className="font-mono text-xs">{user?.email}</dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-slate-500">Assigned Role</dt>
              <dd><StatusBadge status={user?.role} /></dd>
            </div>
            <div className="flex justify-between pt-2">
              <dt className="text-slate-500">Interface Theme</dt>
              <dd>
                <button
                  onClick={toggleTheme}
                  className="rounded-lg border border-slate-300 px-3 py-1 text-xs font-medium dark:border-slate-700"
                >
                  Current: {theme} (Switch)
                </button>
              </dd>
            </div>
          </dl>
        </SectionCard>

        <SectionCard title="Configured Tool Integrations" subtitle="Real connection status reported by backend">
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {integrations.map((intg) => (
              <div key={intg.name} className="flex items-center justify-between py-2 text-xs">
                <div>
                  <div className="font-semibold text-slate-800 dark:text-slate-200">{intg.name}</div>
                  <div className="text-slate-500">{intg.url || intg.details || 'Local CLI adapter'}</div>
                </div>
                <StatusBadge status={intg.status} />
              </div>
            ))}
          </div>
        </SectionCard>
      </div>

      {user?.role === 'admin' && (
        <SectionCard title="Role-Based Access Control (Admin)" subtitle="Manage platform user roles and active status" actions={<Shield className="h-4 w-4 text-indigo-500" />}>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 uppercase text-slate-500 dark:border-slate-800">
                <tr>
                  <th className="py-2 pr-4">User</th>
                  <th className="py-2 pr-4">Email</th>
                  <th className="py-2 pr-4">Role</th>
                  <th className="py-2">Active</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {users.map((u) => (
                  <tr key={u.id}>
                    <td className="py-2 pr-4 font-medium">{u.name}</td>
                    <td className="py-2 pr-4 font-mono">{u.email}</td>
                    <td className="py-2 pr-4">
                      <select
                        value={u.role}
                        onChange={(e) => updateRole(u, e.target.value as Role, u.is_active)}
                        className="rounded-md border border-slate-300 bg-white px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-950"
                      >
                        <option value="viewer">viewer</option>
                        <option value="developer">developer</option>
                        <option value="devops">devops</option>
                        <option value="admin">admin</option>
                      </select>
                    </td>
                    <td className="py-2">
                      <button
                        onClick={() => updateRole(u, u.role, !u.is_active)}
                        className="text-indigo-600 hover:underline dark:text-indigo-400"
                      >
                        {u.is_active ? 'Active (Disable)' : 'Disabled (Enable)'}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </SectionCard>
      )}
    </div>
  );
}
