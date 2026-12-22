import { useState, type ReactNode } from 'react';
import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { apiRequest } from '../api/client';
import { useAuth } from '../auth';

const navItems: [string, string][] = [
  ['/', 'Overview'],
  ['/endpoints', 'Endpoints'],
  ['/events', 'Events'],
  ['/deliveries', 'Deliveries'],
  ['/api-keys', 'API keys'],
];

export function AppShell() {
  const { me, organizationId, setOrganizationId } = useAuth();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const currentOrg = me?.memberships.find((membership) => membership.organization_id === organizationId);

  async function logout() {
    await apiRequest('/auth/logout', { method: 'POST' });
    await queryClient.invalidateQueries({ queryKey: ['me'] });
    navigate('/login');
  }

  return (
    <div className="app-shell">
      <aside className={open ? 'sidebar open' : 'sidebar'}>
        <div className="brand"><span className="brand-mark">↗</span> HookRelay</div>
        <nav onClick={() => setOpen(false)}>
          {navItems.map(([to, label]) => <NavLink key={to} to={to} end={to === '/'}>{label}</NavLink>)}
        </nav>
        <div className="sidebar-foot"><span>At-least-once delivery</span><span className="dot" /></div>
      </aside>
      <main className="main-content">
        <header className="topbar">
          <button className="menu-button" onClick={() => setOpen((value) => !value)} aria-label="Toggle navigation">☰</button>
          <div className="topbar-spacer" />
          <label className="org-picker">Organization
            <select value={organizationId ?? ''} onChange={(event) => setOrganizationId(event.target.value)}>
              {me?.memberships.map((membership) => <option key={membership.organization_id} value={membership.organization_id}>{membership.name}</option>)}
            </select>
          </label>
          <div className="user-menu"><span>{me?.user.name}</span><button className="button ghost small" onClick={() => void logout()}>Sign out</button></div>
        </header>
        <div className="content-wrap">
          <div className="workspace-label">{currentOrg?.name} <span>·</span> {currentOrg?.role}</div>
          <Outlet />
        </div>
      </main>
    </div>
  );
}

export function Page({ title, eyebrow, actions, children }: { title: string; eyebrow?: string; actions?: ReactNode; children: ReactNode }) {
  return <section className="page"><div className="page-heading"><div>{eyebrow && <div className="eyebrow">{eyebrow}</div>}<h1>{title}</h1></div>{actions && <div className="page-actions">{actions}</div>}</div>{children}</section>;
}
