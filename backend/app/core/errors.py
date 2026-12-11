import logging

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse

log = logging.getLogger(__name__)


class AppError(Exception):
    def __init__(self, code: str, message: str, status: int = 400):
        super().__init__(message)
        self.code, self.message, self.status = code, message, status


class NotFoundError(AppError):
    def __init__(self, message: str, code: str = "not_found"):
        super().__init__(code, message, 404)


class UpstreamError(AppError):
    """OpenStreetMap / Gemini / Instagram failures."""

    def __init__(self, service: str, detail: str):
        super().__init__("upstream_error", f"{service}: {detail}", 502)


class NotConfiguredError(AppError):
    def __init__(self, what: str):
        super().__init__("not_configured", f"{what} is not configured on the server", 503)


def install_error_handlers(app: FastAPI) -> None:
    @app.exception_handler(AppError)
    async def _app_error(_: Request, exc: AppError) -> JSONResponse:
        if exc.status >= 500:
            log.warning("request.error code=%s message=%s", exc.code, exc.message)
        return JSONResponse(
            status_code=exc.status, content={"error": {"code": exc.code, "message": exc.message}}
        )
