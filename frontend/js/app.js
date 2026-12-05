// UI logic: login, role-based flight screen and admin CRUD.
// Depends on js/api.js (Api, Auth, ApiError).

const ROLE_ADMIN = "Administrator";
const FLIGHT_STATUSES = ["Scheduled", "Delayed", "Cancelled"];
const DEFAULT_SEAT_COUNT = 30;
const MAX_SEAT_COUNT = 300;

const state = {
  user: null,      // { userid, email, role }
  flights: [],
  airports: [],    // loaded from GET /airports
  editingId: null, // null = creating a new flight
  view: "flights", // flights | airports | reports
  openSeats: new Set(), // flight IDs whose seat list is open
  filters: { from: "", to: "", date: "" }, // flight search
  reservations: [],
  booking: null,   // { flight, seat } while the booking dialog is open
};

const $ = (id) => document.getElementById(id);

// ---------------------------------------------------------------- alerts

function showAlert(el, message, type = "error") {
  el.textContent = message;
  el.classList.toggle("success", type === "success");
  el.hidden = false;
}

function hideAlert(el) {
  el.hidden = true;
  el.textContent = "";
}

let appAlertTimer = null;
function flash(message, type = "error") {
  const el = $("app-alert");
  showAlert(el, message, type);
  clearTimeout(appAlertTimer);
  if (type === "success") {
    appAlertTimer = setTimeout(() => hideAlert(el), 4000);
  }
}

// Turns an API error into a message for the user. Returns true if the
// session ended (401) and the user was sent back to the login screen.
function handleApiError(err, targetAlert, context) {
  if (err.status === 401) {
    logout("Your session has expired. Please sign in again.");
    return true;
  }
  let message = err.message;
  if (err.status === 403) {
    message = "You are not authorized to perform this action. Administrator access is required.";
  } else if (err.status === 404 && !["airport", "booking", "reservation"].includes(context)) {
    message = "This flight no longer exists. The list has been refreshed.";
    loadFlights();
  }
  if (targetAlert === $("app-alert")) {
    flash(message);
  } else {
    showAlert(targetAlert, message);
  }
  return false;
}

// ---------------------------------------------------------------- views

function showLogin(message) {
  $("app-view").hidden = true;
  $("login-view").hidden = false;
  $("register-form").hidden = true;
  $("login-form").hidden = false;
  $("login-password").value = "";
  if (message) {
    showAlert($("login-alert"), message);
  } else {
    hideAlert($("login-alert"));
  }
  $("login-email").focus();
}

function showApp() {
  const isAdmin = state.user.role === ROLE_ADMIN;

  $("login-view").hidden = true;
  $("app-view").hidden = false;
  hideAlert($("app-alert"));

  $("user-email").textContent = state.user.email;
  const badge = $("user-role");
  badge.textContent = state.user.role;
  badge.classList.toggle("admin", isAdmin);

  document.querySelectorAll(".admin-only").forEach((el) => {
    el.hidden = !isAdmin;
  });
  $("customer-note").hidden = isAdmin;

  $("search-form").reset();
  showView("flights");
  loadAirports().then(loadFlights);
}

function showView(name) {
  state.view = name;
  document.querySelectorAll(".view").forEach((section) => {
    section.hidden = section.id !== `view-${name}`;
  });
  document.querySelectorAll(".tab").forEach((tab) => {
    tab.classList.toggle("active", tab.dataset.view === name);
  });
  hideAlert($("app-alert"));
  if (name === "reservations") loadReservations();
  if (name === "airports") loadAirports();
  if (name === "reports") loadReports();
}

function isAdmin() {
  return state.user && state.user.role === ROLE_ADMIN;
}

// ---------------------------------------------------------------- auth

