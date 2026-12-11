import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.core.config import get_settings
from app.core.db import init_db
from app.core.errors import install_error_handlers
from app.routers import agent, alerts, misc, routes, transit, trips

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
log = logging.getLogger(__name__)


@asynccontextmanager
async def lifespan(_: FastAPI):
    settings = get_settings()
    init_db()
    scheduler = None
    if settings.enable_scheduler:
        from apscheduler.schedulers.asyncio import AsyncIOScheduler

        from app.ingest.pipeline import get_pipeline

        scheduler = AsyncIOScheduler()
        scheduler.add_job(
            get_pipeline().run_once,
            "interval",
            minutes=settings.ingest_interval_min,
            id="ingest",
            max_instances=1,
            coalesce=True,
        )
        scheduler.start()
        log.info("scheduler.started interval_min=%d", settings.ingest_interval_min)
    yield
    if scheduler:
        scheduler.shutdown(wait=False)


def create_app() -> FastAPI:
    app = FastAPI(title="Raasta - Twin Cities Transit API", version="0.1.0", lifespan=lifespan)
    app.add_middleware(
        CORSMiddleware, allow_origins=get_settings().cors_origins, allow_methods=["*"], allow_headers=["*"]
    )
    install_error_handlers(app)
    for r in (misc.router, transit.router, alerts.router, routes.router, trips.router, agent.router):
        app.include_router(r)
    return app


app = create_app()
