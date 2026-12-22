import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { apiRequest } from './api/client';
import type { Envelope, Me } from './types';

interface AuthValue {
  me: Me | null;
  loading: boolean;
  organizationId: string | null;
  setOrganizationId: (id: string) => void;
  refresh: () => Promise<void>;
}

const AuthContext = createContext<AuthValue | null>(null);
const STORAGE_KEY = 'hookrelay.organization_id';

export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const meQuery = useQuery({
    queryKey: ['me'],
    queryFn: () => apiRequest<Envelope<Me>>('/me'),
    retry: false,
    staleTime: 60_000,
  });
  const me = meQuery.data?.data ?? null;
  const [organizationId, setOrganizationIdState] = useState<string | null>(() => localStorage.getItem(STORAGE_KEY));

  useEffect(() => {
    if (!me?.memberships.length) return;
    const selected = me.memberships.some((membership) => membership.organization_id === organizationId)
      ? organizationId
      : me.memberships[0]?.organization_id ?? null;
    if (selected !== organizationId) setOrganizationIdState(selected);
    if (selected) localStorage.setItem(STORAGE_KEY, selected);
  }, [me, organizationId]);

  const value = useMemo<AuthValue>(() => ({
    me,
    loading: meQuery.isPending,
    organizationId,
    setOrganizationId: (id) => {
      setOrganizationIdState(id);
      localStorage.setItem(STORAGE_KEY, id);
      void queryClient.invalidateQueries({ queryKey: ['dashboard'] });
    },
    refresh: async () => { await queryClient.invalidateQueries({ queryKey: ['me'] }); },
  }), [me, meQuery.isPending, organizationId, queryClient]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthValue {
  const value = useContext(AuthContext);
  if (!value) throw new Error('useAuth must be used inside AuthProvider');
  return value;
}

export function ProtectedRoute({ children }: { children: ReactNode }) {
  const location = useLocation();
  const { me, loading } = useAuth();
  if (loading) return <div className="center-state"><Spinner /> Loading your workspace…</div>;
  if (!me) return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  return <>{children}</>;
}

export function Spinner() { return <span className="spinner" aria-label="Loading" />; }
