# Flight Reservation System – Group 3

CMPE341 Database Design and Management – Atılım University, 2026-2027 Fall
Supervisor: Ercüment Aydın

## Team

| Member | Responsibility |
|---|---|
| Ahmet Bekir MAHMAT | Backend Development, FastAPI, JWT Authentication & Authorization, PostgreSQL Integration, API Development |
| Mehmet Yusuf KAVAK | Docker, PostgreSQL init, GitHub & Documentation |
| Uğur TURHAN | Oracle Cloud Deployment, Ubuntu Server Setup, Docker Compose Deployment, Network Configuration |
| Yener TOPAL | Frontend Development (HTML/CSS/JavaScript), Login & Role-Based UI, Flight Management Screens, API Integration, UI Design |

## Application URL

- **Live:** [https://flightreservationsystem.site](https://flightreservationsystem.site)
- **WWW:** [https://www.flightreservationsystem.site](https://www.flightreservationsystem.site)
- **Server IP:** `130.61.171.229`
- **Local:** [http://localhost](http://localhost)

## Custom Domain and HTTPS

- Custom domain is configured through Hostinger DNS.
- HTTPS is enabled using Let's Encrypt SSL certificates.
- HTTP traffic is automatically redirected to HTTPS.
- SSL certificate renewal is configured automatically using Certbot.

## Accounts

Customers create their own account with **Create an account** on the login page.
Passwords are stored in the database as **bcrypt** hashes.
Administrator accounts cannot be created from the website; they are managed in the database.

## How to Run

Requirements: Docker + Docker Compose

    git clone https://github.com/MehmetYusufKavak/flight-reservation-system-group-3.git
    cd flight-reservation-system-group-3
    cp .env.example .env
    docker compose up -d --build

`JWT_SECRET` in `.env` is optional. If it is empty, the backend creates a random
secret at startup (users have to sign in again after a restart).

This single command starts three containers:

| Service | What it does | Address |
|---|---|---|
| `nginx` | Serves the frontend and forwards `/api/*` to the backend (no CORS needed) | http://localhost (only public port: 80) |
| `backend` | FastAPI app (uvicorn, port 8000) | http://localhost/api/ — Swagger: http://localhost:8000/docs |
| `db` | PostgreSQL 16 with all tables and sample data from `db/init.sql` | localhost:5432 (local machine only) |

The frontend must call the API with the `/api` prefix, e.g. `fetch("/api/flights")`.

To reset the database and re-run `init.sql`:

    docker compose down -v
    docker compose up -d --build

To connect to the database:

    docker exec -it flight_db psql -U flight_user -d flight_reservation

## Project Structure

    .
    ├── backend/            # FastAPI app (Auth, CRUD, reservations) and Dockerfile
    ├── frontend/           # Static frontend (HTML/CSS/JS) served by nginx
    ├── nginx/default.conf  # nginx: frontend + /api reverse proxy
    ├── db/init.sql         # CREATE TABLE + sample data (Report Chapter 5)
    ├── requirements.txt    # Python dependencies
    ├── docker-compose.yml
    ├── .env.example
    └── README.md

## Local Development (backend without Docker)

    docker compose up -d db
    pip install -r requirements.txt
    cd backend && uvicorn main:app --reload

Uses `DATABASE_URL` from `.env` (`postgresql+psycopg://...@localhost:5432/...`).

## Database

7 tables: `"User"`, `Passenger`, `Airport`, `Flight`, `Seat`, `Reservation`, `Payment`.
Roles: `Customer`, `Administrator`.

## API Endpoints

The backend is developed using FastAPI and provides RESTful API
endpoints for authentication, flights, seats, reservations, airports and reports.

Interactive API documentation is available through Swagger UI:

- Local: http://localhost:8000/docs

From the frontend every endpoint is called with the `/api` prefix
(e.g. `GET /api/flights`).

### General Endpoints

| Method | Endpoint | Description | Access |
|---|---|---|---|
| GET | `/` | Checks whether the backend service is running. | Public |

### Authentication Endpoints

| Method | Endpoint | Description | Access |
|---|---|---|---|
| POST | `/auth/login` | Authenticates a user and returns a JWT access token. | Public |
| POST | `/auth/register` | Creates a **Customer** account (password stored as a bcrypt hash) and returns a JWT. | Public |
| GET | `/users/me` | Returns the signed-in user's ID, email and role. | Authenticated Users |

**Login Request Example:**

    {
        "email": "user@example.com",
        "password": "your-password"
    }

### Flight Endpoints

| Method | Endpoint | Description | Access |
|---|---|---|---|
| GET | `/flights` | Lists flights, earliest departure first. Optional search filters: `?from=<airport id>&to=<airport id>&date=YYYY-MM-DD`. | Public |
| GET | `/flights/{id}/seats` | Lists the seats of a flight and whether each is available. | Public |
| POST | `/flights` | Adds a new flight and creates its seats (`seatcount`, default 30). | Administrator Only |
| PUT | `/flights/{id}` | Updates a flight. If `seatcount` is sent, seats are added or free seats removed to match it. | Administrator Only |
| DELETE | `/flights/{id}` | Deletes a flight together with its seats, reservations and payments (one transaction). | Administrator Only |

**Flight Request Example (POST / PUT):**

    {
        "flightnumber": "TK555",
        "departureairportid": 1,
        "arrivalairportid": 2,
        "departuredatetime": "2027-02-01T10:00",
        "arrivaldatetime": "2027-02-01T11:10",
        "flightstatus": "Scheduled",
        "seatcount": 30
    }

Seats are numbered 6 per row (`1A`–`1F`, `2A`–`2F`, ...). When `seatcount` is lowered,
only free seats that no reservation points to are removed; if that is not enough the API returns `409`.
`GET /flights` returns `seatcount` and `availableseats` for every flight.

### Reservation Endpoints

| Method | Endpoint | Description | Access |
|---|---|---|---|
| GET | `/reservations/me` | The signed-in user's reservations with flight, passenger, seat and payment. | Authenticated Users |
| POST | `/reservations` | Books an available seat (see below). | Authenticated Users |
| POST | `/reservations/{id}/pay` | Marks the pending payment as `Paid` (simulated, no real payment). | Owner or Administrator |
| POST | `/reservations/{id}/cancel` | Cancels the reservation, frees the seat, payment becomes `Cancelled` (or `Refunded` if it was paid). | Owner or Administrator |

**Booking Request Example:**

    {
        "flightid": 2,
        "seatid": 5,
        "passenger": {
            "firstname": "Yener",
            "lastname": "Topal",
            "dateofbirth": "2003-04-05"
        },
        "paymentmethod": "Credit Card"
    }

Booking runs in **one transaction**: it locks the seat row (`SELECT ... FOR UPDATE`),
inserts the `Passenger`, inserts the `Reservation` (`Confirmed`), sets the `Seat` to
`Reserved` and inserts a `Payment` (`Pending`). If two users try to book the same
seat at the same time, only one succeeds and the other gets `409`.
The `Flight` table has no price column, so every ticket costs `TICKET_PRICE`
(default 1500.00, can be changed with an environment variable).

### Airport Endpoints

| Method | Endpoint | Description | Access |
|---|---|---|---|
| GET | `/airports` | Lists all airports. | Public |
| POST | `/airports` | Adds a new airport (3-letter code must be unique). | Administrator Only |
| DELETE | `/airports/{id}` | Deletes an airport that no flight uses. | Administrator Only |

### Report Endpoints (Report Section 5.3 queries)

| Method | Endpoint | Description | Access |
|---|---|---|---|
| GET | `/reports/reservations` | Query 1 (JOIN): reservation details with passenger, flight, seat and payment. | Administrator Only |
| GET | `/reports/reservations-per-flight` | Query 2 (GROUP BY, ORDER BY): number of reservations per flight. | Administrator Only |
| GET | `/reports/available-seats?flight_number=TK202` | Query 3 (Subquery): available seats of a flight. | Administrator Only |

### Error Responses

| Status | When |
|---|---|
| 401 | Wrong email or password, or a missing / expired token |
| 403 | A customer calls an administrator-only endpoint |
| 404 | The flight or airport does not exist |
| 409 | The change breaks a rule (e.g. the seat is already taken, the email is already registered, an airport code is already used, or deleting an airport that flights use) |
| 422 | Invalid data (e.g. same departure and arrival airport, arrival before departure, unknown airport ID, a birth date that is not before today, a password shorter than 6 characters) |

### Authentication and Authorization

- JWT (JSON Web Token) is used for authentication.
- Tokens are generated using the HS256 algorithm.
- Access tokens expire after 30 minutes.
- Password verification is performed using bcrypt.
- Protected endpoints require a valid Bearer token.
- Role-based authorization restricts administrator-only operations.
- Unauthorized requests return appropriate HTTP status codes
  (401 Unauthorized and 403 Forbidden).

## Frontend

The frontend is written in plain HTML, CSS and JavaScript (no build step) and is
served by the `nginx` container. Details: [`frontend/README.md`](frontend/README.md).

### Features

- **Login screen** – signs in with `POST /auth/login`, stores the JWT and reads the
  user's role from `GET /users/me`.
- **Create account** – new customers sign up from the login screen
  (`POST /auth/register`) and are signed in right away.
- **Role-based UI**
  - Customer: searches flights, books seats, pays (simulated) and cancels own reservations.
  - Administrator: adds, edits and deletes flights
    (`POST`, `PUT`, `DELETE /flights`), and also sees the Airports and Reports tabs.
- **Flight search** – filter flights by departure airport, arrival airport and date.
- **Seats and booking** – each flight card shows its seats; clicking an available
  (green) seat opens the booking form (passenger name, date of birth, payment method).
- **My Reservations** – every user sees their reservations with route, seat,
  passenger and payment, and can **Pay now** (simulated) or **Cancel**.
- **Airports tab (admin)** – list, add and delete airports. The airport lists in
  the flight form come from the database.
- **Reports tab (admin)** – runs the three queries from Report Section 5.3
  (JOIN, GROUP BY / ORDER BY, subquery) live and shows the SQL next to the result.
- **Flight cards** – flights are shown as boarding-pass style cards.
- **Dark theme** – dark navy design with an amber accent.
- **Error handling** – clear messages for a wrong login or expired session (401,
  returns to the login screen), missing permission (403), a deleted flight (404),
  invalid form data (422) and server errors (500).
- **Same-origin API calls** – every request uses the `/api` prefix, so no CORS setup
  is needed.

### Frontend Files

| File | Purpose |
|---|---|
| `frontend/index.html` | Login page and flight management page |
| `frontend/css/style.css` | Dark theme, layout and flight card styles |
| `frontend/js/config.js` | API base address (`/api`) |
| `frontend/js/api.js` | `fetch` wrapper: adds the JWT and turns HTTP errors into messages |
| `frontend/js/app.js` | Login, role check, tabs, flights and seats, airports, reports |
| `frontend/dev_server.py` | Local server that forwards `/api/*` to the backend (no Docker needed) |

### Run the Frontend Locally (without Docker)

    cd backend && uvicorn main:app --port 8000
    cd frontend && python3 dev_server.py

Then open http://localhost:5500


## Cloud Deployment (Oracle Cloud)

The Flight Reservation System is deployed on Oracle Cloud Infrastructure (OCI).

### Server Configuration

| Component | Configuration |
|---|---|
| Cloud Provider | Oracle Cloud Infrastructure |
| Operating System | Ubuntu 24.04 |
| Compute Shape | VM.Standard.A1.Flex |
| CPU | 1 OCPU |
| Memory | 6 GB RAM |
| Containerization | Docker and Docker Compose |
| Web Server | Nginx |
| Database | PostgreSQL 16 |
| Backend | FastAPI with Uvicorn |

### Deployment Details

- The application runs inside Docker containers on an Oracle Cloud Ubuntu instance.
- Docker Compose manages the Nginx, backend, and PostgreSQL services.
- Nginx serves the frontend and forwards API requests to the backend.
- HTTP traffic is allowed through port 80.
- SSH access is configured through port 22.
- PostgreSQL and backend ports are not exposed directly to the public internet.

### Public Access

- Application: [http://130.61.171.229](http://130.61.171.229)
- API endpoint: [http://130.61.171.229/api/flights](http://130.61.171.229/api/flights)

The server must be running for the application to be accessible.
