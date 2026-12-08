"""Product categories — one place for the rules, independent of HTTP.

Kept out of main.py for the same reason team.py is: the naming rule and the
archive rule are the parts with a decision in them, and they are testable
without building a request.
"""

from __future__ import annotations

import re
from typing import Optional

NAME_MAX = 100

# Collapse internal runs of whitespace and trim. " Soft  Drinks " and
# "Soft Drinks" are the same category to a human, and a shop that types both
# would otherwise get two rows that the unique index happens to allow.
_WHITESPACE = re.compile(r"\s+")


def normalise_name(raw: str) -> str:
    """The canonical spelling stored for a category.

    Title Case is deliberately NOT applied: "POS" and "POS/ATM" must not become
    "Pos" and "Pos/Atm", and a shop that types "rice" is not wrong. Only the
    whitespace is touched, which is the one thing that is never meaningful.
    """
    return _WHITESPACE.sub(" ", (raw or "").strip())


class CategoryError(ValueError):
    """A category request that cannot be honoured, with a message for the UI."""


def validate_name(raw: str) -> str:
    name = normalise_name(raw)
    if not name:
        raise CategoryError("Give the category a name.")
    if len(name) > NAME_MAX:
        raise CategoryError(f"A category name can be at most {NAME_MAX} characters.")
    return name


def validate_color(raw: Optional[str]) -> Optional[str]:
    """`#rrggbb`, or None. Not required — see the migration."""
    if raw is None or raw == "":
        return None
    colour = raw.strip()
    if not re.fullmatch(r"#[0-9a-fA-F]{6}", colour):
        raise CategoryError("A colour must look like #4a90d9.")
    return colour.lower()


def assert_can_archive(product_count: int) -> None:
    """Archiving is allowed with products attached; deleting is not.

    A category is a label, and archiving keeps the label on the products that
    already carry it — it only removes the category from the picker for new
    ones. Deleting a category that products point at would either orphan them
    (NULL) or silently re-label a year of invoices, so it is refused with a
    message that tells the shop what to do instead.
    """
    if product_count > 0:
        raise CategoryError(
            f"{product_count} product(s) still use this category. Archive it instead — "
            "archiving keeps it on those products and only hides it from the picker."
        )
