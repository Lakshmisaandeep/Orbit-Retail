import {RefreshCw, Sparkles} from 'lucide-react';
import {type FormEvent, useCallback, useEffect, useRef, useState} from 'react';
import {ApiError, api} from '../api.ts';
import type {
  PresenceViewer,
  TicketDetail,
  TicketPriority,
  UserProfile,
} from '../types.ts';
import {
  SLA_OPTIONS,
  TIMEZONES,
  computeSla,
  formatClockTime,
  formatDurationShort,
  formatRelative,
  formatTimestamp,
  formatUtcFull,
  resolvedTimeZone,
} from '../utils/time.ts';
import {CategoryText, PriorityText, StatusText, slaToneClass} from './StatusLabels.tsx';

interface TicketDetailViewProps {
  ticketId: string;
  perspective: 'customer' | 'admin';
  profile: UserProfile;
  tz: string;
  slaHours: number;
  onChangeTz: (tz: string) => void;
  onChangeSlaHours: (hours: number) => void;
  onNavigate: (hash: string) => void;
  onToast: (message: string) => void;
}

const PRIORITIES: TicketPriority[] = ['Urgent', 'High', 'Medium', 'Low'];
const REPLY_MAX = 2000;

interface ConflictState {
  latest: TicketDetail;
  action:
    | {kind: 'reply'; body: string}
    | {kind: 'status'; status: 'Open' | 'Resolved'}
    | {kind: 'priority'; priority?: TicketPriority; resetToRule?: boolean; note?: string};
}