async function handleLogin(event) {
  event.preventDefault();
  const alertEl = $("login-alert");
  hideAlert(alertEl);

  const email = $("login-email").value.trim();
  const password = $("login-password").value;
  if (!email || !password) {
    showAlert(alertEl, "Please enter your email and password.");
    return;
  }

  const button = $("login-submit");
  button.disabled = true;
  button.textContent = "Signing in...";
  try {
    const result = await Api.login(email, password);
    Auth.setToken(result.access_token);
    state.user = await Api.me();
    showApp();
  } catch (err) {
    Auth.clear();
    if (err.status === 401) {
      showAlert(alertEl, "Invalid email or password.");
    } else {
      showAlert(alertEl, err.message);
    }
  } finally {
    button.disabled = false;
    button.textContent = "Sign in";
  }
}

function showRegister() {
  $("login-form").hidden = true;
  $("register-form").hidden = false;
  $("register-form").reset();
  hideAlert($("register-alert"));
  $("reg-first").focus();
}

async function handleRegister(event) {
  event.preventDefault();
  const alertEl = $("register-alert");
  hideAlert(alertEl);

  const data = {
    firstname: $("reg-first").value.trim(),
    lastname: $("reg-last").value.trim(),
    email: $("reg-email").value.trim().toLowerCase(),
    password: $("reg-password").value,
  };
  if (!data.firstname || !data.lastname || !data.email || !data.password) {
    showAlert(alertEl, "Please fill in all fields.");
    return;
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.email)) {
    showAlert(alertEl, "Please enter a valid email address.");
    return;
  }
  if (data.password.length < 6) {
    showAlert(alertEl, "Password must be at least 6 characters.");
    return;
  }

  const button = $("register-submit");
  button.disabled = true;
  try {
    const result = await Api.register(data);
    Auth.setToken(result.access_token);
    state.user = await Api.me();
    showApp();
    flash(`Welcome, ${data.firstname}! Your account was created.`, "success");
  } catch (err) {
    Auth.clear();
    showAlert(alertEl, err.message);
  } finally {
    button.disabled = false;
  }
}

function logout(message) {
  Auth.clear();
  state.user = null;
  state.flights = [];
  state.openSeats.clear();
  state.reservations = [];
  state.filters = { from: "", to: "", date: "" };
  for (const id of ["flight-dialog", "booking-dialog"]) {
    if ($(id).open) $(id).close();
  }
  showLogin(message);
}

// Keeps the user signed in after a page refresh while the token is valid.
async function restoreSession() {
  if (!Auth.getToken()) {
    showLogin();
    return;
  }
  try {
    state.user = await Api.me();
    showApp();
  } catch (err) {
    Auth.clear();
    showLogin(err.status === 401 ? "Your session has expired. Please sign in again." : err.message);
  }
}

// ---------------------------------------------------------------- data

async function loadFlights() {
  try {
    const flights = await Api.getFlights(state.filters);
    state.flights = Array.isArray(flights) ? flights : [];
    renderFlights();
  } catch (err) {
    handleApiError(err, $("app-alert"));
  }
}

async function loadAirports() {
  try {
    const airports = await Api.getAirports();
    state.airports = Array.isArray(airports) ? airports : [];
    renderAirports();
    fillSearchSelects();
  } catch (err) {
    handleApiError(err, $("app-alert"), "airport");
  }
}

function airportLabel(id) {
  const airport = state.airports.find((a) => a.airportid === id);
  if (!airport) {
    return `Airport #${id}`;
  }
  return airport.city ? `${airport.airportcode} (${airport.city})` : airport.airportcode;
}

// "2027-01-10T08:00:00" -> "2027-01-10 08:00"
function formatDateTime(value) {
  if (!value) return "";
  return String(value).replace("T", " ").slice(0, 16);
}

// ---------------------------------------------------------------- render

// Small DOM helper: el("div", "class", "text")
function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = text;
  return node;
}

function stopElement(airportId, dateTime, extraClass) {
  const airport = state.airports.find((a) => a.airportid === airportId);
  const stop = el("div", extraClass ? `stop ${extraClass}` : "stop");
  stop.append(
    el("div", "code", airport ? airport.airportcode : `#${airportId}`),
    el("div", "city", airport ? airport.city : "Unknown airport"),
    el("div", "time", formatDateTime(dateTime))
  );
  return stop;
}

