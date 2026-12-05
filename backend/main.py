
from datetime import date, datetime, time, timedelta
from typing import Optional

import bcrypt
from fastapi import FastAPI, Depends, HTTPException, Query, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError, DataError
from sqlalchemy.orm import Session

from auth import login_user
from jwt_handler import create_access_token
from dependencies import get_current_user, require_admin
from database import get_db
from models import Flight, Airport
from schemas import FlightCreate, FlightUpdate, AirportCreate, RegisterRequest
from reservations import router as reservations_router


app = FastAPI(title="Flight Reservation System API")
app.include_router(reservations_router)


# ---------------------------------------------------------------------
# Database errors -> clear HTTP errors instead of "500 Internal Server Error"
# ---------------------------------------------------------------------

@app.exception_handler(IntegrityError)
def integrity_error_handler(request: Request, exc: IntegrityError):
    # Foreign key, UNIQUE, NOT NULL or CHECK constraint was violated.
    message = str(exc.orig).splitlines()[0] if exc.orig else "Constraint violation"
    return JSONResponse(
        status_code=409,
        content={"detail": f"The database rejected this change: {message}"}
    )


@app.exception_handler(DataError)
def data_error_handler(request: Request, exc: DataError):
    # e.g. a value that is too long for its column
    message = str(exc.orig).splitlines()[0] if exc.orig else "Invalid data"
    return JSONResponse(
        status_code=422,
        content={"detail": f"Invalid data: {message}"}
    )


class LoginRequest(BaseModel):
    email: str
    password: str


@app.get("/")
def home():
    return {"message": "Flight Reservation API is running!"}


# ---------------------------------------------------------------------
# Authentication
# ---------------------------------------------------------------------

@app.post("/auth/login")
def login(request: LoginRequest):
    user = login_user(request.email, request.password)

    if user is None:
        raise HTTPException(
            status_code=401,
            detail="Invalid email or password"
        )

    token = create_access_token(user)

    return {
        "access_token": token,
        "token_type": "bearer"
    }


# POST - Create a customer account and sign in
@app.post("/auth/register", status_code=201)
def register(request: RegisterRequest, db: Session = Depends(get_db)):
    exists = db.execute(
        text('SELECT 1 FROM "User" WHERE LOWER(Email) = :email'),
        {"email": request.email}
    ).first()

    if exists is not None:
        raise HTTPException(
            status_code=409,
            detail="An account with this email already exists"
        )

    # Passwords are stored as bcrypt hashes, like the sample users.
    password_hash = bcrypt.hashpw(
        request.password.encode("utf-8"),
        bcrypt.gensalt()
    ).decode("utf-8")

    # New accounts are always customers; only the database can create admins.
    user_id = db.execute(text('''
        INSERT INTO "User" (FirstName, LastName, Email, Password, UserRole)
        VALUES (:first, :last, :email, :password, 'Customer')
        RETURNING UserID
    '''), {
        "first": request.firstname,
        "last": request.lastname,
        "email": request.email,
        "password": password_hash
    }).scalar_one()
    db.commit()

    user = {"userid": user_id, "email": request.email, "role": "Customer"}
    return {
        "access_token": create_access_token(user),
        "token_type": "bearer"
    }


@app.get("/users/me")
def get_my_profile(
    current_user: dict = Depends(get_current_user)
):
    return current_user


# ---------------------------------------------------------------------
# Airports
# ---------------------------------------------------------------------

def check_airports_exist(db: Session, *airport_ids: int):
    for airport_id in airport_ids:
        if db.get(Airport, airport_id) is None:
            raise HTTPException(
                status_code=422,
                detail=f"Airport with ID {airport_id} does not exist"
            )


# GET - List all airports
@app.get("/airports")
def get_airports(db: Session = Depends(get_db)):
    return db.query(Airport).order_by(Airport.airportcode).all()