export function TicketDetailView({
  ticketId,
  perspective,
  profile,
  tz,
  slaHours,
  onChangeTz,
  onChangeSlaHours,
  onNavigate,
  onToast,
}: TicketDetailViewProps) {
  const isAgentView = perspective === 'admin' && profile.role === 'agent';
  const [ticket, setTicket] = useState<TicketDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [replyBody, setReplyBody] = useState('');
  const [replyError, setReplyError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [mutatingStatus, setMutatingStatus] = useState(false);
  const [priorityChoice, setPriorityChoice] = useState<TicketPriority>('Medium');
  const [priorityNote, setPriorityNote] = useState('');
  const [savingPriority, setSavingPriority] = useState(false);
  const [otherViewers, setOtherViewers] = useState<PresenceViewer[]>([]);
  const [conflict, setConflict] = useState<ConflictState | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const tabIdRef = useRef<string>(`tab-${Math.random().toString(36).slice(2, 10)}`);
  const replyTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const autoSuggestedTicketRef = useRef<string | null>(null);

  type ReplyTone = 'professional' | 'empathetic' | 'concise';
  const [replyTone, setReplyTone] = useState<ReplyTone>('professional');
  const [suggestedReply, setSuggestedReply] = useState<string | null>(null);
  const [suggestLoading, setSuggestLoading] = useState(false);
  const [suggestError, setSuggestError] = useState<string | null>(null);
  const [suggestionDismissed, setSuggestionDismissed] = useState(false);

  const backHref = isAgentView ? '#/admin' : '#/my-tickets';
  const backLabel = isAgentView ? 'Back to Agent Queue' : 'Back to My Tickets';
  const displayTz = isAgentView ? tz : 'local';

  const loadTicket = useCallback(async () => {
    setLoading(true);
    setNotFound(false);
    setError(null);
    setConflict(null);
    try {
      const res = await api.getTicket(ticketId);
      setTicket(res.ticket);
      setPriorityChoice(res.ticket.priority);
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        setNotFound(true);
        setTicket(null);
      } else {
        setError(err instanceof ApiError ? err.message : 'Could not load ticket.');
      }
    } finally {
      setLoading(false);
    }
  }, [ticketId]);

  const activeTicketIdRef = useRef(ticketId);
  activeTicketIdRef.current = ticketId;

  const fetchSuggestion = useCallback(
    async (targetId: string, tone: ReplyTone) => {
      setSuggestLoading(true);
      setSuggestError(null);
      setSuggestionDismissed(false);
      try {
        const res = await api.suggestReply(targetId, tone);
        if (activeTicketIdRef.current.trim().toUpperCase() === targetId.trim().toUpperCase()) {
          setSuggestedReply(res.suggestion);
        }
      } catch (err) {
        if (activeTicketIdRef.current.trim().toUpperCase() === targetId.trim().toUpperCase()) {
          setSuggestError(
            err instanceof ApiError ? err.message : 'Could not generate reply suggestion.',
          );
        }
      } finally {
        if (activeTicketIdRef.current.trim().toUpperCase() === targetId.trim().toUpperCase()) {
          setSuggestLoading(false);
        }
      }
    },
    [],
  );

  useEffect(() => {
    setSuggestedReply(null);
    setSuggestError(null);
    setSuggestionDismissed(false);
    autoSuggestedTicketRef.current = null;
    loadTicket();
  }, [loadTicket]);

  // Automatically draft a reply suggestion when an agent opens an unanswered ticket
  useEffect(() => {
    if (loading || !ticket || !isAgentView) return;
    if (ticket.id.toUpperCase() !== ticketId.trim().toUpperCase()) return;
    if (ticket.status === 'Resolved' || ticket.lastAuthorRole === 'agent') return;
    if (autoSuggestedTicketRef.current === ticket.id) return;
    autoSuggestedTicketRef.current = ticket.id;
    void fetchSuggestion(ticket.id, replyTone);
  }, [loading, ticket, ticketId, isAgentView, replyTone, fetchSuggestion]);

  // Live 1-second tick for UTC & IANA SLA clock (React updates text nodes only; textarea focus stays intact)
  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  // Multi-agent presence heartbeat
  useEffect(() => {
    if (!isAgentView || !ticket) return;
    const tabId = tabIdRef.current;
    let active = true;

    async function ping() {
      try {
        const res = await api.heartbeatPresence(ticket!.id, tabId);
        if (active) setOtherViewers(res.others);
      } catch {
        // Presence is advisory; ignore transient errors
      }
    }

    ping();
    const interval = window.setInterval(ping, 5000);
    return () => {
      active = false;
      window.clearInterval(interval);
      api.clearPresence(ticket.id, tabId).catch(() => {});
    };
  }, [isAgentView, ticket?.id]);

  async function executeReply(body: string, expectedUpdatedAt?: string) {
    if (!ticket || sending) return;
    setSending(true);
    setReplyError(null);
    try {
      const res = await api.addReply(ticket.id, {body, expectedUpdatedAt});
      const wasResolved = ticket.status === 'Resolved';
      setTicket(res.ticket);
      setPriorityChoice(res.ticket.priority);
      setReplyBody('');
      setSuggestedReply(null);
      setSuggestError(null);
      setConflict(null);
      onToast(
        isAgentView
          ? 'Reply sent (status: Replied)'
          : wasResolved
            ? 'Reply sent and ticket reopened'
            : 'Follow-up reply sent',
      );
    } catch (err) {
      if (err instanceof ApiError && err.status === 409 && err.ticket) {
        setConflict({latest: err.ticket, action: {kind: 'reply', body}});
      } else {
        setReplyError(err instanceof ApiError ? err.message : 'Could not send reply.');
      }
    } finally {
      setSending(false);
    }
  }

  function handleReplySubmit(e: FormEvent) {
    e.preventDefault();
    const trimmed = replyBody.trim();
    if (!trimmed) {
      setReplyError('Write a reply before sending.');
      return;
    }
    if (trimmed.length > REPLY_MAX) {
      setReplyError(`Reply must be ${REPLY_MAX} characters or fewer.`);
      return;
    }
    if (!ticket) return;
    executeReply(trimmed, ticket.updatedAt);
  }

  async function executeStatusChange(
    nextStatus: 'Open' | 'Resolved',
    expectedUpdatedAt?: string,
  ) {
    if (!ticket || mutatingStatus) return;
    setMutatingStatus(true);
    setError(null);
    try {
      const res = await api.updateTicketStatus(ticket.id, {
        status: nextStatus,
        expectedUpdatedAt,
      });
      setTicket(res.ticket);
      setConflict(null);
      onToast(nextStatus === 'Resolved' ? 'Ticket marked as Resolved' : 'Ticket reopened');
    } catch (err) {
      if (err instanceof ApiError && err.status === 409 && err.ticket) {
        setConflict({latest: err.ticket, action: {kind: 'status', status: nextStatus}});
      } else {
        setError(err instanceof ApiError ? err.message : 'Could not update ticket status.');
      }
    } finally {
      setMutatingStatus(false);
    }
  }

  async function executePriorityUpdate(
    payload: {priority?: TicketPriority; resetToRule?: boolean; note?: string},
    expectedUpdatedAt?: string,
  ) {
    if (!ticket || savingPriority) return;
    setSavingPriority(true);
    setError(null);
    try {
      const res = await api.updateTicketPriority(ticket.id, {
        ...payload,
        expectedUpdatedAt,
      });
      setTicket(res.ticket);
      setPriorityChoice(res.ticket.priority);
      setPriorityNote('');
      setConflict(null);
      onToast(
        payload.resetToRule
          ? `Re-classified as ${res.ticket.category} · ${res.ticket.priorityCode}`
          : `Priority updated to ${res.ticket.priorityCode} · ${res.ticket.priority}`,
      );
    } catch (err) {
      if (err instanceof ApiError && err.status === 409 && err.ticket) {
        setConflict({latest: err.ticket, action: {kind: 'priority', ...payload}});
      } else {
        setError(err instanceof ApiError ? err.message : 'Could not update priority.');
      }
    } finally {
      setSavingPriority(false);
    }
  }

  function handleReviewLatest() {
    if (!conflict) return;
    setTicket(conflict.latest);
    setPriorityChoice(conflict.latest.priority);
    setConflict(null);
    onToast('Loaded latest ticket thread');
  }

  function handleApplyOnLatest() {
    if (!conflict) return;
    const {latest, action} = conflict;
    setTicket(latest);
    setConflict(null);
    if (action.kind === 'reply') {
      executeReply(action.body, latest.updatedAt);
    } else if (action.kind === 'status') {
      executeStatusChange(action.status, latest.updatedAt);
    } else if (action.kind === 'priority') {
      executePriorityUpdate(
        {priority: action.priority, resetToRule: action.resetToRule, note: action.note},
        latest.updatedAt,
      );
    }
  }

  if (perspective === 'admin' && profile.role !== 'agent') {
    return (
      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-6 py-14 text-center">
        <h1 className="font-display text-2xl font-bold text-[var(--text)]">Agent access required</h1>
        <p className="mt-2 text-sm text-[var(--text-secondary)]">
          Sign in with a support agent account to access the agent ticket workspace.
        </p>
        <button
          type="button"
          onClick={() => onNavigate('#/my-tickets')}
          className="mt-5 inline-flex h-10 cursor-pointer items-center rounded-md bg-[var(--accent)] px-5 text-sm font-semibold text-[var(--accent-fg)]"
        >
          Back to My Tickets
        </button>
      </div>
    );
  }

  if (loading) {
    return (
      <div>
        <div className="mb-5 h-5 w-36 animate-pulse rounded bg-[var(--surface-subtle)]" />
        <div className="grid grid-cols-1 gap-7 lg:grid-cols-[1.65fr_0.9fr]">
          <div className="space-y-4">
            <div className="h-8 w-3/4 animate-pulse rounded bg-[var(--surface-subtle)]" />
            <div className="h-36 animate-pulse rounded-xl bg-[var(--surface)] border border-[var(--border)]" />
            <div className="h-32 animate-pulse rounded-xl bg-[var(--surface)] border border-[var(--border)]" />
          </div>
          <div className="h-80 animate-pulse rounded-xl bg-[var(--surface)] border border-[var(--border)]" />
        </div>
      </div>
    );
  }

  if (notFound || !ticket) {
    return (
      <div>
        <a
          href={backHref}
          onClick={(e) => {
            e.preventDefault();
            onNavigate(backHref);
          }}
          className="mb-5 inline-flex items-center gap-1.5 text-sm font-medium text-[var(--text-secondary)] hover:text-[var(--text)]"
        >
          &larr; {backLabel}
        </a>
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-6 py-14 text-center">
          <h1 className="font-display text-2xl font-bold text-[var(--text)]">Ticket not found</h1>
          <p className="mx-auto mt-2 max-w-[46ch] text-sm text-[var(--text-secondary)]">
            No accessible ticket matching <span className="font-mono-num">{ticketId}</span> was
            found for your account.
          </p>
          <div className="mt-6 flex flex-wrap justify-center gap-3">
            <button
              type="button"
              onClick={() => onNavigate(backHref)}
              className="inline-flex h-10 cursor-pointer items-center rounded-md bg-[var(--accent)] px-5 text-sm font-semibold text-[var(--accent-fg)]"
            >
              {backLabel}
            </button>
            <button
              type="button"
              onClick={() => onNavigate('#/')}
              className="inline-flex h-10 cursor-pointer items-center rounded-md border border-[var(--border-strong)] bg-[var(--surface)] px-5 text-sm font-semibold text-[var(--text)]"
            >
              Submit a Ticket
            </button>
          </div>
        </div>
      </div>
    );
  }

  const sla = computeSla(ticket, nowMs, slaHours);
  const slaHeading =
    sla.kind === 'responded'
      ? 'First response time'
      : sla.kind === 'overdue'
        ? 'SLA overdue by'
        : sla.kind === 'resolved'
          ? 'First response'
          : 'Time left to SLA';
  const slaValue =
    sla.kind === 'overdue'
      ? sla.remainingText
      : sla.kind === 'responded'
        ? sla.fullDurationText
        : sla.remainingText || '—';

  return (
    <div>
      <a
        href={backHref}
        onClick={(e) => {
          e.preventDefault();
          onNavigate(backHref);
        }}
        className="mb-4 inline-flex items-center gap-1.5 text-sm font-medium text-[var(--text-secondary)] hover:text-[var(--text)]"
      >
        &larr; {backLabel}
      </a>

      {error && (
        <div
          role="alert"
          className="mb-5 rounded-lg border border-[var(--danger-border)] bg-[var(--danger-bg)] px-4 py-3 text-sm text-[var(--danger)]"
        >
          {error}
        </div>
      )}

      {isAgentView && otherViewers.length > 0 && (
        <div
          role="alert"
          className="mb-5 rounded-lg border border-[var(--warn-border)] bg-[var(--warn-bg)] px-4 py-3.5 text-sm text-[var(--warn)]"
        >
          <p className="font-semibold">Multiple agents viewing this ticket</p>
          <p className="mt-0.5 text-[13.5px]">
            Also viewing right now:{' '}
            {otherViewers
              .map(
                (v) =>
                  `${v.name} (since ${formatClockTime(Date.parse(v.openedAt), displayTz)})`,
              )
              .join(', ')}
            . Coordinate before replying to avoid duplicate responses.
          </p>
        </div>
      )}

      {conflict && (
        <div
          role="alert"
          className="mb-5 rounded-lg border border-[var(--warn-border)] bg-[var(--warn-bg)] px-4 py-4 text-sm text-[var(--warn)]"
        >
          <p className="font-semibold">Ticket updated while you had it open</p>
          <p className="mt-0.5 text-[13.5px]">
            Latest status is <strong>{conflict.latest.status}</strong>, priority{' '}
            <strong>{conflict.latest.priority}</strong> (updated{' '}
            {formatTimestamp(conflict.latest.updatedAt, displayTz)}). Your draft reply is kept
            safe.
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={handleReviewLatest}
              className="inline-flex h-8 cursor-pointer items-center rounded-md bg-[var(--accent)] px-3 text-xs font-semibold text-[var(--accent-fg)]"
            >
              Review Latest Thread
            </button>
            <button
              type="button"
              onClick={handleApplyOnLatest}
              className="inline-flex h-8 cursor-pointer items-center rounded-md border border-[var(--border-strong)] bg-[var(--surface)] px-3 text-xs font-semibold text-[var(--text)]"
            >
              Apply on Latest
            </button>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 items-start gap-7 lg:grid-cols-[1.65fr_0.9fr]">
        <div>
          <div className="mb-2.5 flex flex-wrap items-start justify-between gap-4">
            <h1 className="font-display break-words text-2xl font-bold tracking-tight text-[var(--text)] sm:text-[28px]">
              {ticket.subject}
            </h1>
            {isAgentView &&
              (ticket.status === 'Resolved' ? (
                <button
                  type="button"
                  disabled={mutatingStatus}
                  onClick={() => executeStatusChange('Open', ticket.updatedAt)}
                  className="inline-flex h-9 shrink-0 cursor-pointer items-center whitespace-nowrap rounded-md border border-[var(--border-strong)] bg-[var(--surface)] px-3.5 text-[13px] font-semibold text-[var(--text)] hover:bg-[var(--surface-subtle)] disabled:opacity-60"
                >
                  {mutatingStatus ? 'Updating...' : 'Reopen Ticket'}
                </button>
              ) : (
                <button
                  type="button"
                  disabled={mutatingStatus}
                  onClick={() => executeStatusChange('Resolved', ticket.updatedAt)}
                  className="inline-flex h-9 shrink-0 cursor-pointer items-center whitespace-nowrap rounded-md border border-[var(--border-strong)] bg-[var(--surface)] px-3.5 text-[13px] font-semibold text-[var(--text)] hover:bg-[var(--surface-subtle)] disabled:opacity-60"
                >
                  {mutatingStatus ? 'Updating...' : 'Mark as Resolved'}
                </button>
              ))}
          </div>

          <div className="mb-6 flex flex-wrap items-center gap-2 text-[13.5px] text-[var(--text-secondary)]">
            <span className="font-mono-num font-semibold text-[var(--text)]">{ticket.id}</span>
            <span aria-hidden="true" className="text-[var(--text-muted)]">
              ·
            </span>
            <StatusText status={ticket.status} />
            <span aria-hidden="true" className="text-[var(--text-muted)]">
              ·
            </span>
            <PriorityText priority={ticket.priority} code={ticket.priorityCode} />
            <span aria-hidden="true" className="text-[var(--text-muted)]">
              ·
            </span>
            <CategoryText category={ticket.category} />
            {ticket.orderNumber && (
              <>
                <span aria-hidden="true" className="text-[var(--text-muted)]">
                  ·
                </span>
                <span className="font-mono-num">Order {ticket.orderNumber}</span>
              </>
            )}
            <span aria-hidden="true" className="text-[var(--text-muted)]">
              ·
            </span>
            <span>Updated {formatRelative(ticket.updatedAt, nowMs)}</span>
          </div>

          <div className="space-y-4">
            <article className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5">
              <div className="mb-2.5 flex flex-wrap items-baseline justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2 text-[13.5px]">
                  <span className="font-semibold text-[var(--text)]">{ticket.name}</span>
                  <span aria-hidden="true" className="text-[var(--text-muted)]">
                    ·
                  </span>
                  <span className="text-xs text-[var(--text-muted)]">
                    Customer · Original request
                  </span>
                </div>
                <time
                  dateTime={ticket.createdAt}
                  className="font-mono-num text-xs text-[var(--text-muted)]"
                >
                  {formatTimestamp(ticket.createdAt, displayTz)}
                </time>
              </div>
              <p className="whitespace-pre-wrap break-words text-[15px] leading-relaxed text-[var(--text)]">
                {ticket.message}
              </p>
            </article>

            {ticket.replies.map((reply) => {
              const isAgent = reply.author === 'agent';
              return (
                <article
                  key={reply.id}
                  className={`rounded-xl border p-5 ${
                    isAgent
                      ? 'border-[var(--accent-border)] bg-[var(--accent-tint)]'
                      : 'border-[var(--border)] bg-[var(--surface)]'
                  }`}
                >
                  <div className="mb-2.5 flex flex-wrap items-baseline justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2 text-[13.5px]">
                      <span className="font-semibold text-[var(--text)]">
                        {isAgent ? reply.authorName || 'Orbit Retail Support' : reply.authorName}
                      </span>
                      <span aria-hidden="true" className="text-[var(--text-muted)]">
                        ·
                      </span>
                      <span className="text-xs text-[var(--text-muted)]">
                        {isAgent ? 'Support agent' : 'Customer follow-up'}
                      </span>
                    </div>
                    <time
                      dateTime={reply.createdAt}
                      className="font-mono-num text-xs text-[var(--text-muted)]"
                    >
                      {formatTimestamp(reply.createdAt, displayTz)}
                    </time>
                  </div>
                  <p className="whitespace-pre-wrap break-words text-[15px] leading-relaxed text-[var(--text)]">
                    {reply.body}
                  </p>
                </article>
              );
            })}
          </div>

          <section className="mt-6 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5">
            <div className="mb-4 rounded-lg border border-[var(--border)] bg-[var(--surface-subtle)] p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-[13px] font-semibold text-[var(--text)]">
                  <Sparkles className="h-3.5 w-3.5 text-[var(--accent)]" />
                  <span>{isAgentView ? 'AI reply suggestion' : 'AI follow-up suggestion'}</span>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <select
                    aria-label="Suggestion tone"
                    value={replyTone}
                    onChange={(e) => {
                      const nextTone = e.target.value as ReplyTone;
                      setReplyTone(nextTone);
                      if (suggestedReply && !suggestLoading) {
                        void fetchSuggestion(ticket.id, nextTone);
                      }
                    }}
                    className="h-8 rounded-md border border-[var(--border-strong)] bg-[var(--surface)] px-2 text-xs text-[var(--text)] focus:border-[var(--accent)] focus:outline-none"
                  >
                    <option value="professional">Professional</option>
                    <option value="empathetic">Empathetic</option>
                    <option value="concise">Concise</option>
                  </select>

                  <button
                    type="button"
                    disabled={suggestLoading}
                    onClick={() => fetchSuggestion(ticket.id, replyTone)}
                    className="inline-flex h-8 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-md border border-[var(--border-strong)] bg-[var(--surface)] px-3 text-xs font-semibold text-[var(--text)] hover:bg-[var(--surface-hover)] disabled:opacity-60"
                  >
                    <RefreshCw className={`h-3 w-3 ${suggestLoading ? 'animate-spin' : ''}`} />
                    {suggestLoading
                      ? 'Drafting...'
                      : suggestedReply && !suggestionDismissed
                        ? 'Regenerate'
                        : 'Suggest Reply'}
                  </button>
                </div>
              </div>

              {suggestLoading && (
                <p className="mt-2.5 text-xs text-[var(--text-muted)]">
                  Reading the ticket thread and drafting a reply for you to review...
                </p>
              )}

              {!suggestLoading && suggestError && (
                <p role="alert" className="mt-2.5 text-xs text-[var(--danger)]">
                  {suggestError}
                </p>
              )}

              {!suggestLoading && !suggestError && suggestedReply && !suggestionDismissed && (
                <div className="mt-3">
                  <div className="max-h-56 overflow-y-auto whitespace-pre-wrap break-words rounded-md border border-[var(--border)] bg-[var(--surface)] px-3.5 py-2.5 text-[13.5px] leading-relaxed text-[var(--text)]">
                    {suggestedReply}
                  </div>
                  <div className="mt-2.5 flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setReplyBody(suggestedReply);
                        setReplyError(null);
                        setSuggestionDismissed(true);
                        window.requestAnimationFrame(() => replyTextareaRef.current?.focus());
                      }}
                      className="inline-flex h-8 cursor-pointer items-center rounded-md bg-[var(--accent)] px-3 text-xs font-semibold text-[var(--accent-fg)] hover:bg-[var(--accent-hover)]"
                    >
                      {replyBody.trim().length > 0 ? 'Replace Draft' : 'Use Suggested Reply'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setSuggestionDismissed(true)}
                      className="inline-flex h-8 cursor-pointer items-center rounded-md px-2.5 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text)]"
                    >
                      Dismiss
                    </button>
                    <span className="text-[11.5px] text-[var(--text-muted)]">
                      Review and edit before sending.
                    </span>
                  </div>
                </div>
              )}

              {!suggestLoading && !suggestError && (!suggestedReply || suggestionDismissed) && (
                <p className="mt-2 text-xs text-[var(--text-muted)]">
                  Click <strong>Suggest Reply</strong> to generate a draft based on this ticket.
                  Nothing is sent until you review it and click Send Reply.
                </p>
              )}
            </div>

            <form onSubmit={handleReplySubmit} noValidate>
              <div className="mb-1.5 flex items-baseline justify-between gap-3">
                <label
                  htmlFor="replyBody"
                  className="text-[13px] font-semibold text-[var(--text)]"
                >
                  {isAgentView ? 'Reply to customer' : 'Add a follow-up reply'}
                </label>
                <span
                  className={`font-mono-num text-xs ${
                    replyBody.length >= REPLY_MAX
                      ? 'text-[var(--danger)]'
                      : 'text-[var(--text-muted)]'
                  }`}
                >
                  {replyBody.length} / {REPLY_MAX}
                </span>
              </div>

              {!isAgentView && ticket.status === 'Resolved' && (
                <p className="mb-2 text-xs text-[var(--text-muted)]">
                  This ticket is currently Resolved. Sending a follow-up reply will reopen it for
                  our support team.
                </p>
              )}

              <textarea
                ref={replyTextareaRef}
                id="replyBody"
                maxLength={REPLY_MAX}
                rows={4}
                value={replyBody}
                onChange={(e) => setReplyBody(e.target.value)}
                onKeyDown={(e) => {
                  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                    e.preventDefault();
                    const trimmed = replyBody.trim();
                    if (trimmed) executeReply(trimmed, ticket.updatedAt);
                  }
                }}
                placeholder={
                  isAgentView
                    ? 'Write a clear reply. Sending sets status to Replied.'
                    : 'Share any additional details or follow-up questions.'
                }
                className="w-full resize-y rounded-md border border-[var(--border-strong)] bg-[var(--surface)] px-3 py-2.5 text-sm text-[var(--text)] focus:border-[var(--accent)] focus:outline-none"
              />

              {replyError && (
                <p role="alert" className="mt-1.5 text-xs text-[var(--danger)]">
                  {replyError}
                </p>
              )}

              <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border)] pt-3.5">
                <span className="text-xs text-[var(--text-muted)]">
                  {isAgentView && !ticket.firstResponseAt
                    ? 'Sending records firstResponseAt in UTC.'
                    : 'Press Ctrl+Enter (or Cmd+Enter) to send.'}
                </span>
                <button
                  type="submit"
                  disabled={sending}
                  aria-busy={sending}
                  className="inline-flex h-10 shrink-0 cursor-pointer items-center whitespace-nowrap rounded-md bg-[var(--accent)] px-5 text-sm font-semibold text-[var(--accent-fg)] hover:bg-[var(--accent-hover)] disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {sending ? 'Sending...' : 'Send Reply'}
                </button>
              </div>
            </form>
          </section>
        </div>

        <aside className="space-y-5">
          <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5">
            <dl className="space-y-3.5">
              {isAgentView && (
                <div className="border-b border-[var(--border)] pb-3.5">
                  <dt className="text-xs font-medium text-[var(--text-muted)]">
                    {slaHeading} ({slaHours}h target)
                  </dt>
                  <dd className={`font-mono-num mt-0.5 text-xl font-semibold ${slaToneClass(sla.tone)}`}>
                    {slaValue}
                  </dd>
                  <dd className="mt-0.5 text-xs text-[var(--text-muted)]">
                    {sla.clockSkew
                      ? 'Clock skew detected (created time ahead of system clock).'
                      : sla.detail}
                  </dd>
                </div>
              )}

              <div className="border-b border-[var(--border)] pb-3.5">
                <dt className="text-xs font-medium text-[var(--text-muted)]">Category</dt>
                <dd className="mt-0.5 text-sm font-semibold text-[var(--text)]">
                  {ticket.category}
                </dd>
              </div>

              <div className="border-b border-[var(--border)] pb-3.5">
                <dt className="text-xs font-medium text-[var(--text-muted)]">Priority</dt>
                <dd className="mt-0.5 flex flex-wrap items-center gap-2">
                  <PriorityText priority={ticket.priority} code={ticket.priorityCode} />
                  <span className="text-xs text-[var(--text-muted)]">
                    {ticket.prioritySource === 'manual'
                      ? 'Manual override'
                      : ticket.prioritySource === 'ai'
                        ? 'AI classified'
                        : 'Legacy rule'}
                  </span>
                </dd>
                <dd className="mt-1 text-xs leading-snug text-[var(--text-secondary)]">
                  {ticket.priorityReason}
                </dd>
              </div>

              {isAgentView && (
                <div className="border-b border-[var(--border)] pb-3.5">
                  <dt className="mb-2 text-xs font-medium text-[var(--text-muted)]">
                    Override priority
                  </dt>
                  <dd className="space-y-2">
                    <select
                      aria-label="Select ticket priority"
                      value={priorityChoice}
                      onChange={(e) => setPriorityChoice(e.target.value as TicketPriority)}
                      className="h-9 w-full rounded-md border border-[var(--border-strong)] bg-[var(--surface)] px-2.5 text-sm text-[var(--text)] focus:border-[var(--accent)] focus:outline-none"
                    >
                      {PRIORITIES.map((p) => (
                        <option key={p} value={p}>
                          {p}
                        </option>
                      ))}
                    </select>
                    <input
                      type="text"
                      maxLength={160}
                      value={priorityNote}
                      onChange={(e) => setPriorityNote(e.target.value)}
                      placeholder="Optional reason note"
                      aria-label="Priority override note"
                      className="h-9 w-full rounded-md border border-[var(--border-strong)] bg-[var(--surface)] px-2.5 text-xs text-[var(--text)] focus:border-[var(--accent)] focus:outline-none"
                    />
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        disabled={savingPriority}
                        onClick={() =>
                          executePriorityUpdate(
                            {priority: priorityChoice, note: priorityNote.trim() || undefined},
                            ticket.updatedAt,
                          )
                        }
                        className="inline-flex h-8 cursor-pointer items-center rounded-md bg-[var(--accent)] px-3 text-xs font-semibold text-[var(--accent-fg)] hover:bg-[var(--accent-hover)] disabled:opacity-60"
                      >
                        {savingPriority ? 'Saving...' : 'Update Priority'}
                      </button>
                      <button
                        type="button"
                        disabled={savingPriority}
                        onClick={() =>
                          executePriorityUpdate({resetToRule: true}, ticket.updatedAt)
                        }
                        className="inline-flex h-8 cursor-pointer items-center rounded-md border border-[var(--border-strong)] bg-[var(--surface)] px-3 text-xs font-semibold text-[var(--text)] hover:bg-[var(--surface-subtle)] disabled:opacity-60"
                      >
                        Re-run AI
                      </button>
                    </div>
                  </dd>
                </div>
              )}

              <div className="border-b border-[var(--border)] pb-3.5">
                <dt className="text-xs font-medium text-[var(--text-muted)]">Submitted by</dt>
                <dd className="mt-0.5 text-sm font-medium text-[var(--text)]">{ticket.name}</dd>
                <dd className="text-xs text-[var(--text-muted)]">{ticket.email}</dd>
              </div>

              {isAgentView && (
                <div className="grid grid-cols-2 gap-2 border-b border-[var(--border)] pb-3.5">
                  <div>
                    <dt className="mb-1 text-xs font-medium text-[var(--text-muted)]">Time zone</dt>
                    <dd>
                      <select
                        aria-label="Detail time zone"
                        value={tz}
                        onChange={(e) => onChangeTz(e.target.value)}
                        className="h-8 w-full rounded-md border border-[var(--border-strong)] bg-[var(--surface)] px-2 text-xs text-[var(--text)]"
                      >
                        {TIMEZONES.map((z) => (
                          <option key={z.value} value={z.value}>
                            {z.value === 'local' ? resolvedTimeZone('local') : z.label}
                          </option>
                        ))}
                      </select>
                    </dd>
                  </div>
                  <div>
                    <dt className="mb-1 text-xs font-medium text-[var(--text-muted)]">
                      SLA target
                    </dt>
                    <dd>
                      <select
                        aria-label="Detail SLA target"
                        value={slaHours}
                        onChange={(e) => onChangeSlaHours(Number(e.target.value))}
                        className="h-8 w-full rounded-md border border-[var(--border-strong)] bg-[var(--surface)] px-2 text-xs text-[var(--text)]"
                      >
                        {SLA_OPTIONS.map((h) => (
                          <option key={h} value={h}>
                            {h}h target
                          </option>
                        ))}
                      </select>
                    </dd>
                  </div>
                </div>
              )}

              <div className="border-b border-[var(--border)] pb-3.5">
                <dt className="text-xs font-medium text-[var(--text-muted)]">Created (UTC)</dt>
                <dd className="font-mono-num mt-0.5 text-xs text-[var(--text)]">
                  {formatUtcFull(ticket.createdAt)}
                </dd>
                <dd className="font-mono-num text-[11.5px] text-[var(--text-muted)]">
                  {formatTimestamp(ticket.createdAt, displayTz)}
                </dd>
              </div>

              <div className="border-b border-[var(--border)] pb-3.5">
                <dt className="text-xs font-medium text-[var(--text-muted)]">First response</dt>
                <dd className="font-mono-num mt-0.5 text-xs text-[var(--text)]">
                  {ticket.firstResponseAt
                    ? `${formatUtcFull(ticket.firstResponseAt)} (${formatDurationShort(
                        Math.max(0, Date.parse(ticket.firstResponseAt) - Date.parse(ticket.createdAt)),
                      )})`
                    : 'Awaiting first reply'}
                </dd>
              </div>

              <div>
                <dt className="text-xs font-medium text-[var(--text-muted)]">Last updated</dt>
                <dd className="font-mono-num mt-0.5 text-xs text-[var(--text)]">
                  {formatTimestamp(ticket.updatedAt, displayTz)}
                </dd>
              </div>
            </dl>
          </section>

          {ticket.events.length > 0 && (
            <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5">
              <h2 className="font-display mb-3 text-sm font-semibold text-[var(--text)]">
                Activity log
              </h2>
              <ol className="space-y-3 text-xs">
                {ticket.events.map((ev) => (
                  <li
                    key={ev.id}
                    className="border-b border-[var(--border)] pb-2.5 last:border-b-0 last:pb-0"
                  >
                    <p className="text-[var(--text)]">{ev.summary}</p>
                    <p className="font-mono-num mt-0.5 text-[11px] text-[var(--text-muted)]">
                      {ev.actorName} · {formatTimestamp(ev.createdAt, displayTz)}
                    </p>
                  </li>
                ))}
              </ol>
            </section>
          )}
        </aside>
      </div>
    </div>
  );
}
