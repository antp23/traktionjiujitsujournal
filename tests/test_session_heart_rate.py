"""Session heart-rate summary: BLE (Whoop 4.0) recordings saved onto sessions."""
from datetime import date

from sqlalchemy import create_engine, text

from app import migrations

HR = {
    "hr_avg": 142.5,
    "hr_max": 178,
    "hr_min": 96,
    "hr_duration_seconds": 3600,
    "hr_zones_json": {"zone1": 300, "zone2": 900, "zone3": 1200, "zone4": 900, "zone5": 300},
    "hrv_rmssd_ms": 38.2,
    "hr_source": "whoop_ble",
    "hr_device_name": "WHOOP 4.0",
    "hr_max_hr": 185,
}


def _make(client, headers, **overrides):
    payload = {"date": str(date.today()), "session_type": "gi", "duration_minutes": 60}
    payload.update(overrides)
    response = client.post("/sessions", headers=headers, json=payload)
    assert response.status_code == 201, response.text
    return response.json()


def test_new_session_has_empty_hr_fields(client, auth_headers):
    created = _make(client, auth_headers())
    for key in ("hr_avg", "hr_max", "hr_min", "hr_zones_json", "hrv_rmssd_ms", "hr_source"):
        assert created[key] is None


def test_save_and_read_heart_rate(client, auth_headers):
    headers = auth_headers()
    sid = _make(client, headers, notes="keep me")["session_id"]

    saved = client.put(f"/sessions/{sid}/heart-rate", headers=headers, json=HR)
    assert saved.status_code == 200, saved.text
    body = saved.json()
    assert body["hr_avg"] == 142.5
    assert body["hr_max"] == 178
    assert body["hr_zones_json"]["zone3"] == 1200
    assert body["hr_source"] == "whoop_ble"
    assert body["hr_recorded_at"]
    assert body["notes"] == "keep me"

    got = client.get(f"/sessions/{sid}", headers=headers).json()
    assert got["hr_min"] == 96
    assert got["hrv_rmssd_ms"] == 38.2
    assert got["hr_device_name"] == "WHOOP 4.0"

    only_hr = client.get(f"/sessions/{sid}/heart-rate", headers=headers).json()
    assert only_hr["hr_duration_seconds"] == 3600
    assert only_hr["hr_max_hr"] == 185

    listed = client.get("/sessions", headers=headers).json()
    assert listed[0]["hr_avg"] == 142.5


def test_replace_and_clear_heart_rate(client, auth_headers):
    headers = auth_headers()
    sid = _make(client, headers)["session_id"]
    client.put(f"/sessions/{sid}/heart-rate", headers=headers, json=HR)
    replaced = client.put(
        f"/sessions/{sid}/heart-rate", headers=headers,
        json={**HR, "hr_avg": 130, "hrv_rmssd_ms": None},
    ).json()
    assert replaced["hr_avg"] == 130
    assert replaced["hrv_rmssd_ms"] is None

    cleared = client.delete(f"/sessions/{sid}/heart-rate", headers=headers)
    assert cleared.status_code == 200
    assert cleared.json()["hr_avg"] is None
    assert cleared.json()["hr_source"] is None


def test_session_edit_keeps_heart_rate(client, auth_headers):
    headers = auth_headers()
    sid = _make(client, headers)["session_id"]
    client.put(f"/sessions/{sid}/heart-rate", headers=headers, json=HR)
    edited = client.put(f"/sessions/{sid}", headers=headers, json={"notes": "edited"}).json()
    assert edited["notes"] == "edited"
    assert edited["hr_max"] == 178


def test_heart_rate_validation(client, auth_headers):
    headers = auth_headers()
    sid = _make(client, headers)["session_id"]
    url = f"/sessions/{sid}/heart-rate"
    for bad in (
        {**HR, "hr_max": 400},
        {**HR, "hr_min": 5},
        {**HR, "hr_avg": 190},  # avg above max
        {**HR, "hr_duration_seconds": -1},
        {**HR, "hr_zones_json": {"zone9": 10}},
        {**HR, "hr_zones_json": {"zone1": -5}},
    ):
        assert client.put(url, headers=headers, json=bad).status_code == 422, bad


def test_heart_rate_requires_auth_and_ownership(client, auth_headers):
    owner = auth_headers("owner-hr@example.com")
    other = auth_headers("other-hr@example.com")
    sid = _make(client, owner)["session_id"]
    url = f"/sessions/{sid}/heart-rate"
    assert client.put(url, json=HR).status_code == 401
    assert client.get(url).status_code == 401
    assert client.put(url, headers=other, json=HR).status_code == 404
    assert client.get(url, headers=other).status_code == 404
    assert client.delete(url, headers=other).status_code == 404
    assert client.get("/sessions/missing/heart-rate", headers=owner).status_code == 404


def test_migration_adds_hr_columns_to_existing_sessions_table(tmp_path):
    engine = create_engine(f"sqlite:///{tmp_path / 'legacy.db'}")
    with engine.connect() as connection:
        connection.exec_driver_sql(
            "CREATE TABLE sessions (session_id VARCHAR PRIMARY KEY, date DATE, "
            "session_type VARCHAR, duration_minutes INTEGER, notes TEXT)"
        )
        connection.exec_driver_sql(
            "INSERT INTO sessions VALUES ('s1', '2026-12-01', 'gi', 60, 'old row')"
        )
        connection.commit()

    migrations.ensure_session_hr_columns(engine)
    migrations.ensure_session_hr_columns(engine)  # idempotent

    with engine.connect() as connection:
        columns = {row[1] for row in connection.exec_driver_sql("PRAGMA table_info(sessions)")}
        for name, _ in migrations.SESSION_HR_COLUMNS:
            assert name in columns
        row = connection.execute(text("SELECT notes, hr_avg FROM sessions WHERE session_id='s1'")).one()
        assert row == ("old row", None)
    engine.dispose()
