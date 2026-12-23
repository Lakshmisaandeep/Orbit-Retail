import {Check, Copy} from 'lucide-react';
import {type FormEvent, useState} from 'react';
import {ApiError, api} from '../api.ts';
import type {TicketDetail, UserProfile} from '../types.ts';
import {PriorityText, CategoryText} from './StatusLabels.tsx';

interface SubmitTicketViewProps {
  profile: UserProfile;
  createdTicket: TicketDetail | null;
  onTicketCreated: (ticket: TicketDetail) => void;
  onClearCreated: () => void;
  onNavigate: (hash: string) => void;
  onToast: (message: string) => void;
}

const LIMITS = {
  NAME: 100,
  EMAIL: 150,
  SUBJECT: 120,
  ORDER: 60,
  MESSAGE: 2000,
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function SubmitTicketView({
  profile,
  createdTicket,
  onTicketCreated,
  onClearCreated,
  onNavigate,
  onToast,
}: SubmitTicketViewProps) {
  const [name, setName] = useState(profile.fullName);
  const [email, setEmail] = useState(profile.email);
  const [subject, setSubject] = useState('');
  const [orderNumber, setOrderNumber] = useState('');
  const [message, setMessage] = useState('');
  const [lookupId, setLookupId] = useState('');
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [copied, setCopied] = useState(false);

  async function handleCopyId(id: string) {
    try {
      await navigator.clipboard.writeText(id);
      setCopied(true);
      onToast(`Copied ${id}`);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      onToast(`Ticket ID: ${id}`);
    }
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (submitting) return;

    const errs: Record<string, string> = {};
    const n = name.trim();
    const em = email.trim();
    const sub = subject.trim();
    const ord = orderNumber.trim();
    const msg = message.trim();

    if (!n) errs.name = 'Please enter your name.';
    else if (n.length > LIMITS.NAME) errs.name = `Max ${LIMITS.NAME} characters.`;

    if (!em) errs.email = 'Please enter your email address.';
    else if (!EMAIL_RE.test(em) || em.length > LIMITS.EMAIL)
      errs.email = 'Enter a valid email address.';

    if (!sub) errs.subject = 'Please enter a subject.';
    else if (sub.length > LIMITS.SUBJECT) errs.subject = `Max ${LIMITS.SUBJECT} characters.`;

    if (ord.length > LIMITS.ORDER) errs.orderNumber = `Max ${LIMITS.ORDER} characters.`;

    if (!msg) errs.message = 'Please describe your issue.';
    else if (msg.length > LIMITS.MESSAGE) errs.message = `Max ${LIMITS.MESSAGE} characters.`;

    setFieldErrors(errs);
    setFormError(null);
    if (Object.keys(errs).length > 0) return;

    setSubmitting(true);
    try {
      const res = await api.createTicket({
        name: n,
        email: em,
        subject: sub,
        orderNumber: ord,
        message: msg,
      });
      setSubject('');
      setOrderNumber('');
      setMessage('');
      onTicketCreated(res.ticket);
      onToast(`Ticket ${res.ticket.id} submitted`);
    } catch (err) {
      if (err instanceof ApiError) {
        setFormError(err.message);
      } else {
        setFormError('Could not save your ticket. Please try again.');
      }
    } finally {
      setSubmitting(false);
    }
  }

  function handleLookup(e: FormEvent) {
    e.preventDefault();
    const id = lookupId.trim();
    if (!id) return;
    onNavigate(`#/ticket/${encodeURIComponent(id)}`);
  }

  const aside = (
    <aside className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5 sm:p-6">
      <div className="border-b border-[var(--border)] pb-5">
        <h2 className="font-display text-[15px] font-semibold text-[var(--text)]">
          AI ticket classification
        </h2>
        <p className="mt-1.5 text-sm leading-relaxed text-[var(--text-secondary)]">
          Every ticket is analyzed on submission by Gemini to assign one category and priority level
          based on the actual issue.
        </p>
        <ul className="mt-4 space-y-2.5 text-[13px] text-[var(--text-secondary)]">
          <li className="border-t border-[var(--border)] pt-2.5">
            <span className="font-mono-num font-semibold text-[var(--priority-urgent)]">
              P0 · Urgent
            </span>{' '}
            — Product safety hazards or suspected account takeover.
          </li>
          <li className="border-t border-[var(--border)] pt-2.5">
            <span className="font-mono-num font-semibold text-[var(--priority-high)]">
              P1 · High
            </span>{' '}
            — Unauthorized charges, double charges, or major payment failures.
          </li>
          <li className="border-t border-[var(--border)] pt-2.5">
            <span className="font-mono-num font-semibold text-[var(--priority-medium)]">
              P2 · Medium
            </span>{' '}
            — Delayed refunds, delayed deliveries, and unresolved service issues.
          </li>
          <li className="border-t border-[var(--border)] pt-2.5">
            <span className="font-mono-num font-semibold text-[var(--priority-low)]">
              P3 · Low
            </span>{' '}
            — Routine enquiries, product setup, warranty checks, and positive feedback.
          </li>
        </ul>
        <p className="mt-3 text-xs leading-relaxed text-[var(--text-muted)]">
          Categories: Account Security, Product Safety, Payment, Refund, Delivery, Product Support,
          Warranty, Positive Feedback, General Enquiry.
        </p>
      </div>

      <div className="pt-5">
        <h2 className="font-display text-[15px] font-semibold text-[var(--text)]">
          Open a ticket by ID
        </h2>
        <p className="mt-1 text-sm text-[var(--text-secondary)]">
          Jump directly to one of your saved ticket conversations.
        </p>
        <form onSubmit={handleLookup} className="mt-3 flex items-center gap-2">
          <label htmlFor="asideLookup" className="sr-only">
            Ticket ID
          </label>
          <input
            id="asideLookup"
            type="text"
            maxLength={24}
            value={lookupId}
            onChange={(e) => setLookupId(e.target.value)}
            placeholder="ORB-10234"
            className="font-mono-num h-10 min-w-0 flex-1 rounded-md border border-[var(--border-strong)] bg-[var(--surface)] px-3 text-sm text-[var(--text)] focus:border-[var(--accent)] focus:outline-none"
          />
          <button
            type="submit"
            className="inline-flex h-10 shrink-0 cursor-pointer items-center whitespace-nowrap rounded-md border border-[var(--border-strong)] bg-[var(--surface)] px-3.5 text-sm font-semibold text-[var(--text)] hover:bg-[var(--surface-subtle)]"
          >
            Open
          </button>
        </form>
      </div>
    </aside>
  );

  if (createdTicket) {
    return (
      <div>
        <div className="mb-7">
          <h1 className="font-display text-balance text-3xl font-bold tracking-tight text-[var(--text)]">
            Request received
          </h1>
          <p className="mt-2 max-w-[60ch] text-[15px] text-[var(--text-secondary)]">
            Your ticket is saved with status Open. Keep your ticket ID to check replies anytime.
          </p>
        </div>

        <div className="grid grid-cols-1 items-start gap-8 lg:grid-cols-[1.55fr_0.85fr]">
          <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-6 sm:p-7">
            <div
              role="status"
              className="mb-5 rounded-lg border border-[var(--ok-border)] bg-[var(--ok-bg)] px-4 py-3 text-sm text-[var(--ok)]"
            >
              <p className="font-semibold">Ticket submitted to your account</p>
              <p className="mt-0.5 text-[13.5px]">
                Only you and Orbit Retail support agents can view this conversation.
              </p>
            </div>

            <div className="mb-5 flex flex-wrap items-center justify-between gap-4 rounded-lg border border-[var(--border)] bg-[var(--surface-subtle)] px-5 py-4">
              <div>
                <div className="text-xs font-medium text-[var(--text-muted)]">Your ticket ID</div>
                <div className="font-mono-num mt-0.5 text-2xl font-semibold tracking-tight text-[var(--text)]">
                  {createdTicket.id}
                </div>
              </div>
              <button
                type="button"
                onClick={() => handleCopyId(createdTicket.id)}
                className="inline-flex h-9 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-md border border-[var(--border-strong)] bg-[var(--surface)] px-3 text-[13px] font-medium text-[var(--text)] hover:bg-[var(--surface-hover)]"
              >
                {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
                {copied ? 'Copied' : 'Copy ID'}
              </button>
            </div>

            <div className="mb-6 border-t border-b border-[var(--border)] py-4 text-sm">
              <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
                <div className="flex items-center gap-2">
                  <span className="text-[var(--text-muted)]">Category:</span>
                  <CategoryText category={createdTicket.category} />
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-[var(--text-muted)]">Priority:</span>
                  <PriorityText
                    priority={createdTicket.priority}
                    code={createdTicket.priorityCode}
                  />
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={() => onNavigate(`#/ticket/${encodeURIComponent(createdTicket.id)}`)}
                className="inline-flex h-10 cursor-pointer items-center whitespace-nowrap rounded-md bg-[var(--accent)] px-4 text-sm font-semibold text-[var(--accent-fg)] hover:bg-[var(--accent-hover)]"
              >
                View Conversation
              </button>
              <button
                type="button"
                onClick={() => onNavigate('#/my-tickets')}
                className="inline-flex h-10 cursor-pointer items-center whitespace-nowrap rounded-md border border-[var(--border-strong)] bg-[var(--surface)] px-4 text-sm font-semibold text-[var(--text)] hover:bg-[var(--surface-subtle)]"
              >
                Go to My Tickets
              </button>
              <button
                type="button"
                onClick={onClearCreated}
                className="inline-flex h-10 cursor-pointer items-center whitespace-nowrap rounded-md border border-[var(--border-strong)] bg-[var(--surface)] px-4 text-sm font-semibold text-[var(--text)] hover:bg-[var(--surface-subtle)]"
              >
                Submit Another
              </button>
            </div>
          </section>
          {aside}
        </div>
      </div>
    );
  }

  return (
    <div>
      <div className="mb-7">
        <h1 className="font-display text-balance text-3xl font-bold tracking-tight text-[var(--text)]">
          Contact Orbit Retail Support
        </h1>
        <p className="mt-2 max-w-[60ch] text-[15px] text-[var(--text-secondary)]">
          Describe your order question below. Priority is assigned automatically and your ticket
          is saved privately to your account.
        </p>
      </div>

      <div className="grid grid-cols-1 items-start gap-8 lg:grid-cols-[1.55fr_0.85fr]">
        <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-6 sm:p-7">
          {formError && (
            <div
              role="alert"
              className="mb-5 rounded-lg border border-[var(--danger-border)] bg-[var(--danger-bg)] px-4 py-3 text-sm text-[var(--danger)]"
            >
              {formError}
            </div>
          )}

          <form onSubmit={handleSubmit} noValidate>
            <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="ticketName"
                  className="mb-1.5 block text-[13px] font-semibold text-[var(--text)]"
                >
                  Full name
                </label>
                <input
                  id="ticketName"
                  type="text"
                  maxLength={LIMITS.NAME}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Alex Rivera"
                  className={`w-full rounded-md border bg-[var(--surface)] px-3 py-2.5 text-sm text-[var(--text)] focus:border-[var(--accent)] focus:outline-none ${
                    fieldErrors.name ? 'border-[var(--danger)]' : 'border-[var(--border-strong)]'
                  }`}
                />
                {fieldErrors.name && (
                  <p className="mt-1 text-xs text-[var(--danger)]">{fieldErrors.name}</p>
                )}
              </div>

              <div>
                <label
                  htmlFor="ticketEmail"
                  className="mb-1.5 block text-[13px] font-semibold text-[var(--text)]"
                >
                  Email address
                </label>
                <input
                  id="ticketEmail"
                  type="email"
                  maxLength={LIMITS.EMAIL}
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="alex@example.com"
                  className={`w-full rounded-md border bg-[var(--surface)] px-3 py-2.5 text-sm text-[var(--text)] focus:border-[var(--accent)] focus:outline-none ${
                    fieldErrors.email ? 'border-[var(--danger)]' : 'border-[var(--border-strong)]'
                  }`}
                />
                {fieldErrors.email && (
                  <p className="mt-1 text-xs text-[var(--danger)]">{fieldErrors.email}</p>
                )}
              </div>
            </div>

            <div className="mt-5">
              <div className="mb-1.5 flex items-baseline justify-between gap-3">
                <label
                  htmlFor="ticketSubject"
                  className="text-[13px] font-semibold text-[var(--text)]"
                >
                  Subject
                </label>
                <span
                  className={`font-mono-num text-xs ${
                    subject.length >= LIMITS.SUBJECT
                      ? 'text-[var(--danger)]'
                      : subject.length >= Math.floor(LIMITS.SUBJECT * 0.9)
                        ? 'text-[var(--status-open)]'
                        : 'text-[var(--text-muted)]'
                  }`}
                >
                  {subject.length} / {LIMITS.SUBJECT}
                </span>
              </div>
              <input
                id="ticketSubject"
                type="text"
                maxLength={LIMITS.SUBJECT}
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                placeholder="Brief summary of your issue"
                className={`w-full rounded-md border bg-[var(--surface)] px-3 py-2.5 text-sm text-[var(--text)] focus:border-[var(--accent)] focus:outline-none ${
                  fieldErrors.subject ? 'border-[var(--danger)]' : 'border-[var(--border-strong)]'
                }`}
              />
              {fieldErrors.subject && (
                <p className="mt-1 text-xs text-[var(--danger)]">{fieldErrors.subject}</p>
              )}
            </div>

            <div className="mt-5">
              <label
                htmlFor="ticketOrder"
                className="mb-1.5 block text-[13px] font-semibold text-[var(--text)]"
              >
                Order number <span className="font-normal text-[var(--text-muted)]">(optional)</span>
              </label>
              <input
                id="ticketOrder"
                type="text"
                maxLength={LIMITS.ORDER}
                value={orderNumber}
                onChange={(e) => setOrderNumber(e.target.value)}
                placeholder="e.g. ORD-88421"
                className={`font-mono-num w-full rounded-md border bg-[var(--surface)] px-3 py-2.5 text-sm text-[var(--text)] focus:border-[var(--accent)] focus:outline-none ${
                  fieldErrors.orderNumber
                    ? 'border-[var(--danger)]'
                    : 'border-[var(--border-strong)]'
                }`}
              />
              {fieldErrors.orderNumber && (
                <p className="mt-1 text-xs text-[var(--danger)]">{fieldErrors.orderNumber}</p>
              )}
            </div>

            <div className="mt-5">
              <div className="mb-1.5 flex items-baseline justify-between gap-3">
                <label
                  htmlFor="ticketMessage"
                  className="text-[13px] font-semibold text-[var(--text)]"
                >
                  How can we help?
                </label>
                <span
                  className={`font-mono-num text-xs ${
                    message.length >= LIMITS.MESSAGE
                      ? 'text-[var(--danger)]'
                      : message.length >= Math.floor(LIMITS.MESSAGE * 0.9)
                        ? 'text-[var(--status-open)]'
                        : 'text-[var(--text-muted)]'
                  }`}
                >
                  {message.length} / {LIMITS.MESSAGE}
                </span>
              </div>
              <textarea
                id="ticketMessage"
                maxLength={LIMITS.MESSAGE}
                rows={5}
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                placeholder="Share item details, delivery issues, or return questions."
                className={`w-full resize-y rounded-md border bg-[var(--surface)] px-3 py-2.5 text-sm text-[var(--text)] focus:border-[var(--accent)] focus:outline-none ${
                  fieldErrors.message ? 'border-[var(--danger)]' : 'border-[var(--border-strong)]'
                }`}
              />
              {fieldErrors.message && (
                <p className="mt-1 text-xs text-[var(--danger)]">{fieldErrors.message}</p>
              )}
            </div>

            <div className="mt-6 flex flex-wrap items-center justify-between gap-4 border-t border-[var(--border)] pt-5">
              <span className="text-[13px] text-[var(--text-muted)]">
                Signed in as {profile.email}
              </span>
              <button
                type="submit"
                disabled={submitting}
                aria-busy={submitting}
                className="inline-flex h-10 shrink-0 cursor-pointer items-center whitespace-nowrap rounded-md bg-[var(--accent)] px-5 text-sm font-semibold text-[var(--accent-fg)] transition-colors hover:bg-[var(--accent-hover)] disabled:cursor-not-allowed disabled:opacity-60"
              >
                {submitting ? 'Classifying & submitting...' : 'Submit Ticket'}
              </button>
            </div>
          </form>
        </section>
        {aside}
      </div>
    </div>
  );
}
