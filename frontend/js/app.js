// UI logic: login, role-based flight screen and admin CRUD.
// Depends on js/api.js (Api, Auth, ApiError).

const ROLE_ADMIN = "Administrator";
const FLIGHT_STATUSES = ["Scheduled", "Delayed", "Cancelled"];

const state = {
  user: null,      // { userid, email, role }
  flights: [],
  airports: [],    // loaded from GET /airports
  editingId: null, // null = creating a new flight
  view: "flights", // flights | airports | reports
  openSeats: new Set(), // flight IDs whose seat list is open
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
  } else if (err.status === 404 && context !== "airport") {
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

function logout(message) {
  Auth.clear();
  state.user = null;
  state.flights = [];
  state.openSeats.clear();
  if ($("flight-dialog").open) {
    $("flight-dialog").close();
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
    const flights = await Api.getFlights();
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

    const seatsBtn = el("button", "btn btn-ghost btn-small", "Seats");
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
    const grid = el("div", "seat-grid");
    for (const seat of seats) {
      const status = String(seat.seatavailabilitystatus);
      const chip = el("span", `seat seat-${status.toLowerCase()}`, seat.seatnumber);
      chip.title = status;
      grid.append(chip);
    }
    panel.append(grid);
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
  await loadFlights(); // keeps the flight list for Query 3 up to date

  const select = $("report-flight");
  const numbers = [...new Set(state.flights.map((f) => f.flightnumber))].sort();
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

// ---------------------------------------------------------------- start

document.addEventListener("DOMContentLoaded", () => {
  $("login-form").addEventListener("submit", handleLogin);
  // Test account buttons fill the form with the sample users from db/init.sql.
  document.querySelectorAll(".test-buttons .chip").forEach((chip) => {
    chip.addEventListener("click", () => {
      $("login-email").value = chip.dataset.email;
      $("login-password").value = chip.dataset.password;
      hideAlert($("login-alert"));
      $("login-submit").focus();
    });
  });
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

  restoreSession();
});
