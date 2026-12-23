import {LogOut, Moon, Sun} from 'lucide-react';
import type {UserProfile} from '../types.ts';

interface HeaderProps {
  routeName: string;
  profile: UserProfile | null;
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  onNavigate: (hash: string) => void;
  onLogout: () => void;
  onResetSubmit: () => void;
}

export function Header({
  routeName,
  profile,
  theme,
  onToggleTheme,
  onNavigate,
  onLogout,
  onResetSubmit,
}: HeaderProps) {
  const isSubmit = routeName === 'submit';
  const isMyTickets = routeName === 'my-tickets' || routeName === 'customer-ticket';
  const isAdmin = routeName === 'admin' || routeName === 'admin-ticket';

  const navLinkClass = (active: boolean) =>
    `relative flex h-full shrink-0 items-center whitespace-nowrap text-[13.5px] transition-colors ${
      active
        ? 'font-semibold text-[var(--text)]'
        : 'font-medium text-[var(--text-secondary)] hover:text-[var(--text)]'
    }`;

  const renderNavLinks = () => (
    <>
      <a
        href="#/"
        aria-current={isSubmit ? 'page' : undefined}
        onClick={(e) => {
          e.preventDefault();
          onResetSubmit();
          onNavigate('#/');
        }}
        className={navLinkClass(isSubmit)}
      >
        Submit
        {isSubmit && (
          <span className="absolute right-0 bottom-0 left-0 h-0.5 rounded-sm bg-[var(--accent)]" />
        )}
      </a>

      <a
        href="#/my-tickets"
        aria-current={isMyTickets ? 'page' : undefined}
        onClick={(e) => {
          e.preventDefault();
          onNavigate('#/my-tickets');
        }}
        className={navLinkClass(isMyTickets)}
      >
        My Tickets
        {isMyTickets && (
          <span className="absolute right-0 bottom-0 left-0 h-0.5 rounded-sm bg-[var(--accent)]" />
        )}
      </a>

      {profile?.role === 'agent' && (
        <a
          href="#/admin"
          aria-current={isAdmin ? 'page' : undefined}
          onClick={(e) => {
            e.preventDefault();
            onNavigate('#/admin');
          }}
          className={navLinkClass(isAdmin)}
        >
          Agent Queue
          {isAdmin && (
            <span className="absolute right-0 bottom-0 left-0 h-0.5 rounded-sm bg-[var(--accent)]" />
          )}
        </a>
      )}
    </>
  );

  return (
    <header className="sticky top-0 z-30 border-b border-[var(--border)] bg-[var(--surface)]">
      <div className="mx-auto flex h-[60px] max-w-[1160px] items-center justify-between gap-4 px-4 sm:gap-8 sm:px-6">
        <a
          href="#/"
          onClick={(e) => {
            e.preventDefault();
            onResetSubmit();
            onNavigate('#/');
          }}
          className="font-display shrink-0 whitespace-nowrap text-[16px] font-bold tracking-tight text-[var(--text)] no-underline hover:opacity-85 sm:text-[17px]"
        >
          Orbit Retail Support
        </a>

        {profile ? (
          <nav
            aria-label="Primary navigation"
            className="hidden h-full items-center gap-7 md:flex"
          >
            {renderNavLinks()}
          </nav>
        ) : (
          <div className="flex-1" />
        )}

        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            onClick={onToggleTheme}
            aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
            className="inline-flex h-9 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-md border border-[var(--border)] bg-[var(--surface)] px-2.5 text-[13px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text)] sm:px-3"
          >
            {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            <span className="hidden sm:inline">{theme === 'dark' ? 'Light' : 'Dark'}</span>
          </button>

          {profile && (
            <button
              type="button"
              onClick={onLogout}
              title={`Signed in as ${profile.email} (${profile.role})`}
              aria-label="Sign out"
              className="inline-flex h-9 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-md border border-[var(--border)] bg-[var(--surface)] px-2.5 text-[13px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text)] sm:px-3"
            >
              <LogOut className="h-4 w-4" />
              <span className="hidden sm:inline">Sign Out</span>
            </button>
          )}
        </div>
      </div>

      {profile && (
        <nav
          aria-label="Primary navigation"
          className="flex h-11 flex-wrap items-center gap-x-6 border-t border-[var(--border)] px-4 sm:px-6 md:hidden"
        >
          {renderNavLinks()}
        </nav>
      )}
    </header>
  );
}