function renderFlights() {
  const list = $("flights-body");
  list.replaceChildren();

  const flights = state.flights; // already sorted by departure time in the API
  $("flights-empty").hidden = flights.length > 0;
  const filtered = Boolean(state.filters.from || state.filters.to || state.filters.date);
  $("flights-empty").textContent = filtered ? "No flights match your search." : "No flights found.";
  $("flights-count").textContent = flights.length === 1 ? "1 flight" : `${flights.length} flights`;

  for (const flight of flights) {
    const card = el("article", "flight-card");

    // Left part: flight number and route
    const main = el("div", "flight-main");
    const top = el("div", "flight-top");
    const title = el("div");
    title.append(el("span", "flight-no", flight.flightnumber), el("span", "flight-id", `ID ${flight.flightid}`));
    top.append(title);

    const route = el("div", "route");
    route.append(
      stopElement(flight.departureairportid, flight.departuredatetime),
      el("div", "route-line"),
      stopElement(flight.arrivalairportid, flight.arrivaldatetime, "end")
    );
    main.append(top, route);

    // Right part (stub): status and admin actions
    const stub = el("div", "flight-stub");
    stub.append(el("span", `status status-${String(flight.flightstatus).toLowerCase()}`, flight.flightstatus));

    const seatsLabel = flight.seatcount
      ? `Seats (${flight.availableseats}/${flight.seatcount})`
      : "Seats (none)";
    const seatsBtn = el("button", "btn btn-ghost btn-small", seatsLabel);
    seatsBtn.type = "button";
    seatsBtn.setAttribute("aria-expanded", String(state.openSeats.has(flight.flightid)));
    stub.append(seatsBtn);

    if (isAdmin()) {
      const edit = el("button", "btn btn-ghost btn-small", "Edit");
      edit.type = "button";
      edit.addEventListener("click", () => openFlightForm(flight));

      const del = el("button", "btn btn-danger btn-small", "Delete");
      del.type = "button";
      del.addEventListener("click", () => deleteFlight(flight, del));

      stub.append(edit, del);
    }

    const seatPanel = el("div", "seat-panel");
    seatPanel.hidden = true;
    seatsBtn.addEventListener("click", () => toggleSeats(flight, seatPanel, seatsBtn));

    card.append(main, stub, seatPanel);
    list.append(card);

    if (state.openSeats.has(flight.flightid)) {
      showSeats(flight, seatPanel);
    }
  }
}

// ---------------------------------------------------------------- seats

async function toggleSeats(flight, panel, button) {
  if (state.openSeats.has(flight.flightid)) {
    state.openSeats.delete(flight.flightid);
    panel.hidden = true;
    button.setAttribute("aria-expanded", "false");
    return;
  }
  state.openSeats.add(flight.flightid);
  button.setAttribute("aria-expanded", "true");
  await showSeats(flight, panel);
}

async function showSeats(flight, panel) {
  panel.hidden = false;
  panel.replaceChildren(el("span", "muted", "Loading seats..."));
  try {
    const seats = await Api.getSeats(flight.flightid);
    panel.replaceChildren();
    if (!seats.length) {
      panel.append(el("span", "muted", "This flight has no seats yet."));
      return;
    }
    const available = seats.filter((s) => s.seatavailabilitystatus === "Available").length;
    panel.append(el("div", "seat-summary", `${available} of ${seats.length} seats available`));
    const bookable = flight.flightstatus !== "Cancelled";
    const grid = el("div", "seat-grid");
    for (const seat of seats) {
      const status = String(seat.seatavailabilitystatus);
      let chip;
      if (bookable && status === "Available") {
        chip = el("button", "seat seat-available seat-book", seat.seatnumber);
        chip.type = "button";
        chip.title = `Book seat ${seat.seatnumber}`;
        chip.addEventListener("click", () => openBooking(flight, seat));
      } else {
        chip = el("span", `seat seat-${status.toLowerCase()}`, seat.seatnumber);
        chip.title = status;
      }
      grid.append(chip);
    }
    panel.append(grid);
    panel.append(el("div", "seat-hint muted",
      bookable ? "Click a green seat to book it." : "This flight is cancelled, so it cannot be booked."));
  } catch (err) {
    state.openSeats.delete(flight.flightid);
    panel.hidden = true;
    handleApiError(err, $("app-alert"));
  }
}

