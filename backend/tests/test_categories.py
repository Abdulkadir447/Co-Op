"""Product categories — tenant-owned, named once, archived not deleted.

The behaviours worth pinning are the ones a shop would hit in the first week:
typing "Drinks" when "drinks" exists, archiving something 40 products use, and
the fact that one shop must never see another's shelf structure.
"""

import pytest


async def _owner(api, user="owner-cat", email="cat-owner@example.com"):
    api.set_user(user, email=email)
    resp = await api.client.get("/auth/me")
    assert resp.status_code == 200, resp.text
    return resp.json()


async def _create(api, name, color=None):
    payload = {"name": name}
    if color:
        payload["color"] = color
    return await api.client.post("/categories", json=payload)


@pytest.mark.asyncio
async def test_create_and_list_a_category(api):
    await _owner(api)
    resp = await _create(api, "Electronics", "#4a90d9")
    assert resp.status_code == 201, resp.text
    created = resp.json()
    assert created["name"] == "Electronics"
    assert created["color"] == "#4a90d9"
    assert created["archived"] is False

    listed = (await api.client.get("/categories")).json()["categories"]
    assert [c["name"] for c in listed] == ["Electronics"]


@pytest.mark.asyncio
async def test_names_are_case_insensitive_per_business(api):
    """"Drinks" and "drinks" would split one category into two reports."""
    await _owner(api)
    assert (await _create(api, "Drinks")).status_code == 201

    clash = await _create(api, "drinks")
    assert clash.status_code == 409, clash.text
    assert "drinks" in clash.json()["detail"].lower()

    # Only one row exists, which is the part that matters.
    listed = (await api.client.get("/categories")).json()["categories"]
    assert len(listed) == 1


@pytest.mark.asyncio
async def test_whitespace_is_normalised_not_rejected(api):
    """"Soft  Drinks " is the same category to a human; store it as one."""
    await _owner(api)
    created = (await _create(api, "  Soft   Drinks  ")).json()
    assert created["name"] == "Soft Drinks"

    # And the normalised form is what the duplicate check compares against.
    assert (await _create(api, "soft drinks")).status_code == 409


@pytest.mark.asyncio
async def test_an_empty_name_is_refused_with_a_sentence(api):
    await _owner(api)
    resp = await _create(api, "   ")
    assert resp.status_code == 422
    assert "name" in resp.json()["detail"].lower()


@pytest.mark.asyncio
async def test_a_bad_colour_is_refused(api):
    await _owner(api)
    resp = await _create(api, "Food", "#nope")
    assert resp.status_code == 422
    # The message names the expected format rather than leaking a regex.
    assert "#4a90d9" in resp.json()["detail"]


@pytest.mark.asyncio
async def test_categories_do_not_leak_between_businesses(api):
    """The whole point of a per-tenant table."""
    await _owner(api, "owner-one", "one@example.com")
    assert (await _create(api, "Electronics")).status_code == 201

    # A second business, with its own owner and its own sign-in.
    api.set_user("owner-two", email="two@example.com")
    await api.client.get("/auth/me")
    assert (await _create(api, "Groceries")).status_code == 201

    listed = (await api.client.get("/categories")).json()["categories"]
    assert [c["name"] for c in listed] == ["Groceries"]

    # And the other shop's category id is not addressable from here.
    other_id = 1
    resp = await api.client.patch(f"/categories/{other_id}", json={"name": "Hijacked"})
    assert resp.status_code == 404, resp.text


@pytest.mark.asyncio
async def test_same_name_is_fine_in_a_different_business(api):
    await _owner(api, "owner-a2", "a2@example.com")
    assert (await _create(api, "Food")).status_code == 201

    api.set_user("owner-b2", email="b2@example.com")
    await api.client.get("/auth/me")
    assert (await _create(api, "Food")).status_code == 201


@pytest.mark.asyncio
async def test_renaming_moves_the_products_with_it(api):
    """A rename must not leave forty products labelled with the old name."""
    await _owner(api)
    category = (await _create(api, "Beaverages")).json()

    product = await api.client.post(
        "/products",
        json={
            "sku": "DRK-1",
            "name": "Malt",
            "unit_price": "500.00",
            "category_id": category["id"],
        },
    )
    assert product.status_code == 201, product.text
    # The string column mirrors the category, for exports and printed invoices.
    assert product.json()["category"] == "Beaverages"

    resp = await api.client.patch(f"/categories/{category['id']}", json={"name": "Beverages"})
    assert resp.status_code == 200, resp.text
    assert resp.json()["product_count"] == 1

    listed = (await api.client.get("/products")).json()
    rows = listed["items"]
    assert rows[0]["category"] == "Beverages"


@pytest.mark.asyncio
async def test_a_category_in_use_cannot_be_deleted_but_can_be_archived(api):
    """Delete would orphan the product or silently re-label old invoices."""
    await _owner(api)
    category = (await _create(api, "Electronics")).json()
    await api.client.post(
        "/products",
        json={
            "sku": "TV-1",
            "name": "14-inch TV",
            "unit_price": "45000.00",
            "category_id": category["id"],
        },
    )

    refused = await api.client.delete(f"/categories/{category['id']}")
    assert refused.status_code == 409, refused.text
    detail = refused.json()["detail"]
    assert "1 product" in detail
    # The message must offer the way out, not just say no.
    assert "archive" in detail.lower()

    # Archiving is allowed with products attached, and hides it from the picker.
    archived = await api.client.patch(f"/categories/{category['id']}", json={"archived": True})
    assert archived.status_code == 200, archived.text
    assert archived.json()["archived"] is True

    picker = (await api.client.get("/categories")).json()["categories"]
    assert picker == []
    everything = (
        await api.client.get("/categories?include_archived=true")
    ).json()["categories"]
    assert [c["name"] for c in everything] == ["Electronics"]

    # The product keeps its label — that is the reason to archive, not delete.
    listed = (await api.client.get("/products")).json()
    rows = listed["items"]
    assert rows[0]["category"] == "Electronics"


@pytest.mark.asyncio
async def test_an_unused_category_can_be_deleted(api):
    await _owner(api)
    category = (await _create(api, "Temporary")).json()
    assert (await api.client.delete(f"/categories/{category['id']}")).status_code == 200
    assert (await api.client.get("/categories")).json()["categories"] == []


@pytest.mark.asyncio
async def test_a_cashier_may_not_create_categories(api):
    """Categories are catalog structure, not a point-of-sale action."""
    api.set_user("owner-cat3", email="owner3@example.com")
    await api.client.get("/auth/me")
    invite = await api.client.post(
        "/team/invites", json={"email": "till-cat@example.com", "role": "cashier"}
    )
    assert invite.status_code == 201, invite.text

    api.set_user("cashier-cat", email="till-cat@example.com")
    accept = await api.client.post(
        "/team/invites/accept", json={"token": invite.json()["token"]}
    )
    assert accept.status_code == 200, accept.text

    resp = await _create(api, "Sneaky")
    assert resp.status_code == 403, resp.text


@pytest.mark.asyncio
async def test_patching_one_field_leaves_the_others_alone(api):
    """A PATCH with only a colour must not wipe the name."""
    await _owner(api)
    category = (await _create(api, "Food", "#112233")).json()
    resp = await api.client.patch(f"/categories/{category['id']}", json={"color": "#445566"})
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["name"] == "Food"
    assert body["color"] == "#445566"
