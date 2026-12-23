import {Check, Copy, RefreshCw} from 'lucide-react';
import {useEffect, useState} from 'react';
import {api} from '../api.ts';

interface SetupCardProps {
  missing: string[];
  schemaMissingOnly?: boolean;
  onRetry: () => void;
  onToast: (message: string) => void;
}

export function SetupCard({
  missing,
  schemaMissingOnly = false,
  onRetry,
  onToast,
}: SetupCardProps) {
  const [sql, setSql] = useState<string>('');
  const [copied, setCopied] = useState(false);
  const [checking, setChecking] = useState(false);

  useEffect(() => {
    api
      .getSchemaSql()
      .then((res) => setSql(res.sql))
      .catch(() => setSql(''));
  }, []);

  async function handleCopySql() {
    if (!sql) return;
    try {
      await navigator.clipboard.writeText(sql);
      setCopied(true);
      onToast('SQL schema copied to clipboard');
      setTimeout(() => setCopied(false), 2000);
    } catch {
      onToast('Select and copy the SQL block below');
    }
  }

  async function handleRetry() {
    setChecking(true);
    try {
      await onRetry();
    } finally {
      setChecking(false);
    }
  }

  return (
    <div className="mx-auto max-w-[780px] py-6">
      <h1 className="font-display text-3xl font-bold tracking-tight text-[var(--text)]">
        {schemaMissingOnly ? 'Create your Supabase tables' : 'Connect your Supabase project'}
      </h1>
      <p className="mt-2 max-w-[64ch] text-[15px] text-[var(--text-secondary)]">
        {schemaMissingOnly
          ? 'Your Supabase secrets are connected, but the database tables have not been created yet. Copy the SQL script below and run it once in your Supabase SQL Editor, then click Check Connection.'
          : 'Orbit Retail Support stores accounts, tickets, replies, and priority audit events inside your Supabase PostgreSQL database. Complete these three steps to activate sign-in and ticket persistence.'}
      </p>

      <div className="mt-6 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-6 sm:p-7">
        <div className="border-b border-[var(--border)] pb-5">
          <h2 className="font-display text-base font-semibold text-[var(--text)]">
            1. Add server-side secrets
          </h2>
          <p className="mt-1 text-sm text-[var(--text-secondary)]">
            Open your Supabase Dashboard (Project Settings → API) and add these values in the
            app&apos;s Secrets panel. They stay strictly on the Express server and are never sent to
            the browser.
          </p>
          <ul className="mt-3 space-y-1.5 font-mono-num text-[13px]">
            {['SUPABASE_URL', 'SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_ROLE_KEY'].map((key) => {
              const isMissing = missing.includes(key);
              return (
                <li key={key} className="flex items-center justify-between gap-4 border-t border-[var(--border)] pt-2 first:border-t-0 first:pt-0">
                  <span className="font-medium text-[var(--text)]">{key}</span>
                  <span
                    className={`text-xs font-semibold ${
                      isMissing ? 'text-[var(--danger)]' : 'text-[var(--status-resolved)]'
                    }`}
                  >
                    {isMissing ? 'Missing' : 'Configured'}
                  </span>
                </li>
              );
            })}
          </ul>
        </div>

        <div className="border-b border-[var(--border)] py-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-base font-semibold text-[var(--text)]">
                2. Create tables &amp; security policies
              </h2>
              <p className="mt-1 text-sm text-[var(--text-secondary)]">
                Copy the schema script below and run it once inside your Supabase SQL Editor. It
                creates <span className="font-mono-num">profiles</span>,{' '}
                <span className="font-mono-num">tickets</span>,{' '}
                <span className="font-mono-num">ticket_replies</span>, and{' '}
                <span className="font-mono-num">ticket_events</span> with Row Level Security.
              </p>
            </div>
            <button
              type="button"
              onClick={handleCopySql}
              disabled={!sql}
              className="inline-flex h-9 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-md border border-[var(--border-strong)] bg-[var(--surface)] px-3 text-[13px] font-medium text-[var(--text)] transition-colors hover:bg-[var(--surface-subtle)] disabled:cursor-not-allowed disabled:opacity-50"
            >
              {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
              {copied ? 'Copied' : 'Copy SQL'}
            </button>
          </div>
          {sql && (
            <pre className="font-mono-num mt-4 max-h-60 overflow-auto rounded-lg border border-[var(--border)] bg-[var(--surface-subtle)] p-4 text-[12px] leading-relaxed text-[var(--text-secondary)]">
              {sql}
            </pre>
          )}
        </div>

        <div className="pt-5">
          <h2 className="font-display text-base font-semibold text-[var(--text)]">
            3. Promote your support agent account
          </h2>
          <p className="mt-1 text-sm text-[var(--text-secondary)]">
            Every new signup starts as a <span className="font-mono-num">customer</span> so users
            only see their own tickets. After signing up with your agent email, run this line in
            Supabase SQL Editor to unlock the Agent Queue:
          </p>
          <pre className="font-mono-num mt-3 overflow-x-auto rounded-lg border border-[var(--border)] bg-[var(--surface-subtle)] p-3 text-[12px] text-[var(--text)]">
            UPDATE public.profiles SET role = &apos;agent&apos; WHERE email = &apos;you@orbitretail.com&apos;;
          </pre>

          <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border)] pt-4">
            <span className="text-[13px] text-[var(--text-muted)]">
              After saving your secrets, check connection status below.
            </span>
            <button
              type="button"
              onClick={handleRetry}
              disabled={checking}
              className="inline-flex h-10 shrink-0 cursor-pointer items-center gap-2 whitespace-nowrap rounded-md bg-[var(--accent)] px-4 text-sm font-semibold text-[var(--accent-fg)] transition-colors hover:bg-[var(--accent-hover)] disabled:opacity-60"
            >
              <RefreshCw className={`h-4 w-4 ${checking ? 'animate-spin' : ''}`} />
              {checking ? 'Checking...' : 'Check Connection'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