# POST - Create a new airport (Admin only)
@app.post("/airports", status_code=201)
def create_airport(
    airport: AirportCreate,
    db: Session = Depends(get_db),
    current_user: dict = Depends(require_admin)
):
    existing = db.query(Airport).filter(
        Airport.airportcode == airport.airportcode
    ).first()

    if existing is not None:
        raise HTTPException(
            status_code=409,
            detail=f"Airport code {airport.airportcode} is already used"
        )

    new_airport = Airport(
        airportname=airport.airportname,
        airportcode=airport.airportcode,
        city=airport.city,
        country=airport.country
    )

    db.add(new_airport)
    db.commit()
    db.refresh(new_airport)

    return new_airport


# DELETE - Delete an airport (Admin only)
@app.delete("/airports/{airport_id}")
def delete_airport(
    airport_id: int,
    db: Session = Depends(get_db),
    current_user: dict = Depends(require_admin)
):
    airport = db.get(Airport, airport_id)

    if airport is None:
        raise HTTPException(
            status_code=404,
            detail="Airport not found"
        )

    used_by = db.query(Flight).filter(
        (Flight.departureairportid == airport_id)
        | (Flight.arrivalairportid == airport_id)
    ).count()

    if used_by > 0:
        raise HTTPException(
            status_code=409,
            detail=(
                f"Airport {airport.airportcode} is used by {used_by} flight(s). "
                "Delete or change those flights first."
            )
        )

    db.delete(airport)
    db.commit()

    return {"message": "Airport deleted successfully"}


# ---------------------------------------------------------------------
# Flights
# ---------------------------------------------------------------------

# ---------------------------------------------------------------------
# Seats of a flight
# Seat numbers follow a 6-per-row layout: 1A..1F, 2A..2F, ...
# ---------------------------------------------------------------------

SEAT_LETTERS = "ABCDEF"

# Sort seats by row number, then letter ("2A" before "10A").
SEAT_ORDER = """
    COALESCE(NULLIF(substring(SeatNumber FROM '^[0-9]+'), ''), '0')::int,
    SeatNumber
"""


def seat_layout():
    row = 1
    while True:
        for letter in SEAT_LETTERS:
            yield f"{row}{letter}"
        row += 1


def seat_counts(db: Session, flight_ids: list[int]) -> dict:
    """{flight_id: (total seats, available seats)}"""
    if not flight_ids:
        return {}
    rows = db.execute(text("""
        SELECT FlightID,
               COUNT(*) AS total,
               COUNT(*) FILTER (WHERE SeatAvailabilityStatus = 'Available') AS available
        FROM Seat
        WHERE FlightID = ANY(:ids)
        GROUP BY FlightID
    """), {"ids": flight_ids}).mappings().all()
    return {r["flightid"]: (r["total"], r["available"]) for r in rows}


def flight_out(flight: Flight, counts: dict) -> dict:
    total, available = counts.get(flight.flightid, (0, 0))
    return {
        "flightid": flight.flightid,
        "flightnumber": flight.flightnumber,
        "departureairportid": flight.departureairportid,
        "arrivalairportid": flight.arrivalairportid,
        "departuredatetime": flight.departuredatetime,
        "arrivaldatetime": flight.arrivaldatetime,
        "flightstatus": flight.flightstatus,
        "seatcount": total,
        "availableseats": available,
    }


def set_seat_count(db: Session, flight_id: int, target: int):
    """Adds or removes seats so the flight has `target` seats.
    Only free seats that no reservation (even a cancelled one) points to
    can be removed. Does not commit."""
    existing = db.execute(text("""
        SELECT s.SeatID, s.SeatNumber, s.SeatAvailabilityStatus,
               EXISTS (SELECT 1 FROM Reservation r WHERE r.SeatID = s.SeatID) AS used
        FROM Seat s
        WHERE s.FlightID = :fid
        ORDER BY """ + SEAT_ORDER.replace("SeatNumber", "s.SeatNumber") + """
        FOR UPDATE OF s
    """), {"fid": flight_id}).mappings().all()

    current = len(existing)

    if target > current:
        taken = {row["seatnumber"] for row in existing}
        new_numbers = []
        for number in seat_layout():
            if number not in taken:
                new_numbers.append(number)
                if len(new_numbers) == target - current:
                    break
        db.execute(
            text("""
                INSERT INTO Seat (FlightID, SeatNumber, SeatAvailabilityStatus)
                VALUES (:fid, :number, 'Available')
            """),
            [{"fid": flight_id, "number": n} for n in new_numbers]
        )

    elif target < current:
        # Remove free seats from the back of the plane first.
        removable = [
            row["seatid"] for row in reversed(existing)
            if row["seatavailabilitystatus"] == "Available" and not row["used"]
        ]
        to_remove = current - target
        if len(removable) < to_remove:
            minimum = current - len(removable)
            raise HTTPException(
                status_code=409,
                detail=(
                    f"This flight needs at least {minimum} seats: "
                    "reserved seats (or seats with reservation history) cannot be removed."
                )
            )
        db.execute(
            text("DELETE FROM Seat WHERE SeatID = ANY(:ids)"),
            {"ids": removable[:to_remove]}
        )


