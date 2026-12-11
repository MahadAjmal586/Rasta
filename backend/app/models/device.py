from datetime import datetime

from pydantic import BaseModel
from pydantic import Field as PField
from sqlmodel import Field, SQLModel

from app.core.db import utcnow


class Device(SQLModel, table=True):
    id: int | None = Field(default=None, primary_key=True)
    token: str = Field(index=True, unique=True)
    created_at: datetime = Field(default_factory=utcnow)


class DeviceIn(BaseModel):
    token: str = PField(pattern=r"^Expo(nent)?PushToken\[[^\]]+\]$", max_length=200)
