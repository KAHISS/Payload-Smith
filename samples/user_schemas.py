
from datetime import date, datetime
from decimal import Decimal
from enum import Enum
from typing import Annotated, Literal, Optional
from uuid import UUID

from pydantic import BaseModel, ConfigDict, EmailStr, Field, HttpUrl
from pydantic.alias_generators import to_camel


class Role(str, Enum):
    ADMIN = "admin"
    USER = "user"


class CamelModel(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True)


class Address(BaseModel):
    street: str
    zip_code: str = Field(..., pattern=r"^\d{5}-\d{3}$")
    city: str | None = None


class UserCreate(CamelModel):
    """Payload to create a user."""

    full_name: str = Field(..., min_length=3, max_length=50)
    email: EmailStr
    age: Annotated[int, Field(ge=18, le=65)]
    salary: Decimal = Field(gt=0, decimal_places=2)
    role: Role = Role.USER
    plan: Literal["free", "pro"]
    website: Optional[HttpUrl] = None
    birth_date: date
    tags: list[str] = Field(default_factory=list, max_length=2)
    addresses: list[Address]
    external_id: UUID
    nickname: str = Field(alias="nick")
    created_at: datetime

    def greet(self) -> str:
        return self.full_name