# GET - List flights (earliest departure first)
# Optional filters: ?from=<airport id>&to=<airport id>&date=YYYY-MM-DD
@app.get("/flights")
def get_flights(
    from_airport: Optional[int] = Query(None, alias="from"),
    to_airport: Optional[int] = Query(None, alias="to"),
    departure_date: Optional[date] = Query(None, alias="date"),
    db: Session = Depends(get_db)
):
    query = db.query(Flight)

    if from_airport is not None:
        query = query.filter(Flight.departureairportid == from_airport)
    if to_airport is not None:
        query = query.filter(Flight.arrivalairportid == to_airport)
    if departure_date is not None:
        day_start = datetime.combine(departure_date, time.min)
        query = query.filter(
            Flight.departuredatetime >= day_start,
            Flight.departuredatetime < day_start + timedelta(days=1)
        )

    flights = query.order_by(
        Flight.departuredatetime,
        Flight.flightid
    ).all()
    counts = seat_counts(db, [f.flightid for f in flights])
    return [flight_out(f, counts) for f in flights]


# GET - Seats of one flight
@app.get("/flights/{flight_id}/seats")
def get_flight_seats(flight_id: int, db: Session = Depends(get_db)):
    if db.get(Flight, flight_id) is None:
        raise HTTPException(
            status_code=404,
            detail="Flight not found"
        )

    rows = db.execute(text("""
        SELECT SeatID, SeatNumber, SeatAvailabilityStatus
        FROM Seat
        WHERE FlightID = :flight_id
        ORDER BY """ + SEAT_ORDER + """
    """), {"flight_id": flight_id}).mappings().all()

    return [dict(row) for row in rows]


# POST - Create a new flight (Admin only)
@app.post("/flights", status_code=201)
def create_flight(
    flight: FlightCreate,
    db: Session = Depends(get_db),
    current_user: dict = Depends(require_admin)
):
    check_airports_exist(db, flight.departureairportid, flight.arrivalairportid)

    new_flight = Flight(
        flightnumber=flight.flightnumber,
        departureairportid=flight.departureairportid,
        arrivalairportid=flight.arrivalairportid,
        departuredatetime=flight.departuredatetime,
        arrivaldatetime=flight.arrivaldatetime,
        flightstatus=flight.flightstatus
    )

    try:
        db.add(new_flight)
        db.flush()  # gives new_flight its FlightID
        set_seat_count(db, new_flight.flightid, flight.seatcount)
        db.commit()
    except Exception:
        db.rollback()
        raise

    db.refresh(new_flight)
    return flight_out(new_flight, seat_counts(db, [new_flight.flightid]))


# PUT - Update an existing flight (Admin only)
@app.put("/flights/{flight_id}")
def update_flight(
    flight_id: int,
    flight: FlightUpdate,
    db: Session = Depends(get_db),
    current_user: dict = Depends(require_admin)
):
    existing_flight = db.query(Flight).filter(
        Flight.flightid == flight_id
    ).first()

    if existing_flight is None:
        raise HTTPException(
            status_code=404,
            detail="Flight not found"
        )

    check_airports_exist(db, flight.departureairportid, flight.arrivalairportid)

    existing_flight.flightnumber = flight.flightnumber
    existing_flight.departureairportid = flight.departureairportid
    existing_flight.arrivalairportid = flight.arrivalairportid
    existing_flight.departuredatetime = flight.departuredatetime
    existing_flight.arrivaldatetime = flight.arrivaldatetime
    existing_flight.flightstatus = flight.flightstatus

    try:
        if flight.seatcount is not None:
            set_seat_count(db, flight_id, flight.seatcount)
        db.commit()
    except Exception:
        db.rollback()
        raise

    db.refresh(existing_flight)
    return flight_out(existing_flight, seat_counts(db, [flight_id]))


