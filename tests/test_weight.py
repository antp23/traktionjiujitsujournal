"""Weight log endpoints (/weight)."""
from datetime import datetime, timedelta

from sqlalchemy import create_engine, text

from app import migrations


def _post(client, headers, **body):
    return client.post("/weight", headers=headers, json=body)


def test_create_and_list(client, auth_headers):
    h = auth_headers()
    r = _post(client, h, recorded_at="2026-12-10T07:15:32", weight_lbs=185.26, body_fat_pct=18.4, bmi=26.1)
    assert r.status_code == 201, r.text
    body = r.json()
    assert body["created"] is True
    assert body["recorded_at"] == "2026-12-10T07:15"  # normalized to the minute
    assert body["weight_lbs"] == 185.26
    assert body["source"] == "manual"
    assert body["id"]

    listing = client.get("/weight?days=all", headers=h).json()
    assert [e["id"] for e in listing["entries"]] == [body["id"]]
    s = listing["summary"]
    assert s["latest_lbs"] == 185.26
    assert s["latest_recorded_at"] == "2026-12-10T07:15"
    assert s["latest_body_fat_pct"] == 18.4
    assert s["latest_bmi"] == 26.1
    assert s["change_lbs"] is None
    assert s["count"] == 1


def test_kg_conversion(client, auth_headers):
    h = auth_headers()
    r = _post(client, h, recorded_at="2026-12-11", weight_kg=84)
    assert r.status_code == 201, r.text
    assert r.json()["weight_lbs"] == round(84 * 2.20462262185, 2) == 185.19
    assert r.json()["recorded_at"] == "2026-12-11T00:00"
    # weight_lbs wins when both are given
    r = _post(client, h, recorded_at="2026-12-12", weight_kg=84, weight_lbs=180)
    assert r.json()["weight_lbs"] == 180


def test_timezone_offset_keeps_wall_clock(client, auth_headers):
    h = auth_headers()
    r = _post(client, h, recorded_at="2026-12-12T06:45:10-05:00", weight_lbs=184)
    assert r.status_code == 201, r.text
    assert r.json()["recorded_at"] == "2026-12-12T06:45"
    r = _post(client, h, recorded_at="2026-12-12 20:05:00 +0000", weight_lbs=183, source="apple_health")
    assert r.json()["recorded_at"] == "2026-12-12T20:05"


def test_default_recorded_at_is_now(client, auth_headers):
    h = auth_headers()
    r = _post(client, h, weight_lbs=184)
    assert r.status_code == 201
    assert r.json()["recorded_at"].startswith(datetime.utcnow().strftime("%Y-%m"))


def test_validation(client, auth_headers):
    h = auth_headers()
    for bad in (
        {"recorded_at": "2026-12-10"},                       # no weight
        {"weight_lbs": 0},
        {"weight_lbs": -5},
        {"weight_lbs": 1500},
        {"weight_kg": 700},
        {"weight_lbs": 180, "body_fat_pct": 95},
        {"weight_lbs": 180, "recorded_at": "yesterday"},
        {"weight_lbs": 180, "recorded_at": "2026-13-40"},
        {"weight_lbs": 180, "recorded_at": "2026-12-10T25:00"},
    ):
        assert _post(client, h, **bad).status_code == 422, bad
    assert client.get("/weight?days=nope", headers=h).status_code == 422
    assert client.get("/weight?days=0", headers=h).status_code == 422


def test_upsert_dedupes_same_minute_and_source(client, auth_headers):
    h = auth_headers()
    first = _post(client, h, recorded_at="2026-12-10T07:15:05", weight_lbs=185, body_fat_pct=18).json()
    again = _post(client, h, recorded_at="2026-12-10T07:15:59", weight_lbs=186)
    assert again.status_code == 200
    body = again.json()
    assert body["created"] is False
    assert body["id"] == first["id"]
    assert body["weight_lbs"] == 186
    assert body["body_fat_pct"] == 18  # not sent -> kept
    # different source at the same minute is a separate entry
    other = _post(client, h, recorded_at="2026-12-10T07:15", weight_lbs=185.5, source="Apple_Health")
    assert other.status_code == 201
    assert other.json()["source"] == "apple_health"
    entries = client.get("/weight?days=all", headers=h).json()["entries"]
    assert len(entries) == 2


def test_bulk_upsert_and_counts(client, auth_headers):
    h = auth_headers()
    _post(client, h, recorded_at="2026-12-01T07:00", weight_lbs=188, source="apple_health")
    payload = {"entries": [
        {"recorded_at": "2026-12-01T07:00:20", "weight_lbs": 187.5, "source": "apple_health"},  # update
        {"recorded_at": "2026-12-02T07:00", "weight_kg": 84.5, "source": "apple_health", "body_fat_pct": 18.1},
        {"recorded_at": "2026-12-03T07:00", "weight_lbs": 186, "source": "apple_health"},
        {"recorded_at": "2026-12-03T07:00:40", "weight_lbs": 186.2, "source": "apple_health"},  # dup within batch
    ]}
    r = client.post("/weight/bulk", headers=h, json=payload)
    assert r.status_code == 200, r.text
    assert r.json() == {"inserted": 2, "updated": 2, "total": 4}
    entries = client.get("/weight?days=all", headers=h).json()["entries"]
    assert len(entries) == 3
    assert entries[0]["weight_lbs"] == 187.5
    assert entries[2]["weight_lbs"] == 186.2
    # re-import is idempotent
    r = client.post("/weight/bulk", headers=h, json=payload)
    assert r.json()["inserted"] == 0


