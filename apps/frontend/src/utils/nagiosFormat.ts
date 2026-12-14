export interface NagiosHost {
  name: string;
  status: string;
  pluginOutput?: string | null;
  lastCheck?: string | null;
  lastStateChange?: string | null;
  isAcknowledged?: boolean;
}

export interface NagiosService {
  hostName: string;
  serviceName: string;
  category?: string;
  status: string;
  pluginOutput?: string | null;
  lastCheck?: string | null;
  lastStateChange?: string | null;
  isAcknowledged?: boolean;
  notificationsEnabled?: boolean;
}

export interface NagiosAlert {
  kind?: 'host' | 'service';
  hostName: string;
  serviceName?: string | null;
  category?: string;
  status: string;
  output?: string;
  lastCheck?: string | null;
  lastStateChange?: string | null;
}

export interface NagiosEvent {
  timestamp?: string | null;
  hostName: string;
  serviceName?: string | null;
  state: string;
  type: 'alert' | 'recovery' | string;
  stateType?: string;
  output?: string;
}

export interface NagiosCounts {
  totalHosts: number;
  hostsUp: number;
  hostsDown: number;
  hostsUnreachable: number;
  totalServices: number;
  ok: number;
  warning: number;
  critical: number;
  unknown: number;
}

export function computeNagiosCounts(nagios: any): NagiosCounts {
  const hosts: NagiosHost[] = Array.isArray(nagios?.hosts) ? nagios.hosts : [];
  const services: NagiosService[] = Array.isArray(nagios?.services) ? nagios.services : [];
  const s = nagios?.summary;

  if (s && typeof s === 'object') {
    return {
      totalHosts: Number.isFinite(s.totalHosts) ? s.totalHosts : hosts.length,
      hostsUp: Number.isFinite(s.hostsUp) ? s.hostsUp : hosts.filter((h) => h.status === 'UP').length,
      hostsDown: Number.isFinite(s.hostsDown) ? s.hostsDown : hosts.filter((h) => h.status === 'DOWN').length,
      hostsUnreachable: Number.isFinite(s.hostsUnreachable)
        ? s.hostsUnreachable
        : hosts.filter((h) => h.status === 'UNREACHABLE').length,
      totalServices: Number.isFinite(s.totalServices) ? s.totalServices : services.length,
      ok: Number.isFinite(s.ok) ? s.ok : services.filter((svc) => svc.status === 'OK').length,
      warning: Number.isFinite(s.warning) ? s.warning : services.filter((svc) => svc.status === 'WARNING').length,
      critical: Number.isFinite(s.critical) ? s.critical : services.filter((svc) => svc.status === 'CRITICAL').length,
      unknown: Number.isFinite(s.unknown) ? s.unknown : services.filter((svc) => svc.status === 'UNKNOWN').length
    };
  }

  return {
    totalHosts: hosts.length,
    hostsUp: hosts.filter((h) => h.status === 'UP').length,
    hostsDown: hosts.filter((h) => h.status === 'DOWN').length,
    hostsUnreachable: hosts.filter((h) => h.status === 'UNREACHABLE').length,
    totalServices: services.length,
    ok: services.filter((svc) => svc.status === 'OK').length,
    warning: services.filter((svc) => svc.status === 'WARNING').length,
    critical: services.filter((svc) => svc.status === 'CRITICAL').length,
    unknown: services.filter((svc) => svc.status === 'UNKNOWN').length
  };
}

export function formatStateDuration(isoTimestamp?: string | null, nowMs = Date.now()): string {
  if (!isoTimestamp) return '-';
  const ts = Date.parse(isoTimestamp);
  if (Number.isNaN(ts)) return '-';
  const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (diffSec < 60) return `${diffSec}s`;
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  if (hours < 24) return remMins > 0 ? `${hours}h ${remMins}m` : `${hours}h`;
  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  return remHours > 0 ? `${days}d ${remHours}h` : `${days}d`;
}

export function formatNagiosTimestamp(isoTimestamp?: string | null): string {
  if (!isoTimestamp) return '-';
  const ts = Date.parse(isoTimestamp);
  if (Number.isNaN(ts)) return '-';
  return new Date(ts).toLocaleString();
}

export function filterNagiosServices(
  services: NagiosService[],
  {
    stateFilter = 'ALL',
    hostFilter = 'ALL',
    query = ''
  }: { stateFilter?: string; hostFilter?: string; query?: string } = {}
): NagiosService[] {
  const q = query.trim().toLowerCase();
  return services.filter((svc) => {
    if (stateFilter !== 'ALL' && svc.status !== stateFilter) return false;
    if (hostFilter !== 'ALL' && svc.hostName !== hostFilter) return false;
    if (q) {
      const hay = `${svc.hostName} ${svc.serviceName} ${svc.category || ''} ${svc.pluginOutput || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}