// ---------------------------------------------------------------- form

function fillSelect(select, options, selectedValue) {
  select.replaceChildren();
  for (const { value, label } of options) {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = label;
    select.append(option);
  }
  if (selectedValue !== undefined && selectedValue !== null) {
    select.value = String(selectedValue);
  }
}

function airportOptions(extraIds) {
  const options = state.airports.map((a) => ({
    value: a.airportid,
    label: airportLabel(a.airportid),
  }));
  for (const id of extraIds) {
    if (id && !options.some((o) => o.value === id)) {
      options.push({ value: id, label: airportLabel(id) });
    }
  }
  return options;
}

function openFlightForm(flight) {
  const form = $("flight-form");
  form.reset();
  hideAlert($("form-alert"));
  state.editingId = flight ? flight.flightid : null;
  $("flight-form-title").textContent = flight ? `Edit flight ${flight.flightnumber}` : "Add flight";

  const extraIds = flight ? [flight.departureairportid, flight.arrivalairportid] : [];
  const airports = airportOptions(extraIds);
  fillSelect($("f-dep-airport"), airports, flight ? flight.departureairportid : airports[0] && airports[0].value);
  fillSelect($("f-arr-airport"), airports, flight ? flight.arrivalairportid : airports[1] && airports[1].value);

  const statuses = FLIGHT_STATUSES.map((s) => ({ value: s, label: s }));
  if (flight && !FLIGHT_STATUSES.includes(flight.flightstatus)) {
    statuses.push({ value: flight.flightstatus, label: flight.flightstatus });
  }
  fillSelect($("f-status"), statuses, flight ? flight.flightstatus : "Scheduled");

  $("f-seats").value = flight ? flight.seatcount || DEFAULT_SEAT_COUNT : DEFAULT_SEAT_COUNT;
  $("f-seats-hint").textContent = flight && !flight.seatcount
    ? "This flight has no seats yet. Saving creates them (6 per row: 1A\u20131F, 2A\u20132F, ...)."
    : "Seats are numbered 6 per row (1A\u20131F, 2A\u20132F, ...). Reserved seats are never removed.";

  if (flight) {
    $("f-number").value = flight.flightnumber;
    $("f-dep-time").value = String(flight.departuredatetime).slice(0, 16);
    $("f-arr-time").value = String(flight.arrivaldatetime).slice(0, 16);
  }

  $("flight-dialog").showModal();
  $("f-number").focus();
}

// Checks the form before sending it. Returns an error message or null.
function validateFlight(data) {
  if (!data.flightnumber) return "Flight number is required.";
  if (data.flightnumber.length > 10) return "Flight number can be at most 10 characters.";
  if (!data.departureairportid || !data.arrivalairportid) return "Please choose both airports.";
  if (data.departureairportid === data.arrivalairportid) {
    return "Departure and arrival airports must be different.";
  }
  if (!data.departuredatetime || !data.arrivaldatetime) return "Please enter departure and arrival times.";
  if (data.arrivaldatetime <= data.departuredatetime) return "Arrival time must be after departure time.";
  if (!Number.isInteger(data.seatcount) || data.seatcount < 1 || data.seatcount > MAX_SEAT_COUNT) {
    return `Number of seats must be a whole number between 1 and ${MAX_SEAT_COUNT}.`;
  }
  return null;
}

