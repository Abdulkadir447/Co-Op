"""Team model — memberships, roles, invitations (TRD Ch17 §17.7).

v1 ships a single role (Business Owner). The team model here is the
foundation the owner can already use to grant access ahead of multi-seat
sales: the roles from §17.7 are defined and enforced at the
backend, and the client mirrors the same matrix.

Role semantics (owner is implicit — ``businesses.owner_id``):
  owner      full access, incl. team management + billing
  manager    business operations (settings/imports/sync) — no team, no billing
  sales      customers + orders write; everything else read
  inventory  products + stock write; everything else read
  accountant read-only everywhere, plus report exports
  viewer     read-only everywhere

Enforcement is a choke point in ``get_current_business`` (every business
endpoint depends on it): mutations are checked against WRITE_MATRIX by
request path; team-management endpoints additionally require the owner.
"""

from __future__ import annotations

from fastapi import Depends, HTTPException, Request, status

from .clerk_auth import ClerkUser, verify_clerk_token

TEAM_ROLES = ("manager", "cashier", "sales", "inventory", "accountant", "viewer")
ROLE_LABELS = {
    "owner": "Business Owner",
    "manager": "Manager",
    "cashier": "Cashier",
    "sales": "Sales Staff",
    "inventory": "Inventory Staff",
    "accountant": "Accountant",
    "viewer": "Read-only Viewer",
}

# ---------------------------------------------------------------------------
# Who may add and remove whom.
#
# The hierarchy is two ranks, not a ladder: the **owner** is the only account
# that cannot be removed, and a **manager** may manage cashiers but nothing
# else. Two rules make that safe:
#
#   * nobody may grant a role at or above their own (a manager cannot mint
#     another manager, or they could duplicate themselves past the owner);
#   * nobody may act on a peer or a superior (a manager cannot demote or remove
#     another manager, even one the owner appointed).
#
# Every check below is expressed as a pair of ranks so the rule is one function
# rather than a matrix of ifs that has to be re-read to be trusted.
# ---------------------------------------------------------------------------
ROLE_RANK = {
    "owner": 100,
    "manager": 50,
    "cashier": 10,
    # The four legacy seats sit at cashier rank: operational staff, below a
    # manager. They keep their existing permissions (see WRITE_MATRIX) and are
    # managed by the owner only, because a manager has no business re-scoping a
    # role it cannot assign.
    "sales": 10,
    "inventory": 10,
    "accountant": 10,
    "viewer": 10,
}
# A manager may grant exactly these. Nothing above, nothing sideways.
MANAGER_GRANTABLE = ("cashier",)


def can_grant(actor: str, role: str) -> bool:
    """Whether ``actor`` may hand out ``role``."""
    if actor == "owner":
        return role != "owner"
    if actor == "manager":
        return role in MANAGER_GRANTABLE
    return False


def can_manage(actor: str, target_role: str) -> bool:
    """Whether ``actor`` may change or remove a member holding ``target_role``.

    Strictly greater rank, so:
      owner   -> manager, cashier, and the legacy seats. Never another owner.
      manager -> cashier only. Not a peer manager, not the owner.
    """
    if target_role == "owner":
        return False
    return ROLE_RANK.get(actor, 0) > ROLE_RANK.get(target_role, 0)


def assert_can_grant(actor: str, role: str) -> None:
    from fastapi import HTTPException

    if not can_grant(actor, role):
        raise HTTPException(
            status_code=403,
            detail=(
                f"A {ROLE_LABELS.get(actor, actor)} cannot assign that role. "
                + (
                    "Managers can add cashiers."
                    if actor == "manager"
                    else "Only the owner can manage the team."
                )
            ),
        )


def assert_can_manage(actor: str, target_role: str) -> None:
    from fastapi import HTTPException

    if not can_manage(actor, target_role):
        raise HTTPException(
            status_code=403,
            detail=(
                f"A {ROLE_LABELS.get(actor, actor)} cannot change or remove a "
                f"{ROLE_LABELS.get(target_role, target_role)}."
            ),
        )

# Path prefix -> roles allowed to write there. Anything not listed is
# readable by every role and writable only by owner/manager (the conservative
# default for future surfaces).
WRITE_MATRIX: dict[str, tuple[str, ...]] = {
    # Sales domain: customers + orders. A cashier's whole job is here.
    "/customers": ("owner", "manager", "cashier", "sales"),
    "/orders": ("owner", "manager", "cashier", "sales"),
    # Inventory domain: products + stock. Categories are catalog structure, so
    # whoever maintains shelves maintains the labels on them.
    "/categories": ("owner", "manager", "inventory"),
    "/products": ("owner", "manager", "inventory"),
    "/inventory": ("owner", "manager", "inventory"),
    # Imports touch every domain; any operational role may run them.
    "/imports": ("owner", "manager", "sales", "inventory"),  # not a cashier's job
    # Invoicing: sales raises the paperwork, the accountant maintains it, and a
    # cashier hands the customer their receipt.
    "/invoices": ("owner", "manager", "cashier", "sales", "accountant"),
    # Sync is an operational, not an administrative surface.
    "/sync": ("owner", "manager"),
}

