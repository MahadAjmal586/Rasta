from sqlmodel import select

from app.models.incident import Incident


def test_health(client):
    r = client.get("/health")
    assert r.status_code == 200 and r.json()["status"] == "ok"


def test_transit_lines_and_geojson(client):
    lines = client.get("/transit/lines").json()
    assert {"red", "orange", "green", "blue"} <= {line["id"] for line in lines}
    metro = client.get("/transit/lines", params={"mode": "metro"}).json()
    assert all(line["mode"] == "metro" for line in metro)
    gj = client.get("/transit/geojson").json()
    assert gj["type"] == "FeatureCollection" and gj["features"]


def test_line_not_found_error_shape(client):
    r = client.get("/transit/lines/purple")
    assert r.status_code == 404 and r.json()["error"]["code"] == "not_found"


def test_transit_journey(client):
    r = client.post(
        "/routes/transit",
        json={"origin": {"lat": 33.5938, "lng": 73.0562}, "destination": {"lat": 33.7347, "lng": 73.0926}},
    )
    assert r.status_code == 200
    assert [leg["line_id"] for leg in r.json()["legs"] if leg["type"] == "ride"] == ["red"]


def test_route_outside_area_rejected(client):
    r = client.post(
        "/routes/transit",
        json={"origin": {"lat": 31.52, "lng": 74.35}, "destination": {"lat": 33.73, "lng": 73.09}},
    )
    assert r.status_code == 422 and r.json()["error"]["code"] == "out_of_area"


def test_drive_without_maps_is_503(client):
    r = client.post(
        "/routes/drive",
        json={"origin": {"lat": 33.59, "lng": 73.05}, "destination": {"lat": 33.73, "lng": 73.09}},
    )
    assert r.status_code == 503 and r.json()["error"]["code"] == "not_configured"


def test_crowd_report_needs_votes_to_confirm(client):
    r = client.post(
        "/alerts/report", json={"lat": 33.6613, "lng": 73.0833, "kind": "closure", "note": "containers"}
    )
    assert r.status_code == 201
    inc = r.json()
    assert not inc["confirmed"] and "Faizabad" in inc["title"]
    assert client.get("/alerts").json() == []
    assert len(client.get("/alerts", params={"include_unconfirmed": True}).json()) == 1
    for _ in range(2):
        client.post(f"/alerts/{inc['id']}/vote", json={"up": True})
    assert [a["id"] for a in client.get("/alerts").json()] == [inc["id"]]


def test_crowd_report_outside_area(client):
    r = client.post("/alerts/report", json={"lat": 24.86, "lng": 67.0, "kind": "accident"})
    assert r.status_code == 422


def test_vote_missing_incident(client):
    assert client.post("/alerts/999/vote", json={"up": True}).status_code == 404


def test_trip_plan_endpoint(client):
    r = client.post(
        "/trips/plan",
        json={
            "start_date": "2026-12-12",
            "end_date": "2026-12-13",
            "interests": ["history", "nature"],
            "pace": "relaxed",
        },
    )
    assert r.status_code == 200
    body = r.json()
    assert len(body["days"]) == 2 and body["generated_by"] == "rules"


def test_trip_plan_bad_dates(client):
    r = client.post("/trips/plan", json={"start_date": "2026-12-13", "end_date": "2026-12-12"})
    assert r.status_code == 422


def test_offline_layers(client):
    body = client.get("/offline/layers", params={"types": "transit,attractions"}).json()
    assert "transit" in body and "attractions" in body and "incidents" not in body


def test_agent_without_key_is_503(client):
    r = client.post("/agent/chat", json={"messages": [{"role": "user", "text": "hi"}]})
    assert r.status_code == 503


def test_whatsapp_verify_rejects_without_token(client):
    r = client.get(
        "/webhooks/whatsapp", params={"hub.mode": "subscribe", "hub.verify_token": "x", "hub.challenge": "c"}
    )
    assert r.status_code == 403


def test_whatsapp_forward_ingested_without_sender(client, session_factory):
    payload = {
        "entry": [
            {
                "changes": [
                    {
                        "value": {
                            "contacts": [{"wa_id": "923001234567"}],
                            "messages": [
                                {
                                    "from": "923001234567",
                                    "type": "text",
                                    "text": {"body": "Zero Point pe accident, traffic jam Islamabad"},
                                }
                            ],
                        }
                    }
                ]
            }
        ]
    }
    r = client.post("/webhooks/whatsapp", json=payload)
    assert r.json() == {"received": 1}
    with session_factory() as s:
        rows = s.exec(select(Incident)).all()
    assert len(rows) == 1 and rows[0].source == "whatsapp"
    dumped = rows[0].model_dump_json()
    assert "923001234567" not in dumped


def test_device_token_validation(client):
    assert client.post("/devices", json={"token": "not-a-token"}).status_code == 422
    assert client.post("/devices", json={"token": "ExponentPushToken[abc123]"}).status_code == 201


def test_hosted_postgres_urls_use_psycopg_driver():
    from app.core.db import normalize_db_url

    assert (
        normalize_db_url("postgres://u:p@h/db?sslmode=require")
        == "postgresql+psycopg://u:p@h/db?sslmode=require"
    )
    assert normalize_db_url("postgresql://u:p@h/db") == "postgresql+psycopg://u:p@h/db"
    assert normalize_db_url("sqlite:///x.db") == "sqlite:///x.db"


def _report(client, reporter="dev-a", kind="closure", lat=33.6938, lng=73.0652):
    r = client.post("/alerts/report", json={"lat": lat, "lng": lng, "kind": kind, "reporter": reporter})
    assert r.status_code == 201
    return r.json()


def test_one_person_cannot_confirm_their_own_report(client):
    inc = _report(client)
    again = _report(client)  # same device reporting the same thing again
    assert again["id"] == inc["id"] and again["reports"] == 1 and again["confidence"] == inc["confidence"]
    client.post(f"/alerts/{inc['id']}/vote", json={"up": True, "voter": "dev-a"})
    assert client.get("/alerts").json() == []


def test_each_voter_counts_once_and_can_change_their_vote(client):
    inc = _report(client)
    for _ in range(3):
        out = client.post(f"/alerts/{inc['id']}/vote", json={"up": True, "voter": "dev-b"}).json()
    assert out["upvotes"] == 1
    out = client.post(f"/alerts/{inc['id']}/vote", json={"up": False, "voter": "dev-b"}).json()
    assert (out["upvotes"], out["downvotes"]) == (0, 1)


def test_enough_cleared_votes_take_an_alert_down(client):
    inc = _report(client)
    for voter in ("x", "y", "z"):
        client.post(f"/alerts/{inc['id']}/vote", json={"up": False, "voter": voter})
    assert client.get("/alerts", params={"include_unconfirmed": True}).json() == []