async function handleFlightSubmit(event) {
  event.preventDefault();
  const alertEl = $("form-alert");
  hideAlert(alertEl);

  const data = {
    flightnumber: $("f-number").value.trim().toUpperCase(),
    departureairportid: Number($("f-dep-airport").value),
    arrivalairportid: Number($("f-arr-airport").value),
    // datetime-local gives "YYYY-MM-DDTHH:MM"; FastAPI accepts it as is.
    departuredatetime: $("f-dep-time").value,
    arrivaldatetime: $("f-arr-time").value,
    flightstatus: $("f-status").value,
    seatcount: Number($("f-seats").value),
  };

  const problem = validateFlight(data);
  if (problem) {
    showAlert(alertEl, problem);
    return;
  }

  const saveButton = $("flight-save");
  saveButton.disabled = true;
  try {
    if (state.editingId === null) {
      const created = await Api.createFlight(data);
      flash(`Flight ${created.flightnumber} was added.`, "success");
    } else {
      const updated = await Api.updateFlight(state.editingId, data);
      flash(`Flight ${updated.flightnumber} was updated.`, "success");
    }
    $("flight-dialog").close();
    await loadFlights();
  } catch (err) {
    if (err.status === 404) {
      $("flight-dialog").close();
      handleApiError(err, $("app-alert"));
    } else {
      handleApiError(err, alertEl);
    }
  } finally {
    saveButton.disabled = false;
  }
}

async function deleteFlight(flight, button) {
  const ok = window.confirm(
    `Delete flight ${flight.flightnumber} (ID ${flight.flightid})?\n\n` +
      "Its seats, reservations and payments will be deleted too. This cannot be undone."
  );
  if (!ok) return;

  button.disabled = true;
  try {
    const result = await Api.deleteFlight(flight.flightid);
    const d = (result && result.deleted) || {};
    const extra = d.seats || d.reservations || d.payments
      ? ` (also removed ${d.seats || 0} seats, ${d.reservations || 0} reservations, ${d.payments || 0} payments)`
      : "";
    state.openSeats.delete(flight.flightid);
    flash(`Flight ${flight.flightnumber} was deleted${extra}.`, "success");
    await loadFlights();
  } catch (err) {
    handleApiError(err, $("app-alert"), "delete");
    button.disabled = false;
  }
}

// ---------------------------------------------------------------- airports (admin)

function renderAirports() {
  const body = $("airports-body");
  if (!body) return;
  body.replaceChildren();
  const count = state.airports.length;
  $("airports-count").textContent = count === 1 ? "1 airport" : `${count} airports`;

  for (const airport of state.airports) {
    const row = document.createElement("tr");
    row.append(
      el("td", "muted", airport.airportid),
      el("td", "code-cell", airport.airportcode),
      el("td", null, airport.airportname),
      el("td", null, airport.city),
      el("td", null, airport.country)
    );
    const actions = el("td", "cell-actions");
    if (isAdmin()) {
      const del = el("button", "btn btn-danger btn-small", "Delete");
      del.type = "button";
      del.addEventListener("click", () => deleteAirport(airport, del));
      actions.append(del);
    }
    row.append(actions);
    body.append(row);
  }
}

async function handleAirportSubmit(event) {
  event.preventDefault();
  const alertEl = $("airport-alert");
  hideAlert(alertEl);

  const data = {
    airportcode: $("a-code").value.trim().toUpperCase(),
    airportname: $("a-name").value.trim(),
    city: $("a-city").value.trim(),
    country: $("a-country").value.trim(),
  };
  if (!/^[A-Z]{3}$/.test(data.airportcode)) {
    showAlert(alertEl, "Airport code must be 3 letters (e.g. AYT).");
    return;
  }
  if (!data.airportname || !data.city || !data.country) {
    showAlert(alertEl, "Please fill in all fields.");
    return;
  }

  const button = $("airport-save");
  button.disabled = true;
  try {
    const created = await Api.createAirport(data);
    $("airport-form").reset();
    flash(`Airport ${created.airportcode} was added.`, "success");
    await loadAirports();
  } catch (err) {
    handleApiError(err, alertEl, "airport");
  } finally {
    button.disabled = false;
  }
}