# Endpoints that stay owner-only even for managers.
#
# `/team` used to be here. It cannot be any more: a manager now adds and removes
# cashiers, so the whole surface cannot be closed to them. Access to the team
# endpoints is decided per action instead, by ``assert_can_manage`` /
# ``assert_can_grant`` — which is strictly stronger than a path prefix, because
# it can tell a manager from a manager *acting on a peer*. Billing, audit,
# backups and business settings remain owner-only.
OWNER_ONLY_PREFIXES = (
    "/billing",
    "/audit",
    "/backups",
    "/business/settings",
)

# Any authenticated member may use these regardless of role.
ROLE_AGNOSTIC_PREFIXES = (
    "/ai/",
    "/ai",
    "/onboarding",
    "/reports/meta",
    "/dashboard",
)


def role_can_write(role: str, path: str) -> bool:
    """Whether ``role`` may mutate ``path``.

    ``path`` is the FULL request path. The owner-only check runs against it
    before the first segment is stripped, because the entries there are not
    all one segment deep: ``/business/settings`` is a two-segment surface, and
    comparing its *prefix* ("/business") against the tuple never matched — so
    a manager could rewrite the currency, tax rate and legal name that print
    on every invoice.
    """
    if role == "owner":
        return True
    if role == "manager":
        return not path.startswith(OWNER_ONLY_PREFIXES)
    allowed = WRITE_MATRIX.get(_path_prefix(path), None)
    if allowed is None:
        return False
    return role in allowed


def _path_prefix(path: str) -> str:
    """First segment of the path (/customers/1 -> /customers)."""
    parts = [p for p in path.split("/") if p]
    return "/" + parts[0] if parts else path


def assert_can_write(role: str, method: str, path: str) -> None:
    """403 unless the role may perform this mutation on this path.

    Called from get_current_business — the single choke point every business
    endpoint already passes through. Reads are always allowed; writes are
    checked against WRITE_MATRIX (owner/manager by default on unlisted
    surfaces); AI/onboarding/dashboard/report-meta are role-agnostic.
    """
    if method in ("GET", "HEAD", "OPTIONS"):
        return
    if any(path.startswith(p) for p in ROLE_AGNOSTIC_PREFIXES):
        return
    if not role_can_write(role, path):
        # Tier 4 visibility: a refusal is a security signal, not just a 403.
        # Without this line an escalation attempt leaves no trace anywhere —
        # there is nothing to alert on. security_event() always logs at
        # WARNING and POSTs to SECURITY_ALERT_WEBHOOK when configured, and
        # deep-redacts the payload before it leaves the process.
        from .security_events import security_event

        security_event(
            "authz_denied",
            role=role,
            method=method,
            route=_path_prefix(path),
        )
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=f"Role {role!r} cannot perform this action",
        )


async def get_current_role(
    request: Request,
    user: ClerkUser = Depends(verify_clerk_token),
) -> str:
    """The caller's role for the tenant resolved by get_current_business.

    get_current_business runs first (FastAPI resolves the shared dependency
    chain in order) and stores the role on request.state; this dependency
    just surfaces it for endpoints that need an explicit check.
    """
    return getattr(request.state, "team_role", "owner")


async def require_owner(
    request: Request,
    role: str = Depends(get_current_role),
) -> str:
    if role != "owner":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only the business owner can manage the team",
        )
    return role


async def require_team_manager(
    role: str = Depends(get_current_role),
) -> str:
    """Any role that may manage *somebody* — i.e. owner or manager.

    A cashier reaching a team endpoint gets 403 here. What they may actually do
    to a given member is decided by ``assert_can_manage``/``assert_can_grant``,
    because that depends on the target as well as the actor.
    """
    if role not in ("owner", "manager"):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only the owner or a manager can manage the team",
        )
    return role


def require_any(*roles: str):
    """A dependency that admits only the listed roles.

    Needed because ``assert_can_write`` is a *write* gate: every GET passes it.
    The data exports and the audit trail are reads that carry the whole
    tenant's history, so they get an explicit check rather than inheriting the
    "reads are always allowed" rule.
    """

    async def dependency(role: str = Depends(get_current_role)) -> str:
        if role not in roles:
            from .security_events import security_event

            security_event("role_denied", role=role, allowed=list(roles))
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"Role {role!r} cannot read this surface",
            )
        return role

    return dependency


async def require_manager(
    request: Request,
    role: str = Depends(get_current_role),
) -> str:
    if role not in ("owner", "manager"):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Owner or manager access required",
        )
    return role
