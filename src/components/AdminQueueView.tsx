import {Check, Copy, RefreshCw} from 'lucide-react';
import {useCallback, useEffect, useState} from 'react';
import {ApiError, api} from '../api.ts';
import {
  type AdminCounts,
  TICKET_CATEGORIES,
  type TicketCategory,
  type TicketPriority,
  type TicketStatus,
  type TicketSummary,
  type UserProfile,
} from '../types.ts';
import {
  BASELINE_FIRST_RESPONSE_HOURS,
  SLA_OPTIONS,
  TIMEZONES,
  computeSla,
  formatClockTime,
  formatDurationShort,
  formatTimestamp,
  resolvedTimeZone,
} from '../utils/time.ts';
import {CategoryText, PriorityText, StatusText, slaToneClass} from './StatusLabels.tsx';

interface AdminQueueViewProps {
  profile: UserProfile;
  tz: string;
  slaHours: number;
  onChangeTz: (tz: string) => void;
  onChangeSlaHours: (hours: number) => void;
  onRefreshProfile?: () => Promise<void>;
  onNavigate: (hash: string) => void;
  onToast?: (message: string) => void;
}

const STATUS_TABS: Array<'All' | TicketStatus> = ['All', 'Open', 'Replied', 'Resolved'];
const PRIORITY_TABS: Array<'All' | TicketPriority> = ['All', 'Urgent', 'High', 'Medium', 'Low'];

const EMPTY_COUNTS: AdminCounts = {
  All: 0,
  Open: 0,
  Replied: 0,
  Resolved: 0,
  Urgent: 0,
  High: 0,
  Medium: 0,
  Low: 0,
};