async function deleteAirport(airport, button) {
  const ok = window.confirm(`Delete airport ${airport.airportcode} (${airport.airportname})?`);
  if (!ok) return;

  button.disabled = true;
  try {
    await Api.deleteAirport(airport.airportid);
    flash(`Airport ${airport.airportcode} was deleted.`, "success");
    await loadAirports();
  } catch (err) {
    handleApiError(err, $("app-alert"), "airport");
    button.disabled = false;
  }
}

// ---------------------------------------------------------------- reports (admin)

// Builds a <table> from a list of row objects. columns: [[key, header], ...]
function resultTable(rows, columns) {
  if (!rows.length) {
    return el("p", "muted empty-small", "No rows.");
  }
  const table = el("table", "data-table");
  const head = document.createElement("tr");
  for (const [, header] of columns) head.append(el("th", null, header));
  const thead = document.createElement("thead");
  thead.append(head);

  const tbody = document.createElement("tbody");
  for (const row of rows) {
    const tr = document.createElement("tr");
    for (const [key] of columns) {
      const value = row[key];
      tr.append(el("td", null, typeof value === "number" && key === "paymentamount" ? value.toFixed(2) : value));
    }
    tbody.append(tr);
  }
  table.append(thead, tbody);
  return table;
}

async function loadReports() {
  let allFlights = [];
  try {
    allFlights = await Api.getFlights(); // no search filters for the report
  } catch (err) {
    handleApiError(err, $("app-alert"));
    return;
  }

  const select = $("report-flight");
  const numbers = [...new Set(allFlights.map((f) => f.flightnumber))].sort();
  const previous = select.value || "TK202";
  fillSelect(select, numbers.map((n) => ({ value: n, label: n })));
  select.value = numbers.includes(previous) ? previous : numbers[0] || "";

  try {
    const [reservations, perFlight] = await Promise.all([
      Api.reportReservations(),
      Api.reportReservationsPerFlight(),
    ]);
    $("report-1").replaceChildren(
      resultTable(reservations, [
        ["reservationid", "Reservation ID"],
        ["firstname", "First Name"],
        ["lastname", "Last Name"],
        ["flightnumber", "Flight Number"],
        ["seatnumber", "Seat Number"],
        ["paymentamount", "Payment Amount"],
        ["paymentstatus", "Payment Status"],
      ])
    );
    $("report-2").replaceChildren(
      resultTable(perFlight, [
        ["flightnumber", "Flight Number"],
        ["numberofreservations", "Number Of Reservations"],
      ])
    );
  } catch (err) {
    handleApiError(err, $("app-alert"));
  }
  await loadAvailableSeatsReport();
}

async function loadAvailableSeatsReport() {
  const flightNumber = $("report-flight").value;
  $("report-flight-sql").textContent = flightNumber;
  if (!flightNumber) {
    $("report-3").replaceChildren(el("p", "muted empty-small", "There are no flights."));
    return;
  }
  try {
    const seats = await Api.reportAvailableSeats(flightNumber);
    $("report-3").replaceChildren(
      resultTable(seats, [
        ["seatnumber", "Seat Number"],
        ["seatavailabilitystatus", "Seat Availability Status"],
      ])
    );
  } catch (err) {
    handleApiError(err, $("app-alert"));
  }
}

// ---------------------------------------------------------------- search

function fillSearchSelects() {
  const options = [{ value: "", label: "Any airport" }].concat(
    state.airports.map((a) => ({ value: a.airportid, label: airportLabel(a.airportid) }))
  );
  fillSelect($("s-from"), options, state.filters.from);
  fillSelect($("s-to"), options, state.filters.to);
}

function handleSearch(event) {
  event.preventDefault();
  state.filters = {
    from: $("s-from").value,
    to: $("s-to").value,
    date: $("s-date").value,
  };
  hideAlert($("app-alert"));
  loadFlights();
}

function clearSearch() {
  state.filters = { from: "", to: "", date: "" };
  $("search-form").reset();
  fillSearchSelects();
  loadFlights();
}

// ---------------------------------------------------------------- booking

