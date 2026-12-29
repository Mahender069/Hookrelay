import { useState, type ReactNode } from 'react';
import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { apiRequest } from '../api/client';
import { useAuth } from '../auth';

type NavIcon = 'overview' | 'endpoints' | 'events' | 'deliveries' | 'keys';

const navItems: { to: string; label: string; icon: NavIcon }[] = [
  { to: '/', label: 'Overview', icon: 'overview' },
  { to: '/endpoints', label: 'Endpoints', icon: 'endpoints' },
  { to: '/events', label: 'Events', icon: 'events' },
  { to: '/deliveries', label: 'Deliveries', icon: 'deliveries' },
  { to: '/api-keys', label: 'API keys', icon: 'keys' },
];

export function Brand({ inverse = false }: { inverse?: boolean }) {
  return <div className={`brand brand-lockup${inverse ? ' brand-inverse' : ''}`}><span className="brand-mark" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none"><path d="M6 18 18 6M9 6h9v9" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" /></svg></span><span><strong className="brand-name">HookRelay</strong><small className="brand-caption">delivery control plane</small></span></div>;
}

function NavGlyph({ icon }: { icon: NavIcon }) {
  const paths: Record<NavIcon, ReactNode> = {
    overview: <><rect x="4" y="4" width="6" height="6" rx="1" /><rect x="14" y="4" width="6" height="6" rx="1" /><rect x="4" y="14" width="6" height="6" rx="1" /><rect x="14" y="14" width="6" height="6" rx="1" /></>,
    endpoints: <><circle cx="6" cy="12" r="2.5" /><circle cx="18" cy="6" r="2.5" /><circle cx="18" cy="18" r="2.5" /><path d="m8.3 10.8 7.4-3.7M8.3 13.2l7.4 3.7" /></>,
    events: <><path d="M5 6h14M5 12h14M5 18h8" /><circle cx="18" cy="18" r="2" /></>,
    deliveries: <><path d="M4 7h10M4 12h16M4 17h10" /><path d="m17 5 3 2-3 2M7 15l-3 2 3 2" /></>,
    keys: <><circle cx="8" cy="15" r="3" /><path d="m10.3 12.7 6.7-6.7 3 3-2 2-1.5-1.5-2 2 1.5 1.5-2 2" /></>,
  };
  return <svg className="nav-glyph" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[icon]}</svg>;
}

export function AppShell() {
  const { me, organizationId, setOrganizationId } = useAuth();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const currentOrg = me?.memberships.find((membership) => membership.organization_id === organizationId);
  const displayName = me?.user.name || me?.user.email || 'Account';
  const initial = displayName.charAt(0).toUpperCase() || 'A';

  async function logout() {
    await apiRequest('/auth/logout', { method: 'POST' });
    await queryClient.invalidateQueries({ queryKey: ['me'] });
    navigate('/login');
  }

  return (
    <div className="app-shell">
      <aside className={open ? 'sidebar open' : 'sidebar'}>
        <div className="sidebar-header"><Brand /></div>
        <div className="sidebar-section-label">Workspace</div>
        <nav className="primary-nav" onClick={() => setOpen(false)}>
          {navItems.map(({ to, label, icon }) => <NavLink key={to} to={to} end={to === '/'}><span className="nav-icon"><NavGlyph icon={icon} /></span><span>{label}</span></NavLink>)}
        </nav>
        <div className="sidebar-foot"><div className="sidebar-status"><span className="status-line">All systems operational</span><small>At-least-once delivery</small></div><span className="sidebar-version">v1</span></div>
      </aside>
      <main className="main-content">
        <header className="topbar">
          <button className="menu-button" onClick={() => setOpen((value) => !value)} aria-label="Toggle navigation">☰</button>
          <div className="topbar-context"><span className="topbar-kicker">CONTROL PLANE</span><span className="topbar-divider">/</span><span>Operations</span></div>
          <div className="topbar-spacer" />
          <label className="org-picker"><span>Workspace</span><select value={organizationId ?? ''} onChange={(event) => setOrganizationId(event.target.value)}>{me?.memberships.map((membership) => <option key={membership.organization_id} value={membership.organization_id}>{membership.name}</option>)}</select></label>
          <div className="user-menu"><span className="user-avatar" aria-hidden="true">{initial}</span><div className="user-copy"><strong>{displayName}</strong><small>{currentOrg?.role ?? 'Member'}</small></div><button className="button ghost small" onClick={() => void logout()}>Sign out</button></div>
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
