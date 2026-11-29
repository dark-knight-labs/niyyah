"""Weekly log #product tags: parsed from an entry's text, validated against the user's products, with the stream rules of the log."""
from datetime import timedelta

import pytest

from app.models.planner import PlannerProduct, QuarterStream
from tests.conftest import TestSession
from tests.test_capture_sync import WEEKLY, add_streams, cid, device
from tests.test_device_tokens import ITEMS, bearer
from tests.test_weekly_log_crud import entries, log


async def add_products(*rows):
    """(block, slug, name) rows for user 1."""
    async with TestSession() as db:
        for n, (block, slug, name) in enumerate(rows):
            db.add(PlannerProduct(user_id=1, block=block, slug=slug, name=name, position=n))
        await db.commit()


async def setup():
    await add_streams(("kahf", "Kahf", False, "committed"), ("alisha", "Alisha", False, "committed"), ("old", "Old", False, "archived"))
    await add_products(("kahf", "dns", "DNS"), ("kahf", "router", "Router"), ("alisha", "cart", "Cart"),
                       ("kahf", "shared", "Shared"), ("alisha", "shared", "Shared"), ("old", "ghost", "Ghost"))


async def entry(client, today, text):
    return next(e for d in (await log(client, today))["days"] for e in d["entries"] if e["text"] == text)


def new(today, text, **extra):
    return {"text": text, "day": today.isoformat(), "in_log": True, **extra}


@pytest.mark.asyncio
async def test_a_tag_of_the_entrys_stream_becomes_a_product_and_leaves_the_text(db_client):
    client, today = db_client
    await setup()
    res = await client.post(ITEMS, json=new(today, "Fix resolver #DNS and #router", stream="kahf"))
    assert res.status_code == 201, res.text
    assert res.json()["title"] == "Fix resolver and" and res.json()["products"] == ["dns", "router"]
    seen = await entry(client, today, "Fix resolver and")
    assert seen["stream"] == "kahf" and seen["products"] == ["dns", "router"]


@pytest.mark.asyncio
async def test_unknown_and_foreign_tags_stay_literal_text(db_client):
    client, today = db_client
    await setup()
    res = await client.post(ITEMS, json=new(today, "Order #cart and #nope #oct", stream="kahf"))  # cart is Alisha's, nope is nobody's, oct is a month
    assert res.status_code == 201
    assert res.json()["title"] == "Order #cart and #nope #oct" and res.json()["products"] == []


@pytest.mark.asyncio
async def test_no_stream_and_one_owner_sets_the_stream(db_client):
    client, today = db_client
    await setup()
    res = await client.post(ITEMS, json=new(today, "Add to basket #cart"))
    assert res.status_code == 201
    assert res.json()["stream"] == "alisha" and res.json()["products"] == ["cart"] and res.json()["title"] == "Add to basket"
    # a later tag of another stream is not valid once the stream is fixed: it stays text
    res = await client.post(ITEMS, json=new(today, "Both #cart #dns"))
    assert res.json()["stream"] == "alisha" and res.json()["products"] == ["cart"] and res.json()["title"] == "Both #dns"


@pytest.mark.asyncio
async def test_ambiguous_tag_keeps_the_entry_unfiled_and_the_tag_literal(db_client):
    client, today = db_client
    await setup()
    res = await client.post(ITEMS, json=new(today, "Check #shared"))
    assert res.status_code == 201
    assert res.json()["stream"] is None and res.json()["products"] == [] and res.json()["title"] == "Check #shared"
    assert (await entry(client, today, "Check #shared"))["stream"] is None
    # an unambiguous tag next to it decides the stream, and then the ambiguous one is that stream's own product
    res = await client.post(ITEMS, json=new(today, "Both #shared #cart"))
    assert res.json()["stream"] == "alisha" and res.json()["products"] == ["shared", "cart"] and res.json()["title"] == "Both"


@pytest.mark.asyncio
async def test_archived_stream_products_do_not_resolve_and_the_stream_rule_holds(db_client):
    client, today = db_client
    await setup()
    res = await client.post(ITEMS, json=new(today, "Haunted #ghost"))
    assert res.status_code == 201 and res.json()["stream"] is None and res.json()["title"] == "Haunted #ghost"
    for bad in ("old", "nope"):  # the v1.35.0 shapes
        res = await client.post(ITEMS, json=new(today, "x #dns", stream=bad))
        assert res.status_code == 422 and res.json()["detail"] == "unknown stream"


@pytest.mark.asyncio
async def test_a_text_of_only_tags_keeps_them(db_client):
    client, today = db_client
    await setup()
    res = await client.post(ITEMS, json=new(today, "#dns", stream="kahf"))
    assert res.status_code == 201 and res.json()["title"] == "#dns" and res.json()["products"] == []