# DELETE - Delete a flight (Admin only)
# The foreign keys in db/init.sql have no ON DELETE CASCADE, so the rows
# that point to this flight are deleted first, child tables before parents:
# Payment -> Reservation -> Seat -> Flight. All in one transaction.
@app.delete("/flights/{flight_id}")
def delete_flight(
    flight_id: int,
    db: Session = Depends(get_db),
    current_user: dict = Depends(require_admin)
):
    flight = db.query(Flight).filter(
        Flight.flightid == flight_id
    ).first()

    if flight is None:
        raise HTTPException(
            status_code=404,
            detail="Flight not found"
        )

    params = {"flight_id": flight_id}
    try:
        payments = db.execute(text("""
            DELETE FROM Payment
            WHERE ReservationID IN (
                SELECT ReservationID FROM Reservation WHERE FlightID = :flight_id
            )
        """), params).rowcount

        # A reservation may point to a seat of this flight even if its own
        # FlightID is different, so both are covered.
        reservations = db.execute(text("""
            DELETE FROM Reservation
            WHERE FlightID = :flight_id
               OR SeatID IN (SELECT SeatID FROM Seat WHERE FlightID = :flight_id)
        """), params).rowcount

        seats = db.execute(text(
            "DELETE FROM Seat WHERE FlightID = :flight_id"
        ), params).rowcount

        db.delete(flight)
        db.commit()
    except Exception:
        db.rollback()
        raise

    return {
        "message": "Flight deleted successfully",
        "deleted": {
            "seats": seats,
            "reservations": reservations,
            "payments": payments
        }
    }


# ---------------------------------------------------------------------
# Reports (Administrator only) - the three queries from Report Section 5.3
# ---------------------------------------------------------------------

def run_query(db: Session, sql: str, params: dict | None = None):
    rows = db.execute(text(sql), params or {}).mappings().all()
    return [dict(row) for row in rows]


# Query 1 (JOIN): reservation details
@app.get("/reports/reservations")
def report_reservations(
    db: Session = Depends(get_db),
    current_user: dict = Depends(require_admin)
):
    return run_query(db, """
        SELECT r.ReservationID, p.FirstName, p.LastName, f.FlightNumber,
               s.SeatNumber, pay.PaymentAmount, pay.PaymentStatus
        FROM Reservation r
        JOIN Passenger p ON r.PassengerID = p.PassengerID
        JOIN Flight f ON r.FlightID = f.FlightID
        JOIN Seat s ON r.SeatID = s.SeatID
        JOIN Payment pay ON r.ReservationID = pay.ReservationID
    """)


# Query 2 (GROUP BY + ORDER BY): number of reservations for each flight
@app.get("/reports/reservations-per-flight")
def report_reservations_per_flight(
    db: Session = Depends(get_db),
    current_user: dict = Depends(require_admin)
):
    return run_query(db, """
        SELECT f.FlightNumber, COUNT(r.ReservationID) AS NumberOfReservations
        FROM Flight f
        JOIN Reservation r ON f.FlightID = r.FlightID
        GROUP BY f.FlightNumber
        ORDER BY NumberOfReservations DESC
    """)


# Query 3 (Subquery): available seats of a flight
@app.get("/reports/available-seats")
def report_available_seats(
    flight_number: str = "TK202",
    db: Session = Depends(get_db),
    current_user: dict = Depends(require_admin)
):
    return run_query(db, """
        SELECT SeatNumber, SeatAvailabilityStatus
        FROM Seat
        WHERE SeatAvailabilityStatus = 'Available'
          AND FlightID IN (SELECT FlightID FROM Flight WHERE FlightNumber = :flight_number)
    """, {"flight_number": flight_number})
