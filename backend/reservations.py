"""
Reservation endpoints (customer booking flow).

Booking a seat touches four tables in ONE transaction:
    Passenger (INSERT) -> Reservation (INSERT) -> Seat (UPDATE) -> Payment (INSERT)
Cancelling updates Reservation, Seat and Payment in one transaction.
"""

import os
from decimal import Decimal

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import text
from sqlalchemy.orm import Session

from database import get_db
from dependencies import get_current_user
from schemas import ReservationCreate


router = APIRouter(prefix="/reservations", tags=["reservations"])

# The Flight table has no price column (Report Section 5.1), so every ticket
# has the same price. It can be changed with the TICKET_PRICE env variable.
TICKET_PRICE = Decimal(os.getenv("TICKET_PRICE", "1500.00"))

ADMIN_ROLE = "Administrator"


# Reservation details joined with passenger, flight, airports, seat and payment.
RESERVATION_SELECT = """
    SELECT r.ReservationID, r.UserID, r.ReservationDate, r.ReservationStatus,
           p.PassengerID, p.FirstName, p.LastName, p.DateOfBirth,
           f.FlightID, f.FlightNumber, f.DepartureDateTime, f.ArrivalDateTime,
           f.FlightStatus,
           dep.AirportCode AS DepartureCode, dep.City AS DepartureCity,
           arr.AirportCode AS ArrivalCode, arr.City AS ArrivalCity,
           s.SeatID, s.SeatNumber,
           pay.PaymentID, pay.PaymentAmount, pay.PaymentDate,
           pay.PaymentMethod, pay.PaymentStatus
    FROM Reservation r
    JOIN Passenger p   ON r.PassengerID = p.PassengerID
    JOIN Flight f      ON r.FlightID = f.FlightID
    JOIN Airport dep   ON f.DepartureAirportID = dep.AirportID
    JOIN Airport arr   ON f.ArrivalAirportID = arr.AirportID
    JOIN Seat s        ON r.SeatID = s.SeatID
    LEFT JOIN Payment pay ON r.ReservationID = pay.ReservationID
"""


def fetch_reservation(db: Session, reservation_id: int):
    row = db.execute(
        text(RESERVATION_SELECT + " WHERE r.ReservationID = :rid"),
        {"rid": reservation_id}
    ).mappings().first()
    return dict(row) if row else None


def get_own_reservation_for_update(db: Session, reservation_id: int, current_user: dict):
    """Locks the reservation row and checks that the user may change it."""
    row = db.execute(text("""
        SELECT ReservationID, UserID, SeatID, ReservationStatus
        FROM Reservation
        WHERE ReservationID = :rid
        FOR UPDATE
    """), {"rid": reservation_id}).mappings().first()

    if row is None:
        raise HTTPException(status_code=404, detail="Reservation not found")

    if row["userid"] != current_user["userid"] and current_user["role"] != ADMIN_ROLE:
        raise HTTPException(
            status_code=403,
            detail="You can only change your own reservations"
        )

    return row


# GET - The signed-in user's reservations (newest first)
@router.get("/me")
def get_my_reservations(
    db: Session = Depends(get_db),
    current_user: dict = Depends(get_current_user)
):
    rows = db.execute(
        text(RESERVATION_SELECT + """
            WHERE r.UserID = :uid
            ORDER BY r.ReservationDate DESC, r.ReservationID DESC
        """),
        {"uid": current_user["userid"]}
    ).mappings().all()
    return [dict(row) for row in rows]


