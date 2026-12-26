"""Product categories — a table, not a string on every product.

Revision ID: 0028_categories
Revises: 0027_exact_money
Create Date: 2026-11-22

`products.category` is a free-text column (VARCHAR(100)). That was enough to
print a label, and wrong for everything else a shop wants from a category:

  * two spellings of the same thing ("Beverages" / "beverages" / "Drinks") are
    three categories in every report and every donut chart;
  * renaming one means an UPDATE across the products table and a guess at
    which spellings were the same category;
  * a category cannot exist before the first product in it exists, so the shop
    cannot set up its shelf structure up front;
  * there is no place to hang anything else a category needs later (a default
    tax rate, an ordering for the picker, an archived flag).

This adds a real ``categories`` table per business and keeps
``products.category`` exactly as it is. Deliberately no backfill and no FK:
the string is still the source of truth for existing rows, so a shop that never
opens the Categories screen behaves precisely as it did, and this migration is
additive-only (no locking rewrite of ``products``, no data loss on downgrade).

``products.category_id`` is the forward path. Until a product is assigned a
category_id, its category string is what shows — so a half-migrated catalog is
readable rather than broken.
"""

from alembic import op
import sqlalchemy as sa

revision = "0028_categories"
down_revision = "0027_exact_money"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "categories",
        sa.Column("id", sa.Integer(), primary_key=True),
        # Tenant isolation, same shape as every other business-scoped table.
        sa.Column("business_id", sa.Integer(), sa.ForeignKey("businesses.id"), nullable=False),
        sa.Column("name", sa.String(length=100), nullable=False),
        # Colour for the picker and the donut chart. Optional: a category with
        # no colour is assigned one at render time from a fixed sequence, which
        # is better than making "pick a colour" block creating a category.
        sa.Column("color", sa.String(length=7), nullable=True),
        # Sort order in the picker. Two categories with the same position keep
        # a stable order because every query also orders by name.
        sa.Column("position", sa.Integer(), nullable=False, server_default="0"),
        # Archive instead of delete: a category referenced by a product cannot
        # vanish without breaking that product's label in old invoices.
        sa.Column("archived_at", sa.DateTime(), nullable=True),
        # Same universal structure as the rest of the schema (BSD Ch2.7).
        sa.Column("created_by", sa.String(length=255), nullable=True),
        sa.Column("updated_by", sa.String(length=255), nullable=True),
        sa.Column("created_at", sa.DateTime(), server_default=sa.func.now(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), server_default=sa.func.now(), nullable=False),
    )
    op.create_index("ix_categories_business_id", "categories", ["business_id"])
    # Case-insensitive uniqueness per tenant. A shop that has "Drinks" must not
    # be able to add "drinks" and split its own reports in two.
    op.create_index(
        "uq_categories_business_name",
        "categories",
        ["business_id", sa.text("lower(name)")],
        unique=True,
    )

    # The forward path from a product to the category row. Nullable on purpose:
    # see the module docstring — no backfill, no forced migration of live data.
    op.add_column("products", sa.Column("category_id", sa.Integer(), nullable=True))
    op.create_index("ix_products_category_id", "products", ["category_id"])
    op.create_foreign_key(
        "fk_products_category_id",
        "products",
        "categories",
        ["category_id"],
        ["id"],
        ondelete="SET NULL",
    )


def downgrade() -> None:
    op.drop_constraint("fk_products_category_id", "products", type_="foreignkey")
    op.drop_index("ix_products_category_id", table_name="products")
    op.drop_column("products", "category_id")
    op.drop_index("uq_categories_business_name", table_name="categories")
    op.drop_index("ix_categories_business_id", table_name="categories")
    op.drop_table("categories")
