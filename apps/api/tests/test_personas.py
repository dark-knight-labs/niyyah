import pytest
from httpx import AsyncClient


@pytest.mark.asyncio
async def test_create_persona(auth_client: AsyncClient):
    resp = await auth_client.post("/api/v1/personas", json={
        "name": "Siddiq",
        "arabic_name": "الصِّدِّيق",
        "domain": "Practice + Dawah",
        "eventually": "Muslim Scholar",
    })
    assert resp.status_code == 201
    data = resp.json()
    assert data["name"] == "Siddiq"
    assert data["arabic_name"] == "الصِّدِّيق"


@pytest.mark.asyncio
async def test_list_personas(auth_client: AsyncClient):
    await auth_client.post("/api/v1/personas", json={"name": "P1", "domain": "D1"})
    await auth_client.post("/api/v1/personas", json={"name": "P2", "domain": "D2"})
    resp = await auth_client.get("/api/v1/personas")
    assert resp.status_code == 200
    assert len(resp.json()) >= 2


@pytest.mark.asyncio
async def test_update_persona(auth_client: AsyncClient):
    create = await auth_client.post("/api/v1/personas", json={"name": "Old", "domain": "D"})
    pid = create.json()["id"]
    resp = await auth_client.patch(f"/api/v1/personas/{pid}", json={"name": "New"})
    assert resp.status_code == 200
    assert resp.json()["name"] == "New"


@pytest.mark.asyncio
async def test_delete_persona(auth_client: AsyncClient):
    create = await auth_client.post("/api/v1/personas", json={"name": "Del", "domain": "D"})
    pid = create.json()["id"]
    resp = await auth_client.delete(f"/api/v1/personas/{pid}")
    assert resp.status_code == 204


@pytest.mark.asyncio
async def test_add_milestone(auth_client: AsyncClient):
    create = await auth_client.post("/api/v1/personas", json={"name": "M", "domain": "D"})
    pid = create.json()["id"]
    resp = await auth_client.post(f"/api/v1/personas/{pid}/milestones", json={
        "goal": "Complete CKA",
        "target_date": "2026-03-31",
    })
    assert resp.status_code == 201
    assert resp.json()["goal"] == "Complete CKA"


@pytest.mark.asyncio
async def test_persona_not_found(auth_client: AsyncClient):
    resp = await auth_client.get("/api/v1/personas/9999")
    assert resp.status_code == 404


@pytest.mark.asyncio
async def test_unlimited_personas_and_reorder(auth_client: AsyncClient):
    """B-182: free-tier cap removed — creating 5+ personas works and reorder persists exact sequence."""
    ids = []
    for idx in range(5):
        resp = await auth_client.post("/api/v1/personas", json={
            "name": f"Identity {idx + 1}",
            "domain": f"Domain {idx + 1}",
            "one_thing": f"Super Objective {idx + 1}",
            "color": "teal",
        })
        assert resp.status_code == 201, resp.text
        ids.append(resp.json()["id"])

    listed = (await auth_client.get("/api/v1/personas")).json()
    assert [p["id"] for p in listed] == ids

    reordered = [ids[2], ids[0], ids[4], ids[1], ids[3]]
    r = await auth_client.post("/api/v1/personas/reorder", json={"ids": reordered})
    assert r.status_code == 204
    listed_after = (await auth_client.get("/api/v1/personas")).json()
    assert [p["id"] for p in listed_after] == reordered

    # Deleting a middle identity and adding another appends cleanly at the end without order collision.
    del_resp = await auth_client.delete(f"/api/v1/personas/{reordered[1]}")
    assert del_resp.status_code == 204
    extra = await auth_client.post("/api/v1/personas", json={"name": "Identity 6", "domain": "D6", "one_thing": "Sixth"})
    assert extra.status_code == 201
    final_ids = [p["id"] for p in (await auth_client.get("/api/v1/personas")).json()]
    assert final_ids == [reordered[0], reordered[2], reordered[3], reordered[4], extra.json()["id"]]
