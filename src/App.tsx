import {useCallback, useEffect, useRef, useState} from 'react';
import {api, refreshSession} from './api.ts';
import {AdminQueueView} from './components/AdminQueueView.tsx';
import {AuthView} from './components/AuthView.tsx';
import {Header} from './components/Header.tsx';
import {MyTicketsView} from './components/MyTicketsView.tsx';
import {SetupCard} from './components/SetupCard.tsx';
import {SubmitTicketView} from './components/SubmitTicketView.tsx';
import {TicketDetailView} from './components/TicketDetailView.tsx';
import type {ConfigStatus, TicketDetail, UserProfile} from './types.ts';

type Route =
  | {name: 'submit'; id: null}
  | {name: 'my-tickets'; id: null}
  | {name: 'customer-ticket'; id: string}
  | {name: 'admin'; id: null}
  | {name: 'admin-ticket'; id: string};

function safeDecode(raw: string): string {
  try {
    return decodeURIComponent(raw).trim();
  } catch {
    return raw.trim();
  }
}

function parseHash(): Route {
  const hash = window.location.hash;
  const raw =
    hash && hash !== '#' && hash !== '#/'
      ? hash.slice(1)
      : window.location.pathname && window.location.pathname !== '/'
        ? window.location.pathname
        : '/';
  const path = raw.replace(/\/+$/, '');
  if (!path || path === '/') return {name: 'submit', id: null};
  if (path === '/my-tickets') return {name: 'my-tickets', id: null};
  if (path === '/admin') return {name: 'admin', id: null};

  const custMatch = path.match(/^\/ticket\/(.+)$/);
  if (custMatch) return {name: 'customer-ticket', id: safeDecode(custMatch[1])};

  const adminMatch = path.match(/^\/admin\/ticket\/(.+)$/);
  if (adminMatch) return {name: 'admin-ticket', id: safeDecode(adminMatch[1])};

  return {name: 'submit', id: null};
}

function getInitialTheme(): 'light' | 'dark' {
  return document.documentElement.classList.contains('dark') ? 'dark' : 'light';
}

function readPref(key: string, fallback: string): string {
  try {
    return window.localStorage.getItem(key) || fallback;
  } catch {
    return fallback;
  }
}

function savePref(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Non-fatal UI preference
  }
}

