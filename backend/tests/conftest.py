import os

os.environ["ENABLE_SCHEDULER"] = "false"
os.environ["GEMINI_API_KEY"] = ""
os.environ["DATABASE_URL"] = "sqlite://"

from datetime import timedelta  # noqa: E402

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402
from sqlmodel import Session  # noqa: E402

from app.core import db  # noqa: E402
from app.core.db import utcnow  # noqa: E402
from app.ingest.extractor import Extractor  # noqa: E402
from app.ingest.notifier import Notifier  # noqa: E402
from app.ingest.pipeline import IngestPipeline, get_notifier, get_pipeline  # noqa: E402
from app.models.incident import Incident  # noqa: E402
from app.services.geocode import Geocoder, get_geocoder  # noqa: E402
from app.services.llm import get_llm  # noqa: E402
from app.services.osm_maps import get_maps  # noqa: E402
from app.services.trip_planner import TripPlanner, get_trip_planner  # noqa: E402


@pytest.fixture
def engine():
    eng = db.make_engine("sqlite://")
    db.set_engine(eng)
    db.init_db()
    yield eng
    eng.dispose()


@pytest.fixture
def session_factory(engine):
    return lambda: Session(engine)


@pytest.fixture
def geocoder():
    return Geocoder.load(maps=None)


class NullNotifier(Notifier):
    def __init__(self, session_factory):
        super().__init__(session_factory)
        self.published = []

    async def push(self, incident):  # never hit the network in tests
        return 0

    async def publish(self, incident):
        self.published.append(incident)
        await super().publish(incident)


@pytest.fixture
def notifier(session_factory):
    return NullNotifier(session_factory)


@pytest.fixture
def pipeline(geocoder, notifier, session_factory):
    return IngestPipeline(
        sources=[],
        extractor=Extractor(geocoder, None),
        geocoder=geocoder,
        notifier=notifier,
        session_factory=session_factory,
    )


@pytest.fixture
def client(engine, geocoder, notifier, pipeline):
    from app.main import create_app

    app = create_app()
    app.dependency_overrides[get_maps] = lambda: None
    app.dependency_overrides[get_llm] = lambda: None
    app.dependency_overrides[get_geocoder] = lambda: geocoder
    app.dependency_overrides[get_notifier] = lambda: notifier
    app.dependency_overrides[get_pipeline] = lambda: pipeline
    planner = TripPlanner.load()
    planner.maps, planner.llm = None, None
    app.dependency_overrides[get_trip_planner] = lambda: planner
    with TestClient(app) as c:
        yield c


def make_incident(**kw) -> Incident:
    base = dict(
        kind="closure",
        severity="high",
        title="Faizabad closed",
        summary="",
        area_name="Faizabad",
        lat=33.6613,
        lng=73.0833,
        radius_m=300,
        source="rss",
        confidence=0.7,
        expires_at=utcnow() + timedelta(hours=2),
    )
    base.update(kw)
    return Incident(**base)