function openBooking(flight, seat) {
  state.booking = { flight, seat };
  $("booking-form").reset();
  hideAlert($("booking-alert"));
  $("booking-summary").textContent =
    `Flight ${flight.flightnumber}: ${airportLabel(flight.departureairportid)} \u2192 ` +
    `${airportLabel(flight.arrivalairportid)}, ${formatDateTime(flight.departuredatetime)} \u00b7 Seat ${seat.seatnumber}`;
  $("b-dob").max = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
  $("booking-dialog").showModal();
  $("b-first").focus();
}

async function handleBookingSubmit(event) {
  event.preventDefault();
  const alertEl = $("booking-alert");
  hideAlert(alertEl);
  const { flight, seat } = state.booking;

  const data = {
    flightid: flight.flightid,
    seatid: seat.seatid,
    passenger: {
      firstname: $("b-first").value.trim(),
      lastname: $("b-last").value.trim(),
      dateofbirth: $("b-dob").value,
    },
    paymentmethod: $("b-method").value,
  };
  if (!data.passenger.firstname || !data.passenger.lastname || !data.passenger.dateofbirth) {
    showAlert(alertEl, "Please enter the passenger's name and date of birth.");
    return;
  }
  if (data.passenger.dateofbirth >= new Date().toISOString().slice(0, 10)) {
    showAlert(alertEl, "Date of birth must be before today.");
    return;
  }

  const button = $("booking-save");
  button.disabled = true;
  try {
    const r = await Api.createReservation(data);
    $("booking-dialog").close();
    flash(
      `Reservation #${r.reservationid} confirmed: ${r.flightnumber}, seat ${r.seatnumber}. ` +
        `Payment of ${formatMoney(r.paymentamount)} is pending (see My Reservations).`,
      "success"
    );
    await loadFlights(); // refreshes the open seat list
  } catch (err) {
    if (err.status === 409) {
      // Seat was taken in the meantime: show it and refresh the seats.
      showAlert(alertEl, err.message);
      loadFlights();
    } else {
      handleApiError(err, alertEl, "booking");
    }
  } finally {
    button.disabled = false;
  }
}

// ---------------------------------------------------------------- my reservations

function formatMoney(value) {
  const n = Number(value);
  return Number.isFinite(n) ? `${n.toFixed(2)} TRY` : "-";
}

async function loadReservations() {
  try {
    const list = await Api.getMyReservations();
    state.reservations = Array.isArray(list) ? list : [];
    renderReservations();
  } catch (err) {
    handleApiError(err, $("app-alert"), "reservation");
  }
}

function infoItem(label, value) {
  const item = el("div", "info-item");
  item.append(el("span", "info-label", label), el("span", "info-value", value));
  return item;
}

