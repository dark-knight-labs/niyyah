import pytest

S = "/api/v1/vault/schedule"
C = "/api/v1/vault/config/schedule"
META = {"city": "Leeds", "lat": 53.8, "lon": -1.55, "tz": "Europe/London", "method": "mwl", "madhab": "hanafi", "weekend_days": ["sat", "sun"]}
ROW = {"block": "soul", "start": "fajr", "end": "sunrise", "what": "Quran", "stream": None}


@pytest.mark.asyncio
async def test_save_then_read_back(db_client):
    client, _ = db_client
    res = await client.put(C, json={"meta": META, "weekday": [ROW, {**ROW, "block": "ot", "start": "08:30", "end": "dhuhr-10", "stream": "studio"}], "weekend": [ROW]})
    assert res.status_code == 200
    body = (await client.get(S)).json()
    assert body["meta"]["city"] == "Leeds" and body["meta"]["weekend_days"] == ["sat", "sun"]
    assert [r["block"] for r in body["days"]["weekday"]] == ["soul", "ot"] and body["days"]["weekday"][1]["stream"] == "studio"


@pytest.mark.asyncio
async def test_validation(db_client):
    client, _ = db_client
    def put(**over):
        payload = {"meta": META, "weekday": [ROW], "weekend": [ROW]}
        payload.update(over)
        return client.put(C, json=payload)
    cases = [
        ({"weekday": [{**ROW, "start": "25:00"}]}, "time"),
        ({"weekday": [{**ROW, "block": "nope"}]}, "block"),
        ({"weekday": [{**ROW, "stream": "ghost"}]}, "stream"),
        ({"weekday": []}, "weekday"),
        ({"meta": {**META, "lat": 123}}, "latitude"),
        ({"meta": {**META, "tz": "Mars/Base"}}, "time zone"),
        ({"meta": {**META, "method": "astrology"}}, "method"),
        ({"meta": {**META, "weekend_days": ["mon", "tue", "wed", "thu", "fri", "sat", "sun"]}}, "weekend"),
        ({"meta": {**META, "weekend_days": ["funday"]}}, "weekend"),
    ]
    for over, word in cases:
        res = await put(**over)
        assert res.status_code == 422 and word in res.json()["detail"].lower(), (over, res.text)
    for invalid in [-1, 7, "1", True]:
        assert (await put(meta={**META, "week_start": invalid})).status_code == 422
    saved = await put(meta={**META, "week_start": 6})
    assert saved.json()["meta"]["week_start"] == 6
    assert (await put(meta={**META, "week_start": 0})).json()["meta"]["week_start"] == 0
    assert (await put()).json()["meta"]["week_start"] == 0  # an older client omits the setting: the saved choice stays
    assert (await put(meta={**META, "lat": None, "lon": None})).status_code == 200  # a new account may not have a location yet
    assert (await put(meta={**META, "lat": 10, "lon": None})).status_code == 422


@pytest.mark.asyncio
async def test_week_start_is_unset_until_someone_saves_it(db_client):
    """Sunday is the default without writing anything: the saved schedule carries no key, and a save that does not send it adds none."""
    client, _ = db_client
    assert "week_start" not in (await client.get("/api/v1/vault/schedule")).json()["meta"]
    again = await client.put(C, json={"meta": META, "weekday": [ROW], "weekend": [ROW]})
    assert again.status_code == 200 and "week_start" not in again.json()["meta"]
