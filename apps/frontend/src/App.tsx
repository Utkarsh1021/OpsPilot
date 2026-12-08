import React from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AuthProvider, useAuth } from './context/AuthContext';
import { ThemeProvider } from './context/ThemeContext';
import { ToastProvider } from './context/ToastContext';
import { Layout } from './components/Layout';
import { LoadingState } from './components/DataStates';
import { LoginPage } from './pages/LoginPage';
import { DashboardPage } from './pages/DashboardPage';
import { ProjectsPage } from './pages/ProjectsPage';
import { BuildsPage } from './pages/BuildsPage';
import { DeploymentsPage } from './pages/DeploymentsPage';
import { InfrastructurePage } from './pages/InfrastructurePage';
import { KubernetesPage } from './pages/KubernetesPage';
import { MonitoringPage } from './pages/MonitoringPage';
import { LogsAuditPage } from './pages/LogsAuditPage';
import { SettingsPage } from './pages/SettingsPage';

function ProtectedShell({ children }: { children: React.ReactNode }) {
  const { user, loading } = useAuth();
  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <LoadingState label="Restoring OpsPilot session..." />
      </div>
    );
  }
  if (!user) return <Navigate to="/login" replace />;
  return <Layout>{children}</Layout>;
}

export default function App() {
  return (
    <ThemeProvider>
      <ToastProvider>
        <AuthProvider>
          <BrowserRouter>
            <Routes>
              <Route path="/login" element={<LoginPage />} />
              <Route path="/" element={<ProtectedShell><DashboardPage /></ProtectedShell>} />
              <Route path="/projects" element={<ProtectedShell><ProjectsPage /></ProtectedShell>} />
              <Route path="/builds" element={<ProtectedShell><BuildsPage /></ProtectedShell>} />
              <Route path="/deployments" element={<ProtectedShell><DeploymentsPage /></ProtectedShell>} />
              <Route path="/infrastructure" element={<ProtectedShell><InfrastructurePage /></ProtectedShell>} />
              <Route path="/kubernetes" element={<ProtectedShell><KubernetesPage /></ProtectedShell>} />
              <Route path="/monitoring" element={<ProtectedShell><MonitoringPage /></ProtectedShell>} />
              <Route path="/logs" element={<ProtectedShell><LogsAuditPage /></ProtectedShell>} />
              <Route path="/settings" element={<ProtectedShell><SettingsPage /></ProtectedShell>} />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </BrowserRouter>
        </AuthProvider>
      </ToastProvider>
    </ThemeProvider>
  );
}