@pytest.mark.asyncio
async def test_explicit_products_are_checked_against_the_stream(db_client):
    client, today = db_client
    await setup()
    ok = await client.post(ITEMS, json=new(today, "picked", stream="kahf", products=["dns", "DNS", "router"]))
    assert ok.status_code == 201 and ok.json()["products"] == ["dns", "router"]
    bad = await client.post(ITEMS, json=new(today, "wrong", stream="kahf", products=["cart"]))
    assert bad.status_code == 422 and "unknown product" in bad.json()["detail"]
    none = await client.post(ITEMS, json=new(today, "no stream", products=["dns"]))
    assert none.status_code == 422 and none.json()["detail"] == "products need a stream"


@pytest.mark.asyncio
async def test_edit_stream_and_products_and_hashtags_together(db_client):
    client, today = db_client
    await setup()
    made = (await client.post(ITEMS, json=new(today, "Item-1"))).json()
    url = f"{ITEMS}/{made['id']}"
    # a stream and products by hand
    res = await client.patch(url, json={"in_log": True, "stream": "kahf", "products": ["dns"]})
    assert res.status_code == 200 and res.json()["stream"] == "kahf" and res.json()["products"] == ["dns"]
    # a hashtag typed into the text adds to them
    res = await client.patch(url, json={"in_log": True, "text": "Item-1 #router"})
    assert res.json()["title"] == "Item-1" and res.json()["products"] == ["dns", "router"] and res.json()["stream"] == "kahf"
    # a text edit with no tags leaves the products alone
    res = await client.patch(url, json={"in_log": True, "text": "Item one"})
    assert res.json()["products"] == ["dns", "router"]
    # a new stream keeps only the products it has (pickStream); "shared" is in both
    await client.patch(url, json={"in_log": True, "products": ["dns", "shared"]})
    res = await client.patch(url, json={"in_log": True, "stream": "alisha"})
    assert res.json()["stream"] == "alisha" and res.json()["products"] == ["shared"]
    # Unfiled has no products, and the entry stays in the log
    res = await client.patch(url, json={"in_log": True, "stream": None})
    assert res.json()["stream"] is None and res.json()["products"] == []
    assert "Item one" in entries(await log(client, today))
    # a hashtag files an Unfiled entry under its single owner
    res = await client.patch(url, json={"in_log": True, "text": "Item one #cart"})
    assert res.json()["stream"] == "alisha" and res.json()["products"] == ["cart"]
    # products of another stream are refused, the stream rule keeps its 422 shape
    res = await client.patch(url, json={"in_log": True, "products": ["dns"]})
    assert res.status_code == 422 and "unknown product" in res.json()["detail"]
    for bad in ("old", "nope"):
        res = await client.patch(url, json={"in_log": True, "stream": bad})
        assert res.status_code == 422 and res.json()["detail"] == "unknown stream"
    # without in_log the older rule stays: a #word is a free tag, whatever it is
    res = await client.patch(url, json={"text": "plain #whatever"})
    assert res.json()["title"] == "plain" and "whatever" in res.json()["products"]


@pytest.mark.asyncio
async def test_older_free_tags_survive_a_pick_in_the_same_stream(db_client):
    client, today = db_client
    await setup()
    made = (await client.post(ITEMS, json={"text": "legacy #freeform", "day": today.isoformat(), "stream": "kahf"})).json()
    assert made["products"] == ["freeform"]
    res = await client.patch(f"{ITEMS}/{made['id']}", json={"in_log": True, "products": ["freeform", "dns"]})
    assert res.status_code == 200 and res.json()["products"] == ["freeform", "dns"]


@pytest.mark.asyncio
async def test_device_captures_keep_the_old_tag_rule_and_tokens_stay_scoped(db_client):
    client, today = db_client
    await setup()
    as_device = await device(client)
    res = await client.post(ITEMS, headers=as_device, json={"text": "from phone #whatever", "day": today.isoformat(), "stream": "kahf", "in_log": True, "client_id": cid()})
    assert res.status_code == 201 and res.json()["products"] == ["whatever"]  # in_log is ignored for a device: nothing new applies
    made = (await client.post(ITEMS, json=new(today, "mine"))).json()
    assert (await client.patch(f"{ITEMS}/{made['id']}", headers=as_device, json={"in_log": True, "stream": "kahf"})).status_code == 403
    assert (await client.get(WEEKLY, headers=as_device)).status_code == 403


@pytest.mark.asyncio
async def test_lines_made_one_by_one_land_unfiled_then_resolve(db_client):
    """What the bulk add sends: one create per line, no stream, no products (the web client calls this once per line)."""
    client, today = db_client
    await setup()
    for text in ("Item-1", "Item-2", "Item-3"):
        assert (await client.post(ITEMS, json=new(today, text))).status_code == 201
    seen = entries(await log(client, today))
    assert all(seen[t][1] is None for t in ("Item-1", "Item-2", "Item-3"))
    assert (await entry(client, today, "Item-2"))["products"] == []