export function AdminQueueView({
  profile,
  tz,
  slaHours,
  onChangeTz,
  onChangeSlaHours,
  onRefreshProfile,
  onNavigate,
  onToast,
}: AdminQueueViewProps) {
  const [tickets, setTickets] = useState<TicketSummary[]>([]);
  const [counts, setCounts] = useState<AdminCounts>(EMPTY_COUNTS);
  const [avgFirstResponseMs, setAvgFirstResponseMs] = useState<number | null>(null);
  const [statusFilter, setStatusFilter] = useState<'All' | TicketStatus>('All');
  const [priorityFilter, setPriorityFilter] = useState<'All' | TicketPriority>('All');
  const [categoryFilter, setCategoryFilter] = useState<'All' | TicketCategory>('All');
  const [search, setSearch] = useState('');
  const [sortMode, setSortMode] = useState<'oldest_unanswered' | 'priority'>('oldest_unanswered');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [copiedSql, setCopiedSql] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const loadQueue = useCallback(
    async (isManualRefresh = false) => {
      if (profile.role !== 'agent') return;
      if (isManualRefresh) setRefreshing(true);
      else setLoading(true);
      setError(null);
      try {
        const res = await api.listAdminTickets({
          status: statusFilter,
          priority: priorityFilter,
          category: categoryFilter,
          q: search.trim(),
          sort: sortMode,
        });
        setTickets(res.tickets);
        setCounts(res.counts);
        setAvgFirstResponseMs(res.avgFirstResponseMs);
        if (res.classificationError) {
          setError(res.classificationError);
        }
      } catch (err) {
        setError(err instanceof ApiError ? err.message : 'Could not load agent queue.');
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [profile.role, statusFilter, priorityFilter, categoryFilter, search, sortMode],
  );

  useEffect(() => {
    const timer = window.setTimeout(() => {
      loadQueue(false);
    }, 120);
    return () => window.clearTimeout(timer);
  }, [loadQueue]);

  useEffect(() => {
    const tick = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(tick);
  }, []);

  if (profile.role !== 'agent') {
    const escapedEmail = profile.email.replace(/'/g, "''");
    const promoteSql = `UPDATE public.profiles\nSET role = 'agent'\nWHERE LOWER(email) = LOWER('${escapedEmail}')\nRETURNING email, role;`;

    return (
      <div className="mx-auto max-w-[680px] rounded-xl border border-[var(--border)] bg-[var(--surface)] px-6 py-10 text-center sm:px-8">
        <h1 className="font-display text-2xl font-bold text-[var(--text)]">Agent access required</h1>
        <p className="mx-auto mt-2 max-w-[54ch] text-sm text-[var(--text-secondary)]">
          You are currently signed in as{' '}
          <span className="font-mono-num font-semibold text-[var(--text)]">{profile.email}</span>{' '}
          with role <span className="font-mono-num font-semibold">{profile.role}</span>. Run this
          query in your Supabase SQL Editor, then click Refresh Access.
        </p>

        <div className="mt-5 rounded-lg border border-[var(--border)] bg-[var(--surface-subtle)] p-4 text-left">
          <pre className="font-mono-num overflow-x-auto text-[12.5px] leading-relaxed text-[var(--text)]">
            {promoteSql}
          </pre>
        </div>

        <div className="mt-5 flex flex-wrap justify-center gap-3">
          <button
            type="button"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(promoteSql);
                setCopiedSql(true);
                onToast?.('SQL copied');
                window.setTimeout(() => setCopiedSql(false), 2000);
              } catch {
                onToast?.('Could not copy SQL');
              }
            }}
            className="inline-flex h-10 cursor-pointer items-center gap-2 rounded-md border border-[var(--border-strong)] bg-[var(--surface)] px-4 text-sm font-semibold text-[var(--text)] hover:bg-[var(--surface-subtle)]"
          >
            {copiedSql ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
            {copiedSql ? 'Copied' : 'Copy SQL'}
          </button>

          {onRefreshProfile && (
            <button
              type="button"
              onClick={async () => {
                setRefreshing(true);
                try {
                  await onRefreshProfile();
                } finally {
                  setRefreshing(false);
                }
              }}
              disabled={refreshing}
              className="inline-flex h-10 cursor-pointer items-center gap-2 rounded-md bg-[var(--accent)] px-5 text-sm font-semibold text-[var(--accent-fg)] hover:bg-[var(--accent-hover)] disabled:opacity-60"
            >
              <RefreshCw className={`h-4 w-4 ${refreshing ? 'animate-spin' : ''}`} />
              {refreshing ? 'Checking...' : 'Refresh Access'}
            </button>
          )}
          <button
            type="button"
            onClick={() => onNavigate('#/my-tickets')}
            className="inline-flex h-10 cursor-pointer items-center rounded-md border border-[var(--border-strong)] bg-[var(--surface)] px-5 text-sm font-semibold text-[var(--text)] hover:bg-[var(--surface-subtle)]"
          >
            Go to My Tickets
          </button>
        </div>

        <p className="mt-5 text-[12.5px] text-[var(--text-muted)]">
          If the query returns 0 rows, make sure you are in the same Supabase project configured in
          your Secrets.
        </p>
      </div>
    );
  }

  return (
    <div>
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-balance text-3xl font-bold tracking-tight text-[var(--text)]">
            Agent Queue
          </h1>
          <p className="mt-2 text-[15px] text-[var(--text-secondary)]">
            Shared support queue across all customers, synced from Supabase.
          </p>
        </div>

        <button
          type="button"
          onClick={() => loadQueue(true)}
          disabled={refreshing}
          className="inline-flex h-9 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-md border border-[var(--border-strong)] bg-[var(--surface)] px-3.5 text-[13px] font-semibold text-[var(--text)] hover:bg-[var(--surface-subtle)] disabled:opacity-60"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      {error && (
        <div
          role="alert"
          className="mb-5 rounded-lg border border-[var(--danger-border)] bg-[var(--danger-bg)] px-4 py-3 text-sm text-[var(--danger)]"
        >
          {error}
        </div>
      )}

      <section
        aria-label="Queue summary"
        className="mb-6 grid grid-cols-2 overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--surface)] lg:grid-cols-5"
      >
        <div className="border-r border-b border-[var(--border)] px-5 py-4 lg:border-b-0">
          <div className="text-[12.5px] font-medium text-[var(--text-muted)]">Open</div>
          <div className="font-mono-num mt-1 text-2xl font-semibold text-[var(--text)]">
            {counts.Open}
          </div>
          <div className="mt-0.5 text-xs text-[var(--text-muted)]">Awaiting reply</div>
        </div>
        <div className="border-b border-[var(--border)] px-5 py-4 lg:border-r lg:border-b-0">
          <div className="text-[12.5px] font-medium text-[var(--text-muted)]">Urgent</div>
          <div className="font-mono-num mt-1 text-2xl font-semibold text-[var(--priority-urgent)]">
            {counts.Urgent}
          </div>
          <div className="mt-0.5 text-xs text-[var(--text-muted)]">High-risk cases</div>
        </div>
        <div className="border-r border-b border-[var(--border)] px-5 py-4 lg:border-b-0">
          <div className="text-[12.5px] font-medium text-[var(--text-muted)]">Replied</div>
          <div className="font-mono-num mt-1 text-2xl font-semibold text-[var(--text)]">
            {counts.Replied}
          </div>
          <div className="mt-0.5 text-xs text-[var(--text-muted)]">Agent answered</div>
        </div>
        <div className="border-b border-[var(--border)] px-5 py-4 lg:border-r lg:border-b-0">
          <div className="text-[12.5px] font-medium text-[var(--text-muted)]">Resolved</div>
          <div className="font-mono-num mt-1 text-2xl font-semibold text-[var(--text)]">
            {counts.Resolved}
          </div>
          <div className="mt-0.5 text-xs text-[var(--text-muted)]">Closed tickets</div>
        </div>
        <div className="col-span-2 px-5 py-4 lg:col-span-1">
          <div className="text-[12.5px] font-medium text-[var(--text-muted)]">
            Avg first response
          </div>
          <div className="font-mono-num mt-1 text-2xl font-semibold text-[var(--text)]">
            {avgFirstResponseMs !== null ? formatDurationShort(avgFirstResponseMs) : '—'}
          </div>
          <div className="mt-0.5 text-xs text-[var(--text-muted)]">
            Baseline: {BASELINE_FIRST_RESPONSE_HOURS}h
          </div>
        </div>
      </section>

      <div className="mb-3 flex flex-wrap items-center justify-between gap-3 text-[12.5px] text-[var(--text-muted)]">
        <div className="flex flex-wrap items-center gap-2.5">
          <span>
            UTC clock:{' '}
            <strong className="font-mono-num font-semibold text-[var(--text-secondary)]">
              {formatClockTime(nowMs, 'UTC')}
            </strong>
          </span>
          <span aria-hidden="true">·</span>
          <span>
            Selected zone:{' '}
            <strong className="font-mono-num font-semibold text-[var(--text-secondary)]">
              {formatClockTime(nowMs, tz)}
            </strong>
          </span>
        </div>
        <span>
          Sort:{' '}
          {sortMode === 'priority'
            ? 'Highest priority first'
            : 'Oldest unanswered first'}
        </span>
      </div>

      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <div
          role="group"
          aria-label="Filter tickets by status"
          className="inline-flex max-w-full items-center gap-0.5 overflow-x-auto rounded-md border border-[var(--border)] bg-[var(--surface-subtle)] p-1"
        >
          {STATUS_TABS.map((f) => (
            <button
              key={f}
              type="button"
              onClick={() => setStatusFilter(f)}
              className={`inline-flex shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded px-3 py-1.5 text-[13px] transition-colors ${
                statusFilter === f
                  ? 'bg-[var(--surface)] font-semibold text-[var(--text)] shadow-sm'
                  : 'font-medium text-[var(--text-secondary)] hover:text-[var(--text)]'
              }`}
            >
              <span>{f}</span>
              <span className="font-mono-num text-xs text-[var(--text-muted)]">{counts[f]}</span>
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search ID, name, email, subject"
            aria-label="Search queue"
            className="h-9 w-full rounded-md border border-[var(--border-strong)] bg-[var(--surface)] px-3 text-[13px] text-[var(--text)] focus:border-[var(--accent)] focus:outline-none sm:w-56"
          />

          <select
            aria-label="Sort queue"
            value={sortMode}
            onChange={(e) =>
              setSortMode(e.target.value === 'priority' ? 'priority' : 'oldest_unanswered')
            }
            className="h-9 rounded-md border border-[var(--border-strong)] bg-[var(--surface)] px-2.5 text-[13px] text-[var(--text)] focus:border-[var(--accent)] focus:outline-none"
          >
            <option value="oldest_unanswered">Oldest unanswered</option>
            <option value="priority">Highest priority</option>
          </select>

          <select
            aria-label="Display time zone"
            value={tz}
            onChange={(e) => onChangeTz(e.target.value)}
            className="h-9 rounded-md border border-[var(--border-strong)] bg-[var(--surface)] px-2.5 text-[13px] text-[var(--text)] focus:border-[var(--accent)] focus:outline-none"
          >
            {TIMEZONES.map((z) => (
              <option key={z.value} value={z.value}>
                {z.value === 'local' ? `Local (${resolvedTimeZone('local')})` : z.label}
              </option>
            ))}
          </select>

          <select
            aria-label="SLA target hours"
            value={slaHours}
            onChange={(e) => onChangeSlaHours(Number(e.target.value))}
            className="h-9 rounded-md border border-[var(--border-strong)] bg-[var(--surface)] px-2.5 text-[13px] text-[var(--text)] focus:border-[var(--accent)] focus:outline-none"
          >
            {SLA_OPTIONS.map((h) => (
              <option key={h} value={h}>
                {h}h SLA
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2 overflow-x-auto">
          <span className="shrink-0 text-xs font-medium text-[var(--text-muted)]">Priority:</span>
          <div
            role="group"
            aria-label="Filter tickets by priority"
            className="inline-flex items-center gap-0.5 rounded-md border border-[var(--border)] bg-[var(--surface-subtle)] p-0.5"
          >
            {PRIORITY_TABS.map((p) => (
              <button
                key={p}
                type="button"
                onClick={() => setPriorityFilter(p)}
                className={`inline-flex shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded px-2.5 py-1 text-xs transition-colors ${
                  priorityFilter === p
                    ? 'bg-[var(--surface)] font-semibold text-[var(--text)] shadow-sm'
                    : 'font-medium text-[var(--text-secondary)] hover:text-[var(--text)]'
                }`}
              >
                <span>{p}</span>
                <span className="font-mono-num text-[11px] text-[var(--text-muted)]">
                  {counts[p]}
                </span>
              </button>
            ))}
          </div>
        </div>

        <select
          aria-label="Filter tickets by category"
          value={categoryFilter}
          onChange={(e) => setCategoryFilter(e.target.value as 'All' | TicketCategory)}
          className="h-9 rounded-md border border-[var(--border-strong)] bg-[var(--surface)] px-2.5 text-[13px] text-[var(--text)] focus:border-[var(--accent)] focus:outline-none"
        >
          <option value="All">All categories</option>
          {TICKET_CATEGORIES.map((cat) => (
            <option key={cat} value={cat}>
              {cat}
            </option>
          ))}
        </select>
      </div>

      {loading ? (
        <div className="overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--surface)]">
          {[0, 1, 2, 3].map((i) => (
            <div
              key={i}
              className="flex items-center justify-between gap-6 border-b border-[var(--border)] px-5 py-4 last:border-b-0"
            >
              <div className="h-4 w-20 animate-pulse rounded bg-[var(--surface-subtle)]" />
              <div className="h-4 flex-1 animate-pulse rounded bg-[var(--surface-subtle)]" />
              <div className="h-4 w-16 animate-pulse rounded bg-[var(--surface-subtle)]" />
              <div className="h-4 w-20 animate-pulse rounded bg-[var(--surface-subtle)]" />
            </div>
          ))}
        </div>
      ) : counts.All === 0 ? (
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-6 py-14 text-center">
          <h2 className="font-display text-xl font-bold text-[var(--text)]">Queue is empty</h2>
          <p className="mx-auto mt-2 max-w-[44ch] text-sm text-[var(--text-secondary)]">
            No customer tickets have been submitted yet. New requests appear here categorized and
            prioritized by Gemini automatically.
          </p>
        </div>
      ) : tickets.length === 0 ? (
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-6 py-12 text-center">
          <h2 className="font-display text-lg font-bold text-[var(--text)]">
            No matching tickets
          </h2>
          <p className="mt-1.5 text-sm text-[var(--text-secondary)]">
            Adjust your status, priority, or search filters to view more tickets.
          </p>
          <button
            type="button"
            onClick={() => {
              setStatusFilter('All');
              setPriorityFilter('All');
              setCategoryFilter('All');
              setSearch('');
            }}
            className="mt-4 inline-flex h-9 cursor-pointer items-center rounded-md border border-[var(--border-strong)] bg-[var(--surface)] px-4 text-sm font-semibold text-[var(--text)] hover:bg-[var(--surface-subtle)]"
          >
            Clear Filters
          </button>
        </div>
      ) : (
        <div className="overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--surface)]">
          <div className="hidden overflow-x-auto md:block">
            <table className="w-full border-collapse text-left">
              <thead>
                <tr className="border-b border-[var(--border)] bg-[var(--surface-subtle)] text-xs font-semibold text-[var(--text-muted)]">
                  <th className="whitespace-nowrap px-4 py-3">ID</th>
                  <th className="px-4 py-3">Subject &amp; Customer</th>
                  <th className="whitespace-nowrap px-4 py-3">Priority</th>
                  <th className="whitespace-nowrap px-4 py-3">Status</th>
                  <th className="whitespace-nowrap px-4 py-3">SLA Clock</th>
                  <th className="whitespace-nowrap px-4 py-3">
                    Updated ({tz === 'local' ? 'Local' : tz})
                  </th>
                  <th className="whitespace-nowrap px-4 py-3 text-right">Replies</th>
                </tr>
              </thead>
              <tbody>
                {tickets.map((t) => {
                  const sla = computeSla(t, nowMs, slaHours);
                  const customerWaiting =
                    t.unansweredSince !== null && t.lastAuthorRole === 'customer';
                  return (
                    <tr
                      key={t.id}
                      tabIndex={0}
                      onClick={() => onNavigate(`#/admin/ticket/${encodeURIComponent(t.id)}`)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          onNavigate(`#/admin/ticket/${encodeURIComponent(t.id)}`);
                        }
                      }}
                      className="cursor-pointer border-b border-[var(--border)] transition-colors last:border-b-0 hover:bg-[var(--surface-hover)]"
                    >
                      <td className="font-mono-num whitespace-nowrap px-4 py-3.5 align-top text-[13px] font-semibold text-[var(--accent)]">
                        {t.id}
                      </td>
                      <td className="px-4 py-3.5 align-top">
                        <div className="break-words text-sm font-semibold text-[var(--text)]">
                          {t.subject}
                        </div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[12.5px] text-[var(--text-muted)]">
                          <CategoryText category={t.category} />
                          <span aria-hidden="true">·</span>
                          <span>{t.name}</span>
                          <span aria-hidden="true">·</span>
                          <span>{t.email}</span>
                          {t.orderNumber && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="font-mono-num">{t.orderNumber}</span>
                            </>
                          )}
                          {t.otherViewingCount > 0 && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="font-medium text-[var(--status-open)]">
                                {t.otherViewingCount} agent{t.otherViewingCount > 1 ? 's' : ''}{' '}
                                viewing
                              </span>
                            </>
                          )}
                        </div>
                      </td>
                      <td className="whitespace-nowrap px-4 py-3.5 align-top">
                        <PriorityText priority={t.priority} code={t.priorityCode} />
                        <div className="mt-0.5 text-[11.5px] text-[var(--text-muted)]">
                          {t.prioritySource === 'manual'
                            ? 'Manual override'
                            : t.prioritySource === 'ai'
                              ? 'AI classified'
                              : 'Legacy rule'}
                        </div>
                      </td>
                      <td className="whitespace-nowrap px-4 py-3.5 align-top">
                        <StatusText status={t.status} />
                        {customerWaiting && (
                          <div className="mt-0.5 text-[11.5px] font-medium text-[var(--status-open)]">
                            Customer replied
                          </div>
                        )}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3.5 align-top">
                        <span className={`text-[13px] font-semibold ${slaToneClass(sla.tone)}`}>
                          {sla.label}
                        </span>
                        <div className="mt-0.5 text-[11.5px] text-[var(--text-muted)]">
                          {sla.clockSkew
                            ? 'Clock skew detected'
                            : t.firstResponseAt
                              ? `${sla.durationText} first reply`
                              : `${formatDurationShort(Math.max(0, nowMs - Date.parse(t.createdAt)))} open`}
                        </div>
                      </td>
                      <td className="font-mono-num whitespace-nowrap px-4 py-3.5 align-top text-[12.5px] text-[var(--text-secondary)]">
                        {formatTimestamp(t.updatedAt, tz)}
                      </td>
                      <td className="font-mono-num whitespace-nowrap px-4 py-3.5 text-right align-top text-[13px] text-[var(--text-secondary)]">
                        {t.replyCount}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="divide-y divide-[var(--border)] md:hidden">
            {tickets.map((t) => {
              const sla = computeSla(t, nowMs, slaHours);
              return (
                <a
                  key={t.id}
                  href={`#/admin/ticket/${encodeURIComponent(t.id)}`}
                  onClick={(e) => {
                    e.preventDefault();
                    onNavigate(`#/admin/ticket/${encodeURIComponent(t.id)}`);
                  }}
                  className="block px-4 py-4 no-underline transition-colors hover:bg-[var(--surface-hover)]"
                >
                  <div className="mb-1.5 flex items-center justify-between gap-3">
                    <span className="font-mono-num text-[13px] font-semibold text-[var(--accent)]">
                      {t.id}
                    </span>
                    <StatusText status={t.status} />
                  </div>
                  <div className="text-sm font-semibold text-[var(--text)]">{t.subject}</div>
                  <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[12.5px] text-[var(--text-muted)]">
                    <PriorityText priority={t.priority} code={t.priorityCode} />
                    <span aria-hidden="true">·</span>
                    <CategoryText category={t.category} />
                    <span aria-hidden="true">·</span>
                    <span>{t.name}</span>
                    <span aria-hidden="true">·</span>
                    <span className={`font-medium ${slaToneClass(sla.tone)}`}>{sla.label}</span>
                  </div>
                </a>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
