/**
 * Current user's team role from the cached identity (/auth/me).
 *
 * Client-side mirror of the backend role matrix (TRD Ch17 §17.7:
 * authorization enforced at both client and backend). The backend remains
 * the hard gate; this only hides/read-only's what the backend refuses.
 */
import { useEffect, useState } from 'react';
import { fetchIdentity } from '../repositories/identity';
import { useApiClient } from '../services/api/client';

export function useTeamRole(): string | null {
  const api = useApiClient();
  const [role, setRole] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetchIdentity(api)
      .then((me) => !cancelled && setRole(me.role))
      .catch(() => !cancelled && setRole('owner'));
    return () => {
      cancelled = true;
    };
  }, [api]);

  return role;
}

/** True when the current user may manage the team (owner only). */
export function useIsTeamOwner(): boolean {
  return useTeamRole() === 'owner';
}

/**
 * Who may add and remove whom — the client mirror of backend/team.py.
 *
 * The backend is the gate; this only decides what to show. It must stay in
 * step with ROLE_RANK/MANAGER_GRANTABLE there, so the shape is deliberately the
 * same two functions: one for "may I hand out this role", one for "may I act on
 * this person".
 */
export const ROLE_RANK: Record<string, number> = {
  owner: 100,
  manager: 50,
  cashier: 10,
  sales: 10,
  inventory: 10,
  accountant: 10,
  viewer: 10,
};

/** Roles a given actor may assign. Empty for cashiers and below. */
export function grantableRoles(actor: string | null): string[] {
  if (actor === 'owner') return ['manager', 'cashier', 'sales', 'inventory', 'accountant', 'viewer'];
  if (actor === 'manager') return ['cashier'];
  return [];
}

/** Strictly senior: a manager cannot act on a peer, only the owner can. */
export function canManage(actor: string | null, targetRole: string): boolean {
  if (!actor || targetRole === 'owner') return false;
  return (ROLE_RANK[actor] ?? 0) > (ROLE_RANK[targetRole] ?? 0);
}

/** True when this user can do anything on the team page at all. */
export function canManageAnyTeam(actor: string | null): boolean {
  return actor === 'owner' || actor === 'manager';
}