def test_bulk_invalid_entry_rolls_back(client, auth_headers):
    h = auth_headers()
    r = client.post("/weight/bulk", headers=h, json={"entries": [
        {"recorded_at": "2026-12-02", "weight_lbs": 180},
        {"recorded_at": "2026-12-03", "weight_lbs": -1},
    ]})
    assert r.status_code == 422
    assert "entries[1]" in r.json()["detail"]
    assert client.get("/weight?days=all", headers=h).json()["entries"] == []


def test_range_filtering_and_summary_math(client, auth_headers):
    h = auth_headers()
    today = datetime.utcnow().date()
    rows = [
        (today - timedelta(days=120), 195.0),
        (today - timedelta(days=40), 190.0),
        (today - timedelta(days=20), 188.0),
        (today - timedelta(days=5), 186.0),
        (today - timedelta(days=1), 185.0),
        (today, 184.0),
    ]
    for d, w in rows:
        assert _post(client, h, recorded_at=f"{d.isoformat()}T07:00", weight_lbs=w).status_code == 201

    default = client.get("/weight", headers=h).json()  # 90 days
    assert [e["weight_lbs"] for e in default["entries"]] == [190.0, 188.0, 186.0, 185.0, 184.0]
    s = default["summary"]
    assert s["change_lbs"] == -6.0
    assert s["min_lbs"] == 184.0 and s["max_lbs"] == 190.0
    assert s["avg_7d_lbs"] == round((186.0 + 185.0 + 184.0) / 3, 2)
    assert s["latest_lbs"] == 184.0
    assert s["count"] == 5

    everything = client.get("/weight?days=all", headers=h).json()
    assert len(everything["entries"]) == 6
    assert everything["summary"]["change_lbs"] == -11.0

    two_weeks = client.get("/weight?days=14", headers=h).json()
    assert [e["weight_lbs"] for e in two_weeks["entries"]] == [186.0, 185.0, 184.0]

    ranged = client.get(
        f"/weight?from={(today - timedelta(days=40)).isoformat()}&to={(today - timedelta(days=20)).isoformat()}",
        headers=h,
    ).json()
    assert [e["weight_lbs"] for e in ranged["entries"]] == [190.0, 188.0]
    assert ranged["summary"]["change_lbs"] == -2.0

    limited = client.get("/weight?days=all&limit=2", headers=h).json()
    assert [e["weight_lbs"] for e in limited["entries"]] == [185.0, 184.0]
    assert limited["summary"]["count"] == 6  # summary covers the window, not the limit


def test_empty_summary(client, auth_headers):
    body = client.get("/weight", headers=auth_headers()).json()
    assert body["entries"] == []
    assert body["summary"]["count"] == 0
    assert body["summary"]["latest_lbs"] is None


def test_delete(client, auth_headers):
    h = auth_headers()
    eid = _post(client, h, recorded_at="2026-12-10", weight_lbs=185).json()["id"]
    assert client.delete(f"/weight/{eid}", headers=h).status_code == 204
    assert client.delete(f"/weight/{eid}", headers=h).status_code == 404
    assert client.delete("/weight/missing", headers=h).status_code == 404
    assert client.get("/weight?days=all", headers=h).json()["entries"] == []


def test_requires_auth_and_scopes_by_owner(client, auth_headers):
    a = auth_headers("weight-a@example.com")
    b = auth_headers("weight-b@example.com")
    assert client.get("/weight").status_code == 401
    assert client.post("/weight", json={"weight_lbs": 180}).status_code == 401
    assert client.post("/weight/bulk", json={"entries": []}).status_code == 401
    assert client.delete("/weight/x").status_code == 401

    eid = _post(client, a, recorded_at="2026-12-10T07:00", weight_lbs=185).json()["id"]
    assert client.get("/weight?days=all", headers=b).json()["entries"] == []
    assert client.delete(f"/weight/{eid}", headers=b).status_code == 404
    # same minute + source for another user is not an upsert of A's row
    rb = _post(client, b, recorded_at="2026-12-10T07:00", weight_lbs=150)
    assert rb.status_code == 201
    assert client.get("/weight?days=all", headers=a).json()["entries"][0]["weight_lbs"] == 185


def test_shared_api_key_does_not_block_weight_routes(client, auth_headers, monkeypatch):
    monkeypatch.setenv("BJJ_TRACKER_API_KEY", "shared-secret")
    h = auth_headers()
    assert client.get("/weight", headers=h).status_code == 200


def test_migration_creates_weight_table_idempotently(tmp_path):
    engine = create_engine(f"sqlite:///{tmp_path / 'legacy.db'}")
    migrations.ensure_weight_entries_table(engine)
    migrations.ensure_weight_entries_table(engine)
    with engine.connect() as connection:
        cols = {row[1] for row in connection.exec_driver_sql("PRAGMA table_info(weight_entries)")}
        assert cols == {
            "id", "owner_user_id", "recorded_at", "weight_lbs", "body_fat_pct", "bmi",
            "source", "note", "created_at", "updated_at",
        }
        idx = {row[1] for row in connection.exec_driver_sql("PRAGMA index_list(weight_entries)")}
        assert "ix_weight_entries_recorded_at" in idx
        connection.execute(text(
            "INSERT INTO weight_entries (id, recorded_at, weight_lbs, created_at, updated_at) "
            "VALUES ('w1', '2026-12-10T07:00', 185, '2026-12-10', '2026-12-10')"
        ))
        assert connection.execute(text("SELECT source FROM weight_entries")).scalar() == "manual"
    engine.dispose()

