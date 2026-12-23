import {type FormEvent, useEffect, useMemo, useState} from 'react';
import {ApiError, api} from '../api.ts';
import type {TicketStatus, TicketSummary} from '../types.ts';
import {formatRelative, formatTimestamp} from '../utils/time.ts';
import {CategoryText, PriorityText, StatusText} from './StatusLabels.tsx';

interface MyTicketsViewProps {
  onNavigate: (hash: string) => void;
}

const STATUS_FILTERS: Array<'All' | TicketStatus> = ['All', 'Open', 'Replied', 'Resolved'];

export function MyTicketsView({onNavigate}: MyTicketsViewProps) {
  const [tickets, setTickets] = useState<TicketSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<'All' | TicketStatus>('All');
  const [search, setSearch] = useState('');
  const [lookupId, setLookupId] = useState('');

  async function loadTickets() {
    setLoading(true);
    setError(null);
    try {
      const res = await api.listMyTickets();
      setTickets(res.tickets);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not load your tickets.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadTickets();
  }, []);

  const counts = useMemo(() => {
    const map = {All: tickets.length, Open: 0, Replied: 0, Resolved: 0};
    for (const t of tickets) {
      map[t.status]++;
    }
    return map;
  }, [tickets]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return tickets.filter((t) => {
      if (statusFilter !== 'All' && t.status !== statusFilter) return false;
      if (!q) return true;
      return `${t.id} ${t.subject} ${t.orderNumber} ${t.category} ${t.priority} ${t.priorityCode}`
        .toLowerCase()
        .includes(q);
    });
  }, [tickets, statusFilter, search]);

  function handleLookup(e: FormEvent) {
    e.preventDefault();
    const id = lookupId.trim();
    if (!id) return;
    onNavigate(`#/ticket/${encodeURIComponent(id)}`);
  }

  const nowMs = Date.now();

  return (
    <div>
      <div className="mb-6 flex flex-wrap items-end justify-between gap-5">
        <div>
          <h1 className="font-display text-balance text-3xl font-bold tracking-tight text-[var(--text)]">
            My Tickets
          </h1>
          <p className="mt-2 text-[15px] text-[var(--text-secondary)]">
            Showing only tickets submitted by your account ({tickets.length}). Click any row to
            read updates or send a reply.
          </p>
        </div>

        <form onSubmit={handleLookup} className="flex w-full max-w-[320px] items-center gap-2">
          <label htmlFor="myLookup" className="sr-only">
            Look up ticket by ID
          </label>
          <input
            id="myLookup"
            type="text"
            maxLength={24}
            value={lookupId}
            onChange={(e) => setLookupId(e.target.value)}
            placeholder="Find ID (e.g. ORB-10234)"
            className="font-mono-num h-10 min-w-0 flex-1 rounded-md border border-[var(--border-strong)] bg-[var(--surface)] px-3 text-sm text-[var(--text)] focus:border-[var(--accent)] focus:outline-none"
          />
          <button
            type="submit"
            className="inline-flex h-10 shrink-0 cursor-pointer items-center whitespace-nowrap rounded-md border border-[var(--border-strong)] bg-[var(--surface)] px-4 text-sm font-semibold text-[var(--text)] hover:bg-[var(--surface-subtle)]"
          >
            Find
          </button>
        </form>
      </div>

      {error && (
        <div
          role="alert"
          className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[var(--danger-border)] bg-[var(--danger-bg)] px-4 py-3 text-sm text-[var(--danger)]"
        >
          <span>{error}</span>
          <button
            type="button"
            onClick={loadTickets}
            className="cursor-pointer font-semibold underline"
          >
            Retry
          </button>
        </div>
      )}

      {tickets.length > 0 && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div
            role="group"
            aria-label="Filter tickets by status"
            className="inline-flex max-w-full items-center gap-0.5 overflow-x-auto rounded-md border border-[var(--border)] bg-[var(--surface-subtle)] p-1"
          >
            {STATUS_FILTERS.map((f) => (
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

          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search subject, ID, order"
            aria-label="Search your tickets"
            className="h-9 w-full rounded-md border border-[var(--border-strong)] bg-[var(--surface)] px-3 text-[13px] text-[var(--text)] focus:border-[var(--accent)] focus:outline-none sm:w-64"
          />
        </div>
      )}

      {loading ? (
        <div className="overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--surface)]">
          {[0, 1, 2].map((i) => (
            <div
              key={i}
              className="flex items-center justify-between gap-6 border-b border-[var(--border)] px-5 py-4 last:border-b-0"
            >
              <div className="h-4 w-20 animate-pulse rounded bg-[var(--surface-subtle)]" />
              <div className="h-4 flex-1 animate-pulse rounded bg-[var(--surface-subtle)]" />
              <div className="h-4 w-16 animate-pulse rounded bg-[var(--surface-subtle)]" />
              <div className="hidden h-4 w-28 animate-pulse rounded bg-[var(--surface-subtle)] sm:block" />
            </div>
          ))}
        </div>
      ) : tickets.length === 0 ? (
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-6 py-14 text-center">
          <h2 className="font-display text-xl font-bold text-[var(--text)]">
            No tickets submitted yet
          </h2>
          <p className="mx-auto mt-2 max-w-[44ch] text-sm text-[var(--text-secondary)]">
            When you submit a support request while signed in, it appears here so you can track
            status, priority, and agent replies.
          </p>
          <button
            type="button"
            onClick={() => onNavigate('#/')}
            className="mt-5 inline-flex h-10 cursor-pointer items-center whitespace-nowrap rounded-md bg-[var(--accent)] px-5 text-sm font-semibold text-[var(--accent-fg)] hover:bg-[var(--accent-hover)]"
          >
            Submit Your First Ticket
          </button>
        </div>
      ) : filtered.length === 0 ? (
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-6 py-12 text-center">
          <h2 className="font-display text-lg font-bold text-[var(--text)]">
            No matching tickets
          </h2>
          <p className="mt-1.5 text-sm text-[var(--text-secondary)]">
            Try clearing your filter or search terms.
          </p>
          <button
            type="button"
            onClick={() => {
              setStatusFilter('All');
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
                  <th className="whitespace-nowrap px-5 py-3">Ticket ID</th>
                  <th className="px-5 py-3">Subject</th>
                  <th className="whitespace-nowrap px-5 py-3">Priority</th>
                  <th className="whitespace-nowrap px-5 py-3">Status</th>
                  <th className="whitespace-nowrap px-5 py-3 text-right">Last Updated</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((t) => (
                  <tr
                    key={t.id}
                    tabIndex={0}
                    onClick={() => onNavigate(`#/ticket/${encodeURIComponent(t.id)}`)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        onNavigate(`#/ticket/${encodeURIComponent(t.id)}`);
                      }
                    }}
                    className="cursor-pointer border-b border-[var(--border)] transition-colors last:border-b-0 hover:bg-[var(--surface-hover)]"
                  >
                    <td className="font-mono-num whitespace-nowrap px-5 py-4 align-top text-[13px] font-semibold text-[var(--accent)]">
                      {t.id}
                    </td>
                    <td className="px-5 py-4 align-top">
                      <div className="break-words text-sm font-semibold text-[var(--text)]">
                        {t.subject}
                      </div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[12.5px] text-[var(--text-muted)]">
                        <CategoryText category={t.category} />
                        {t.orderNumber && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono-num">Order {t.orderNumber}</span>
                          </>
                        )}
                        <span aria-hidden="true">·</span>
                        <span>
                          {t.replyCount} {t.replyCount === 1 ? 'reply' : 'replies'}
                        </span>
                        {t.lastAuthorRole === 'agent' && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="text-[var(--status-replied)]">Agent responded</span>
                          </>
                        )}
                      </div>
                    </td>
                    <td className="whitespace-nowrap px-5 py-4 align-top">
                      <PriorityText priority={t.priority} code={t.priorityCode} />
                    </td>
                    <td className="whitespace-nowrap px-5 py-4 align-top">
                      <StatusText status={t.status} />
                    </td>
                    <td className="font-mono-num whitespace-nowrap px-5 py-4 text-right align-top text-[12.5px] text-[var(--text-secondary)]">
                      <div>{formatTimestamp(t.updatedAt, 'local')}</div>
                      <div className="mt-0.5 text-[11.5px] text-[var(--text-muted)]">
                        {formatRelative(t.updatedAt, nowMs)}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="divide-y divide-[var(--border)] md:hidden">
            {filtered.map((t) => (
              <a
                key={t.id}
                href={`#/ticket/${encodeURIComponent(t.id)}`}
                onClick={(e) => {
                  e.preventDefault();
                  onNavigate(`#/ticket/${encodeURIComponent(t.id)}`);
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
                  <span>Updated {formatRelative(t.updatedAt, nowMs)}</span>
                </div>
              </a>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
