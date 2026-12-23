import {type FormEvent, useState} from 'react';
import {ApiError, api} from '../api.ts';
import type {UserProfile} from '../types.ts';

interface AuthViewProps {
  onAuthenticated: (profile: UserProfile) => void;
  onToast: (message: string) => void;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function AuthView({onAuthenticated, onToast}: AuthViewProps) {
  const [mode, setMode] = useState<'login' | 'signup'>('login');
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [infoMessage, setInfoMessage] = useState<string | null>(null);

  function switchMode(next: 'login' | 'signup') {
    setMode(next);
    setError(null);
    setInfoMessage(null);
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (submitting) return;
    setError(null);
    setInfoMessage(null);

    const trimmedEmail = email.trim();
    const trimmedName = fullName.trim();

    if (mode === 'signup' && !trimmedName) {
      setError('Please enter your full name.');
      return;
    }
    if (!EMAIL_RE.test(trimmedEmail)) {
      setError('Please enter a valid email address.');
      return;
    }
    if (mode === 'signup' && password.length < 8) {
      setError('Password must be at least 8 characters.');
      return;
    }
    if (!password) {
      setError('Please enter your password.');
      return;
    }

    setSubmitting(true);
    try {
      if (mode === 'login') {
        const res = await api.login({email: trimmedEmail, password});
        onToast(`Welcome back, ${res.profile.fullName}`);
        onAuthenticated(res.profile);
      } else {
        const res = await api.signup({
          fullName: trimmedName,
          email: trimmedEmail,
          password,
        });
        if (res.needsEmailVerification) {
          setInfoMessage(
            res.message || 'Check your email to confirm your account before signing in.',
          );
          setMode('login');
          setPassword('');
        } else if (res.profile) {
          onToast('Account created');
          onAuthenticated(res.profile);
        }
      }
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError('Could not reach the server. Please try again.');
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="mx-auto grid max-w-[920px] grid-cols-1 items-start gap-10 py-6 md:grid-cols-[1.05fr_0.95fr] md:py-10">
      <section className="md:pt-6">
        <h1 className="font-display text-balance text-3xl font-bold tracking-tight text-[var(--text)] sm:text-4xl">
          Orbit Retail Support
        </h1>
        <p className="mt-3 max-w-[46ch] text-[15px] leading-relaxed text-[var(--text-secondary)]">
          Sign in to submit an order question, track only your own tickets, and receive replies
          across any device. Every ticket is automatically prioritized on submission.
        </p>

        <dl className="mt-8 space-y-3 border-t border-[var(--border)] pt-6 text-sm text-[var(--text-secondary)]">
          <div className="flex items-center justify-between gap-4 border-b border-[var(--border)] pb-3">
            <dt>Current first response baseline</dt>
            <dd className="font-mono-num font-medium text-[var(--text)]">19 hours</dd>
          </div>
          <div className="flex items-center justify-between gap-4 border-b border-[var(--border)] pb-3">
            <dt>Support team</dt>
            <dd className="font-mono-num font-medium text-[var(--text)]">11 agents</dd>
          </div>
          <div className="flex items-center justify-between gap-4">
            <dt>Weekly ticket volume</dt>
            <dd className="font-mono-num font-medium text-[var(--text)]">~4,000 tickets</dd>
          </div>
        </dl>
      </section>

      <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-6 sm:p-7">
        <div
          role="tablist"
          aria-label="Authentication mode"
          className="mb-6 grid grid-cols-2 gap-1 rounded-md border border-[var(--border)] bg-[var(--surface-subtle)] p-1"
        >
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'login'}
            onClick={() => switchMode('login')}
            className={`cursor-pointer whitespace-nowrap rounded px-3 py-2 text-[13px] font-medium transition-colors ${
              mode === 'login'
                ? 'bg-[var(--surface)] font-semibold text-[var(--text)] shadow-sm'
                : 'text-[var(--text-secondary)] hover:text-[var(--text)]'
            }`}
          >
            Sign In
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'signup'}
            onClick={() => switchMode('signup')}
            className={`cursor-pointer whitespace-nowrap rounded px-3 py-2 text-[13px] font-medium transition-colors ${
              mode === 'signup'
                ? 'bg-[var(--surface)] font-semibold text-[var(--text)] shadow-sm'
                : 'text-[var(--text-secondary)] hover:text-[var(--text)]'
            }`}
          >
            Create Account
          </button>
        </div>

        {infoMessage && (
          <div
            role="status"
            className="mb-5 rounded-lg border border-[var(--ok-border)] bg-[var(--ok-bg)] px-4 py-3 text-[13.5px] text-[var(--ok)]"
          >
            {infoMessage}
          </div>
        )}

        {error && (
          <div
            role="alert"
            className="mb-5 rounded-lg border border-[var(--danger-border)] bg-[var(--danger-bg)] px-4 py-3 text-[13.5px] text-[var(--danger)]"
          >
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} noValidate className="space-y-4">
          {mode === 'signup' && (
            <div>
              <label
                htmlFor="authName"
                className="mb-1.5 block text-[13px] font-semibold text-[var(--text)]"
              >
                Full name
              </label>
              <input
                id="authName"
                type="text"
                maxLength={100}
                autoComplete="name"
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                placeholder="Alex Rivera"
                className="w-full rounded-md border border-[var(--border-strong)] bg-[var(--surface)] px-3 py-2.5 text-sm text-[var(--text)] transition-colors placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
              />
            </div>
          )}

          <div>
            <label
              htmlFor="authEmail"
              className="mb-1.5 block text-[13px] font-semibold text-[var(--text)]"
            >
              Email address
            </label>
            <input
              id="authEmail"
              type="email"
              maxLength={150}
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="alex@example.com"
              className="w-full rounded-md border border-[var(--border-strong)] bg-[var(--surface)] px-3 py-2.5 text-sm text-[var(--text)] transition-colors placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
            />
          </div>

          <div>
            <div className="mb-1.5 flex items-baseline justify-between gap-2">
              <label
                htmlFor="authPassword"
                className="text-[13px] font-semibold text-[var(--text)]"
              >
                Password
              </label>
              {mode === 'signup' && (
                <span className="text-xs text-[var(--text-muted)]">Minimum 8 characters</span>
              )}
            </div>
            <input
              id="authPassword"
              type="password"
              maxLength={128}
              autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={mode === 'login' ? 'Enter your password' : 'Create a strong password'}
              className="w-full rounded-md border border-[var(--border-strong)] bg-[var(--surface)] px-3 py-2.5 text-sm text-[var(--text)] transition-colors placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
            />
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="mt-2 inline-flex h-11 w-full cursor-pointer items-center justify-center rounded-md bg-[var(--accent)] px-4 text-sm font-semibold text-[var(--accent-fg)] transition-colors hover:bg-[var(--accent-hover)] disabled:cursor-not-allowed disabled:opacity-60"
          >
            {submitting
              ? mode === 'login'
                ? 'Signing in...'
                : 'Creating account...'
              : mode === 'login'
                ? 'Sign In'
                : 'Create Account'}
          </button>
        </form>

        <p className="mt-5 text-center text-[13px] text-[var(--text-muted)]">
          New accounts start with customer access and see only their own tickets.
        </p>
      </section>
    </div>
  );
}