# POST - Book a seat
@router.post("", status_code=201)
def create_reservation(
    booking: ReservationCreate,
    db: Session = Depends(get_db),
    current_user: dict = Depends(get_current_user)
):
    try:
        # Lock the seat row so two users cannot book the same seat at once.
        seat = db.execute(text("""
            SELECT s.SeatID, s.SeatNumber, s.SeatAvailabilityStatus,
                   f.FlightID, f.FlightNumber, f.FlightStatus, f.DepartureDateTime
            FROM Seat s
            JOIN Flight f ON s.FlightID = f.FlightID
            WHERE s.SeatID = :seat_id AND s.FlightID = :flight_id
            FOR UPDATE OF s
        """), {"seat_id": booking.seatid, "flight_id": booking.flightid}).mappings().first()

        if seat is None:
            raise HTTPException(
                status_code=404,
                detail="This seat does not exist on this flight"
            )
        if seat["flightstatus"] == "Cancelled":
            raise HTTPException(
                status_code=409,
                detail=f"Flight {seat['flightnumber']} is cancelled"
            )
        if seat["seatavailabilitystatus"] != "Available":
            raise HTTPException(
                status_code=409,
                detail=f"Seat {seat['seatnumber']} is already taken. Please choose another seat."
            )

        passenger_id = db.execute(text("""
            INSERT INTO Passenger (FirstName, LastName, DateOfBirth)
            VALUES (:first, :last, :dob)
            RETURNING PassengerID
        """), {
            "first": booking.passenger.firstname,
            "last": booking.passenger.lastname,
            "dob": booking.passenger.dateofbirth
        }).scalar_one()

        reservation_id = db.execute(text("""
            INSERT INTO Reservation
                (UserID, PassengerID, FlightID, SeatID, ReservationDate, ReservationStatus)
            VALUES (:uid, :pid, :fid, :sid, CURRENT_DATE, 'Confirmed')
            RETURNING ReservationID
        """), {
            "uid": current_user["userid"],
            "pid": passenger_id,
            "fid": booking.flightid,
            "sid": booking.seatid
        }).scalar_one()

        db.execute(text("""
            UPDATE Seat SET SeatAvailabilityStatus = 'Reserved'
            WHERE SeatID = :sid
        """), {"sid": booking.seatid})

        # No real payment: a Pending payment record is created and the
        # customer can mark it as paid with POST /reservations/{id}/pay.
        db.execute(text("""
            INSERT INTO Payment
                (ReservationID, PaymentAmount, PaymentDate, PaymentMethod, PaymentStatus)
            VALUES (:rid, :amount, CURRENT_DATE, :method, 'Pending')
        """), {
            "rid": reservation_id,
            "amount": TICKET_PRICE,
            "method": booking.paymentmethod
        })

        db.commit()
    except Exception:
        db.rollback()
        raise

    return fetch_reservation(db, reservation_id)


# POST - Cancel a reservation (owner or administrator)
@router.post("/{reservation_id}/cancel")
def cancel_reservation(
    reservation_id: int,
    db: Session = Depends(get_db),
    current_user: dict = Depends(get_current_user)
):
    try:
        reservation = get_own_reservation_for_update(db, reservation_id, current_user)

        if reservation["reservationstatus"] == "Cancelled":
            raise HTTPException(
                status_code=409,
                detail="This reservation is already cancelled"
            )

        db.execute(text("""
            UPDATE Reservation SET ReservationStatus = 'Cancelled'
            WHERE ReservationID = :rid
        """), {"rid": reservation_id})

        # The seat can be booked again.
        db.execute(text("""
            UPDATE Seat SET SeatAvailabilityStatus = 'Available'
            WHERE SeatID = :sid
        """), {"sid": reservation["seatid"]})

        # A paid ticket is refunded; an unpaid one is simply cancelled.
        db.execute(text("""
            UPDATE Payment
            SET PaymentStatus = CASE WHEN PaymentStatus = 'Paid'
                                     THEN 'Refunded' ELSE 'Cancelled' END
            WHERE ReservationID = :rid
        """), {"rid": reservation_id})

        db.commit()
    except Exception:
        db.rollback()
        raise

    return fetch_reservation(db, reservation_id)


# POST - Pay for a reservation (simulated, owner or administrator)
@router.post("/{reservation_id}/pay")
def pay_reservation(
    reservation_id: int,
    db: Session = Depends(get_db),
    current_user: dict = Depends(get_current_user)
):
    try:
        reservation = get_own_reservation_for_update(db, reservation_id, current_user)

        if reservation["reservationstatus"] == "Cancelled":
            raise HTTPException(
                status_code=409,
                detail="A cancelled reservation cannot be paid"
            )

        updated = db.execute(text("""
            UPDATE Payment
            SET PaymentStatus = 'Paid', PaymentDate = CURRENT_DATE
            WHERE ReservationID = :rid AND PaymentStatus = 'Pending'
        """), {"rid": reservation_id}).rowcount

        if updated == 0:
            raise HTTPException(
                status_code=409,
                detail="There is no pending payment for this reservation"
            )

        db.commit()
    except Exception:
        db.rollback()
        raise

    return fetch_reservation(db, reservation_id)
