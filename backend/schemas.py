from datetime import date, datetime
from typing import Optional

from pydantic import BaseModel, Field, field_validator, model_validator


MAX_SEATS = 300


class FlightCreate(BaseModel):
    flightnumber: str = Field(min_length=1, max_length=10)
    departureairportid: int
    arrivalairportid: int
    departuredatetime: datetime
    arrivaldatetime: datetime
    flightstatus: str = Field(min_length=1, max_length=20)
    # Number of seats created for the flight (6 per row: 1A..1F, 2A..2F, ...)
    seatcount: int = Field(default=30, ge=1, le=MAX_SEATS)

    @field_validator("flightnumber")
    @classmethod
    def clean_flight_number(cls, value: str) -> str:
        value = value.strip().upper()
        if not value:
            raise ValueError("Flight number is required")
        return value

    # Same rules as the CHECK constraint in db/init.sql, checked before the
    # database so the user gets a clear 422 message instead of a 500 error.
    @model_validator(mode="after")
    def check_route_and_times(self):
        if self.departureairportid == self.arrivalairportid:
            raise ValueError("Departure and arrival airports must be different")
        if self.arrivaldatetime <= self.departuredatetime:
            raise ValueError("Arrival time must be after departure time")
        return self


class FlightUpdate(FlightCreate):
    # None = leave the seats as they are
    seatcount: Optional[int] = Field(default=None, ge=1, le=MAX_SEATS)


class AirportCreate(BaseModel):
    airportname: str = Field(min_length=1, max_length=100)
    airportcode: str = Field(min_length=3, max_length=3)
    city: str = Field(min_length=1, max_length=50)
    country: str = Field(min_length=1, max_length=50)

    @field_validator("airportcode")
    @classmethod
    def clean_airport_code(cls, value: str) -> str:
        value = value.strip().upper()
        if len(value) != 3 or not value.isalpha():
            raise ValueError("Airport code must be 3 letters (e.g. ESB)")
        return value

    @field_validator("airportname", "city", "country")
    @classmethod
    def not_blank(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("This field is required")
        return value


# ---------------------------------------------------------------------
# Registration
# ---------------------------------------------------------------------

class RegisterRequest(BaseModel):
    firstname: str = Field(min_length=1, max_length=50)
    lastname: str = Field(min_length=1, max_length=50)
    email: str = Field(min_length=3, max_length=100)
    password: str = Field(min_length=6, max_length=72)

    @field_validator("firstname", "lastname")
    @classmethod
    def clean_name(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("This field is required")
        return value

    @field_validator("email")
    @classmethod
    def clean_email(cls, value: str) -> str:
        value = value.strip().lower()
        local, _, domain = value.partition("@")
        if not local or "." not in domain or " " in value:
            raise ValueError("Please enter a valid email address")
        return value

    @field_validator("password")
    @classmethod
    def password_bytes(cls, value: str) -> str:
        # bcrypt only uses the first 72 bytes of a password.
        if len(value.encode("utf-8")) > 72:
            raise ValueError("Password is too long")
        return value


# ---------------------------------------------------------------------
# Reservations
# ---------------------------------------------------------------------

PAYMENT_METHODS = ("Credit Card", "Debit Card")


class PassengerIn(BaseModel):
    firstname: str = Field(min_length=1, max_length=50)
    lastname: str = Field(min_length=1, max_length=50)
    dateofbirth: date

    @field_validator("firstname", "lastname")
    @classmethod
    def clean_name(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("This field is required")
        return value

    # Same rule as CHECK (DateOfBirth < CURRENT_DATE) in db/init.sql
    @field_validator("dateofbirth")
    @classmethod
    def born_before_today(cls, value: date) -> date:
        if value >= date.today():
            raise ValueError("Date of birth must be before today")
        return value


class ReservationCreate(BaseModel):
    flightid: int
    seatid: int
    passenger: PassengerIn
    paymentmethod: str = "Credit Card"

    @field_validator("paymentmethod")
    @classmethod
    def known_method(cls, value: str) -> str:
        if value not in PAYMENT_METHODS:
            raise ValueError(f"Payment method must be one of: {', '.join(PAYMENT_METHODS)}")
        return value
