'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { api, hasRole, type Me, type Role } from '@/lib/api';

const MeContext = createContext<Me | null>(null);
export const useMe = () => useContext(MeContext);

const NAV: { href: string; label: string; roles: Role[] | 'all' }[] = [
  { href: '/', label: 'Dashboard', roles: 'all' },
  { href: '/batches', label: 'Products & batches', roles: ['production'] },
  { href: '/gifts', label: 'Gifts', roles: ['support', 'production'] },
  { href: '/accounts', label: 'Accounts', roles: ['support', 'moderator'] },
  { href: '/reports', label: 'Reports', roles: ['moderator'] },
  { href: '/content', label: 'Premium content', roles: ['content'] },
  { href: '/staff', label: 'Staff', roles: ['admin'] },
  { href: '/system', label: 'System health', roles: ['admin'] },
  { href: '/audit', label: 'Audit log', roles: ['admin'] },
  { href: '/settings', label: 'Settings', roles: ['admin'] },
  { href: '/account', label: 'My account', roles: 'all' },
];

const ROLE_NAMES: Record<Role, string> = {
  admin: 'Admin',
  production: 'Production',
  support: 'Support',
  moderator: 'Moderator',
  content: 'Content',
};

export function Shell({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<Me | null>(null);
  const pathname = usePathname();

  useEffect(() => {
    api<Me>('/auth/me')
      .then(setMe)
      .catch(() => {
        window.location.href = '/login';
      });
  }, []);

  async function signOut() {
    await api('/auth/logout', { method: 'POST' }).catch(() => undefined);
    window.location.href = '/login';
  }

  if (!me) return <div className="login muted">Loading…</div>;

  return (
    <MeContext.Provider value={me}>
      <div className="shell">
        <nav className="side" aria-label="Main">
          <div className="brand">
            Vivara<span>Admin console</span>
          </div>
          {NAV.filter((n) => n.roles === 'all' || hasRole(me, ...n.roles)).map((n) => (
            <Link key={n.href} href={n.href} className={`nav-link${pathname === n.href ? ' active' : ''}`}>
              {n.label}
            </Link>
          ))}
          <div className="side-foot">
            <div>
              <strong>{me.displayName || me.username}</strong>
              <div>{me.roles.map((r) => ROLE_NAMES[r]).join(', ')}</div>
            </div>
            <button className="secondary" onClick={signOut}>
              Sign out
            </button>
          </div>
        </nav>
        <main className="main">{children}</main>
      </div>
    </MeContext.Provider>
  );
}

export function PageHead({ title, intro }: { title: string; intro?: string }) {
  return (
    <div className="page-head">
      <h1>{title}</h1>
      {intro && <p>{intro}</p>}
    </div>
  );
}

export function Notice({ kind, children }: { kind: 'error' | 'ok' | 'warn'; children: ReactNode }) {
  if (!children) return null;
  return <div className={`notice ${kind}`}>{children}</div>;
}

/** Shown when the signed-in staff member's role does not cover a page. */
export function RoleGate({ roles, children }: { roles: Role[]; children: ReactNode }) {
  const me = useMe();
  if (!hasRole(me, ...roles)) {
    return <Notice kind="warn">Your role does not include this page.</Notice>;
  }
  return <>{children}</>;
}