function renderReservations() {
  const list = $("reservations-body");
  list.replaceChildren();
  const items = state.reservations;
  const active = items.filter((r) => r.reservationstatus !== "Cancelled").length;
  $("reservations-empty").hidden = items.length > 0;
  $("reservations-count").textContent = items.length
    ? `${items.length} reservation${items.length === 1 ? "" : "s"}, ${active} active`
    : "";

  for (const r of items) {
    const cancelled = r.reservationstatus === "Cancelled";
    const card = el("article", cancelled ? "flight-card reservation-card cancelled" : "flight-card reservation-card");

    const main = el("div", "flight-main");
    const top = el("div", "flight-top");
    const title = el("div");
    title.append(el("span", "flight-no", r.flightnumber), el("span", "flight-id", `Reservation #${r.reservationid}`));
    top.append(title);

    const route = el("div", "route");
    const stop = (code, city, time, extra) => {
      const node = el("div", extra ? `stop ${extra}` : "stop");
      node.append(el("div", "code", code), el("div", "city", city), el("div", "time", formatDateTime(time)));
      return node;
    };
    route.append(
      stop(r.departurecode, r.departurecity, r.departuredatetime),
      el("div", "route-line"),
      stop(r.arrivalcode, r.arrivalcity, r.arrivaldatetime, "end")
    );

    const info = el("div", "info-grid");
    info.append(
      infoItem("Passenger", `${r.firstname} ${r.lastname}`),
      infoItem("Seat", r.seatnumber),
      infoItem("Booked on", String(r.reservationdate)),
      infoItem("Payment", r.paymentid
        ? `${formatMoney(r.paymentamount)} \u00b7 ${r.paymentmethod}`
        : "No payment record")
    );
    main.append(top, route, info);

    const stub = el("div", "flight-stub");
    stub.append(el("span", `status status-${String(r.reservationstatus).toLowerCase()}`, r.reservationstatus));
    if (r.paymentstatus) {
      stub.append(el("span", `status pay-${String(r.paymentstatus).toLowerCase()}`, r.paymentstatus));
    }
    if (!cancelled && r.paymentstatus === "Pending") {
      const pay = el("button", "btn btn-primary btn-small", "Pay now");
      pay.type = "button";
      pay.addEventListener("click", () => payReservation(r, pay));
      stub.append(pay);
    }
    if (!cancelled) {
      const cancel = el("button", "btn btn-danger btn-small", "Cancel");
      cancel.type = "button";
      cancel.addEventListener("click", () => cancelReservation(r, cancel));
      stub.append(cancel);
    }

    card.append(main, stub);
    list.append(card);
  }
}

async function payReservation(r, button) {
  const ok = window.confirm(
    `Pay ${formatMoney(r.paymentamount)} for reservation #${r.reservationid}?\n\n` +
      "This is a simulation: no real payment is taken."
  );
  if (!ok) return;
  button.disabled = true;
  try {
    await Api.payReservation(r.reservationid);
    flash(`Reservation #${r.reservationid} is paid.`, "success");
    await loadReservations();
  } catch (err) {
    handleApiError(err, $("app-alert"), "reservation");
    button.disabled = false;
  }
}

async function cancelReservation(r, button) {
  const refund = r.paymentstatus === "Paid" ? " The payment will be marked as refunded." : "";
  const ok = window.confirm(
    `Cancel reservation #${r.reservationid} (${r.flightnumber}, seat ${r.seatnumber})?` +
      ` The seat becomes available again.${refund}`
  );
  if (!ok) return;
  button.disabled = true;
  try {
    await Api.cancelReservation(r.reservationid);
    flash(`Reservation #${r.reservationid} was cancelled.`, "success");
    await loadReservations();
  } catch (err) {
    handleApiError(err, $("app-alert"), "reservation");
    button.disabled = false;
  }
}

// ---------------------------------------------------------------- start

document.addEventListener("DOMContentLoaded", () => {
  $("login-form").addEventListener("submit", handleLogin);
  $("logout-btn").addEventListener("click", () => logout());
  $("refresh-btn").addEventListener("click", () => {
    hideAlert($("app-alert"));
    loadFlights();
  });
  $("add-flight-btn").addEventListener("click", () => openFlightForm(null));
  $("flight-form").addEventListener("submit", handleFlightSubmit);
  $("flight-cancel").addEventListener("click", () => $("flight-dialog").close());

  document.querySelectorAll(".tab").forEach((tab) => {
    tab.addEventListener("click", () => showView(tab.dataset.view));
  });
  $("airport-form").addEventListener("submit", handleAirportSubmit);
  $("reports-refresh").addEventListener("click", () => loadReports());
  $("report-flight").addEventListener("change", loadAvailableSeatsReport);

  $("show-register").addEventListener("click", showRegister);
  $("show-login").addEventListener("click", () => showLogin());
  $("register-form").addEventListener("submit", handleRegister);
  $("search-form").addEventListener("submit", handleSearch);
  $("search-clear").addEventListener("click", clearSearch);
  $("booking-form").addEventListener("submit", handleBookingSubmit);
  $("booking-cancel").addEventListener("click", () => $("booking-dialog").close());
  $("reservations-refresh").addEventListener("click", loadReservations);

  restoreSession();
});
