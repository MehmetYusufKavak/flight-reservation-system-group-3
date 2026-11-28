# Flight Reservation System – Group 3

CMPE341 Database Design and Management – Atılım University, 2026-2027 Fall
Supervisor: Ercüment Aydın

## Team

| Member | Responsibility |
|---|---|
| Ahmet Bekir MAHMAT | Backend Development, FastAPI, JWT Authentication & Authorization, PostgreSQL Integration, API Development |
| Mehmet Yusuf KAVAK | Docker, PostgreSQL init, GitHub & Documentation |
| Uğur TURHAN | _(to be filled)_ |
| Yener TOPAL | _(to be filled)_ |

## Application URL

- **Live:** http://<PUBLIC_IP>  
- **Local:** http://localhost

## Test Accounts

| Role | Email | Password |
|---|---|---|
| Administrator | admin@mail.com | admin123 |
| Customer | ali.yilmaz@mail.com | ali123 |
| Customer | zeynep.kaya@mail.com | zeynep123 |
| Customer | emre.demir@mail.com | emre123 |

Passwords are stored in the database as **bcrypt** hashes (`db/init.sql`).

## How to Run

Requirements: Docker + Docker Compose

    git clone https://github.com/MehmetYusufKavak/flight-reservation-system-group-3.git
    cd flight-reservation-system-group-3
    cp .env.example .env
    docker compose up -d --build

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
    ├── backend/            # FastAPI app (Auth + CRUD) and Dockerfile
    ├── frontend/           # Static frontend files served by nginx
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

Interactive documentation (Swagger): http://localhost:8000/docs

## API Endpoints

The backend is developed using FastAPI and provides RESTful API
endpoints for authentication, user management, and flight operations.

Interactive API documentation is available through Swagger UI:

- Local: http://localhost:8000/docs

### General Endpoints

| Method | Endpoint | Description | Access |
|---|---|---|---|
| GET | `/` | Checks whether the backend service is running. | Public |
| GET | `/flights` | Retrieves available flights from the database. | Public |

### Authentication Endpoints

| Method | Endpoint | Description | Access |
|---|---|---|---|
| POST | `/auth/login` | Authenticates a user and returns a JWT access token. | Public |

**Login Request Example:**

    {
        "email": "ali.yilmaz@mail.com",
        "password": "ali123"
    }

### User Endpoints

| Method | Endpoint | Description | Access |
|---|---|---|---|
| GET | `/users/me` | Retrieves the authenticated user's information. | Authenticated Users |

### Administrator Endpoints

| Method | Endpoint | Description | Access |
|---|---|---|---|
| GET | `/admin/test` | Tests administrator access and authorization. | Administrator Only |

### Authentication and Authorization

- JWT (JSON Web Token) is used for authentication.
- Tokens are generated using the HS256 algorithm.
- Access tokens expire after 30 minutes.
- Password verification is performed using bcrypt.
- Protected endpoints require a valid Bearer token.
- Role-based authorization restricts administrator-only operations.
- Unauthorized requests return appropriate HTTP status codes
  (401 Unauthorized and 403 Forbidden).
