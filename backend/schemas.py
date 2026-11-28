from datetime import datetime
from pydantic import BaseModel, Field, field_validator, model_validator


class FlightCreate(BaseModel):
    flightnumber: str = Field(min_length=1, max_length=10)
    departureairportid: int
    arrivalairportid: int
    departuredatetime: datetime
    arrivaldatetime: datetime
    flightstatus: str = Field(min_length=1, max_length=20)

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
    pass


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
