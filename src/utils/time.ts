import type {TicketSummary} from '../types.ts';

export const TIMEZONES = [
  {value: 'local', label: 'Browser Local'},
  {value: 'UTC', label: 'UTC'},
  {value: 'America/New_York', label: 'New York (ET)'},
  {value: 'America/Chicago', label: 'Chicago (CT)'},
  {value: 'America/Los_Angeles', label: 'Los Angeles (PT)'},
  {value: 'Europe/London', label: 'London (GMT/BST)'},
  {value: 'Europe/Berlin', label: 'Berlin (CET/CEST)'},
  {value: 'Asia/Kolkata', label: 'India (IST)'},
  {value: 'Asia/Singapore', label: 'Singapore (SGT)'},
  {value: 'Asia/Tokyo', label: 'Tokyo (JST)'},
  {value: 'Australia/Sydney', label: 'Sydney (AET)'},
];

export const SLA_OPTIONS = [4, 8, 12, 24];
export const BASELINE_FIRST_RESPONSE_HOURS = 19;

export function resolvedTimeZone(tz: string): string {
  if (!tz || tz === 'local') {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    } catch {
      return 'UTC';
    }
  }
  return tz;
}

export function formatTimestamp(isoString: string, tz: string): string {
  const ms = Date.parse(isoString);
  if (!Number.isFinite(ms)) return 'Invalid date';
  const zone = resolvedTimeZone(tz);
  try {
    return new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
      timeZoneName: 'short',
    }).format(new Date(ms));
  } catch {
    return new Date(ms).toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
  }
}

export function formatClockTime(ms: number, tz: string): string {
  const zone = resolvedTimeZone(tz);
  try {
    return new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
      timeZoneName: 'short',
    }).format(new Date(ms));
  } catch {
    return new Date(ms).toISOString().slice(11, 19) + ' UTC';
  }
}

export function formatUtcFull(isoString: string): string {
  const ms = Date.parse(isoString);
  if (!Number.isFinite(ms)) return 'Invalid date';
  return new Date(ms).toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

export function formatDuration(ms: number): string {
  const safeMs = Math.max(0, Math.floor(ms));
  const totalSec = Math.floor(safeMs / 1000);
  const days = Math.floor(totalSec / 86400);
  const hours = Math.floor((totalSec % 86400) / 3600);
  const minutes = Math.floor((totalSec % 3600) / 60);
  const seconds = totalSec % 60;

  if (days > 0) return `${days}d ${hours}h ${minutes}m`;
  if (hours > 0) return `${hours}h ${minutes}m ${pad2(seconds)}s`;
  if (minutes > 0) return `${minutes}m ${pad2(seconds)}s`;
  return `${seconds}s`;
}

export function formatDurationShort(ms: number): string {
  const safeMs = Math.max(0, Math.floor(ms));
  const totalMin = Math.floor(safeMs / 60000);
  const days = Math.floor(totalMin / 1440);
  const hours = Math.floor((totalMin % 1440) / 60);
  const minutes = totalMin % 60;
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  if (minutes > 0) return `${minutes}m`;
  return `${Math.floor(safeMs / 1000)}s`;
}

export function formatRelative(isoString: string, nowMs: number): string {
  const ms = Date.parse(isoString);
  if (!Number.isFinite(ms)) return '—';
  const diff = nowMs - ms;
  if (diff < -60000) return 'Clock skew';
  if (diff < 45000) return 'Just now';
  const min = Math.floor(diff / 60000);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const day = Math.floor(hr / 24);
  return `${day}d ago`;
}

export interface SlaInfo {
  kind: 'invalid' | 'responded' | 'resolved' | 'overdue' | 'warn' | 'pending';
  label: string;
  durationText: string;
  fullDurationText: string;
  remainingText: string;
  detail: string;
  tone: 'ok' | 'warn' | 'danger' | 'neutral';
  clockSkew: boolean;
  dueIso: string | null;
}

export function computeSla(
  ticket: Pick<TicketSummary, 'createdAt' | 'firstResponseAt' | 'status'>,
  nowMs: number,
  targetHours: number,
): SlaInfo {
  const targetMs = targetHours * 3600000;
  const createdMs = Date.parse(ticket.createdAt);
  if (!Number.isFinite(createdMs)) {
    return {
      kind: 'invalid',
      label: 'Invalid time',
      durationText: '—',
      fullDurationText: '—',
      remainingText: '—',
      detail: 'UTC timestamp unreadable',
      tone: 'warn',
      clockSkew: false,
      dueIso: null,
    };
  }

  const dueIso = new Date(createdMs + targetMs).toISOString();
  const firstRespMs = ticket.firstResponseAt ? Date.parse(ticket.firstResponseAt) : NaN;
  if (Number.isFinite(firstRespMs)) {
    const responseDuration = Math.max(0, firstRespMs - createdMs);
    const met = responseDuration <= targetMs;
    return {
      kind: 'responded',
      label: met ? 'First reply met' : 'First reply late',
      durationText: formatDurationShort(responseDuration),
      fullDurationText: formatDuration(responseDuration),
      remainingText: formatDuration(responseDuration),
      detail: `Answered in ${formatDurationShort(responseDuration)} vs ${targetHours}h SLA`,
      tone: met ? 'ok' : 'danger',
      clockSkew: firstRespMs < createdMs,
      dueIso,
    };
  }

  if (ticket.status === 'Resolved') {
    return {
      kind: 'resolved',
      label: 'Resolved without reply',
      durationText: '—',
      fullDurationText: '—',
      remainingText: '—',
      detail: 'Closed before first agent response',
      tone: 'neutral',
      clockSkew: false,
      dueIso,
    };
  }

  const clockSkew = nowMs < createdMs;
  const elapsedMs = Math.max(0, nowMs - createdMs);
  const remainingMs = targetMs - elapsedMs;

  if (remainingMs < 0) {
    return {
      kind: 'overdue',
      label: `Overdue by ${formatDurationShort(-remainingMs)}`,
      durationText: formatDuration(elapsedMs),
      fullDurationText: formatDuration(elapsedMs),
      remainingText: `-${formatDuration(-remainingMs)}`,
      detail: `Target ${targetHours}h exceeded`,
      tone: 'danger',
      clockSkew,
      dueIso,
    };
  }

  const warnThreshold = Math.min(2 * 3600000, targetMs * 0.25);
  const isWarn = remainingMs <= warnThreshold;
  return {
    kind: isWarn ? 'warn' : 'pending',
    label: `${formatDurationShort(remainingMs)} left`,
    durationText: formatDuration(elapsedMs),
    fullDurationText: formatDuration(elapsedMs),
    remainingText: formatDuration(remainingMs),
    detail: isWarn ? `Approaching ${targetHours}h SLA` : `Within ${targetHours}h SLA`,
    tone: isWarn ? 'warn' : 'ok',
    clockSkew,
    dueIso,
  };
}