export default function App() {
  const [route, setRoute] = useState<Route>(() => parseHash());
  const [theme, setTheme] = useState<'light' | 'dark'>(() => getInitialTheme());
  const [tz, setTz] = useState<string>(() => readPref('orbit_admin_tz', 'local'));
  const [slaHours, setSlaHours] = useState<number>(() => {
    const saved = Number(readPref('orbit_admin_sla_hours', '12'));
    return [4, 8, 12, 24].includes(saved) ? saved : 12;
  });

  const [booting, setBooting] = useState(true);
  const [config, setConfig] = useState<ConfigStatus>({
    configured: true,
    missing: [],
    schemaReady: true,
  });
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [createdTicket, setCreatedTicket] = useState<TicketDetail | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const showToast = useCallback((message: string) => {
    setToast(message);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), 3000);
    return () => window.clearTimeout(t);
  }, [toast]);

  const checkConfigAndSession = useCallback(async () => {
    setBooting(true);
    try {
      const status = await api.getConfigStatus();
      setConfig(status);
      if (status.configured && status.schemaReady !== false) {
        const session = await refreshSession();
        setProfile(session ? session.profile : null);
      } else {
        setProfile(null);
      }
    } catch {
      setProfile(null);
    } finally {
      setBooting(false);
    }
  }, []);

  useEffect(() => {
    checkConfigAndSession();
  }, [checkConfigAndSession]);

  const lastRoleCheckRef = useRef<number>(0);

  const syncProfileSilently = useCallback(
    async (force = false) => {
      if (!profile) return;
      const now = Date.now();
      if (!force && now - lastRoleCheckRef.current < 3000) return;
      lastRoleCheckRef.current = now;
      try {
        const res = await api.getMe();
        setProfile((prev) => {
          if (!prev) return prev;
          if (
            prev.role === res.profile.role &&
            prev.fullName === res.profile.fullName &&
            prev.email === res.profile.email
          ) {
            return prev;
          }
          return res.profile;
        });
      } catch {
        // Keep current session state on transient background check failures
      }
    },
    [profile],
  );

  useEffect(() => {
    const onHashChange = () => {
      const next = parseHash();
      setRoute(next);
      window.scrollTo({top: 0, behavior: 'auto'});
      if (next.name === 'admin' || next.name === 'admin-ticket') {
        void syncProfileSilently(true);
      }
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, [syncProfileSilently]);

  useEffect(() => {
    if (!profile) return;
    const onFocus = () => {
      void syncProfileSilently(false);
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void syncProfileSilently(false);
      }
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [profile, syncProfileSilently]);

  function navigate(hash: string) {
    if (window.location.pathname !== '/') {
      window.history.replaceState(null, '', `/${hash}`);
      setRoute(parseHash());
    } else if (window.location.hash === hash) {
      setRoute(parseHash());
    } else {
      window.location.hash = hash;
    }
  }

  function toggleTheme() {
    const next = theme === 'dark' ? 'light' : 'dark';
    setTheme(next);
    if (next === 'dark') document.documentElement.classList.add('dark');
    else document.documentElement.classList.remove('dark');
    savePref('orbit_theme', next);
  }

  function handleTzChange(nextTz: string) {
    setTz(nextTz);
    savePref('orbit_admin_tz', nextTz);
  }

  function handleSlaChange(nextHours: number) {
    setSlaHours(nextHours);
    savePref('orbit_admin_sla_hours', String(nextHours));
  }

  async function handleLogout() {
    await api.logout();
    setProfile(null);
    setCreatedTicket(null);
    navigate('#/');
    showToast('Signed out');
  }

  async function handleRefreshProfile() {
    try {
      const res = await api.getMe();
      setProfile(res.profile);
      showToast(
        res.profile.role === 'agent'
          ? 'Agent access enabled'
          : `Current role is still "${res.profile.role}"`,
      );
    } catch {
      showToast('Could not refresh account role');
    }
  }

  let mainContent = null;

  if (booting) {
    mainContent = (
      <div className="mx-auto max-w-[760px] space-y-4 py-10">
        <div className="h-8 w-56 animate-pulse rounded bg-[var(--surface-subtle)]" />
        <div className="h-4 w-80 max-w-full animate-pulse rounded bg-[var(--surface-subtle)]" />
        <div className="mt-6 h-64 animate-pulse rounded-xl border border-[var(--border)] bg-[var(--surface)]" />
      </div>
    );
  } else if (!config.configured || config.schemaReady === false) {
    mainContent = (
      <SetupCard
        missing={config.missing}
        schemaMissingOnly={config.configured && config.schemaReady === false}
        onRetry={checkConfigAndSession}
        onToast={showToast}
      />
    );
  } else if (!profile) {
    mainContent = (
      <AuthView
        onAuthenticated={(p) => {
          setProfile(p);
          if (route.name === 'admin') {
            navigate('#/admin');
          } else if (route.name === 'admin-ticket' && p.role !== 'agent') {
            navigate('#/admin');
          }
        }}
        onToast={showToast}
      />
    );
  } else if (route.name === 'submit') {
    mainContent = (
      <SubmitTicketView
        profile={profile}
        createdTicket={createdTicket}
        onTicketCreated={setCreatedTicket}
        onClearCreated={() => setCreatedTicket(null)}
        onNavigate={navigate}
        onToast={showToast}
      />
    );
  } else if (route.name === 'my-tickets') {
    mainContent = <MyTicketsView onNavigate={navigate} />;
  } else if (route.name === 'customer-ticket') {
    mainContent = (
      <TicketDetailView
        ticketId={route.id}
        perspective="customer"
        profile={profile}
        tz={tz}
        slaHours={slaHours}
        onChangeTz={handleTzChange}
        onChangeSlaHours={handleSlaChange}
        onNavigate={navigate}
        onToast={showToast}
      />
    );
  } else if (route.name === 'admin') {
    mainContent = (
      <AdminQueueView
        profile={profile}
        tz={tz}
        slaHours={slaHours}
        onChangeTz={handleTzChange}
        onChangeSlaHours={handleSlaChange}
        onRefreshProfile={handleRefreshProfile}
        onNavigate={navigate}
        onToast={showToast}
      />
    );
  } else if (route.name === 'admin-ticket') {
    mainContent = (
      <TicketDetailView
        ticketId={route.id}
        perspective="admin"
        profile={profile}
        tz={tz}
        slaHours={slaHours}
        onChangeTz={handleTzChange}
        onChangeSlaHours={handleSlaChange}
        onNavigate={navigate}
        onToast={showToast}
      />
    );
  }

  return (
    <div className="flex min-h-screen flex-col">
      <Header
        routeName={route.name}
        profile={profile}
        theme={theme}
        onToggleTheme={toggleTheme}
        onNavigate={navigate}
        onLogout={handleLogout}
        onResetSubmit={() => setCreatedTicket(null)}
      />

      <main className="mx-auto w-full max-w-[1160px] flex-1 px-4 py-8 sm:px-6 sm:py-10">
        {mainContent}
      </main>

      <footer className="mt-auto border-t border-[var(--border)] bg-[var(--surface)]">
        <div className="mx-auto flex max-w-[1160px] flex-wrap items-baseline justify-between gap-4 px-4 py-5 text-[13px] text-[var(--text-muted)] sm:px-6">
          <p className="max-w-[72ch]">
            Orbit Retail Support stores accounts, tickets, replies, and priority logs in Supabase
            with Row Level Security so customers only access their own requests.
          </p>
          {profile ? (
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <span>
                Signed in as{' '}
                <span className="font-mono-num text-[var(--text-secondary)]">{profile.email}</span>{' '}
                ({profile.role})
              </span>
              <a
                href="#/admin"
                onClick={(e) => {
                  e.preventDefault();
                  navigate('#/admin');
                }}
                className="font-medium text-[var(--text-secondary)] underline underline-offset-2 hover:text-[var(--text)]"
              >
                Agent Queue
              </a>
            </div>
          ) : (
            <span className="font-semibold text-[var(--text-secondary)]">Orbit Retail Support</span>
          )}
        </div>
      </footer>

      {toast && (
        <div
          aria-live="polite"
          className="pointer-events-none fixed right-5 bottom-5 z-50 max-w-xs rounded-md bg-[var(--text)] px-4 py-2.5 text-[13.5px] font-medium text-[var(--bg)] shadow-lg"
        >
          {toast}
        </div>
      )}
    </div>
  );
}
