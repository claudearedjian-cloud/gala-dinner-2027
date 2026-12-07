/* Staff area — login, list, cancel, CSV export */
"use strict";

const $ = (s) => document.querySelector(s);
const KEY = "gala_admin_token";
let token = sessionStorage.getItem(KEY) || "";
let layoutData = null;
let allBookings = [];

function api(path, opts = {}) {
  opts.headers = Object.assign({}, opts.headers);
  if (token) opts.headers["X-Admin-Token"] = token;
  return fetch(path, opts).then(async (r) => {
    const data = await r.json().catch(() => ({}));
    if (!r.ok) {
      const err = new Error(data.error || "Request failed (" + r.status + ")");
      err.status = r.status;
      throw err;
    }
    return data;
  });
}

function post(path, body) {
  return api(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function esc(s) {
  return String(s ?? "").replace(/[<>&'"]/g, (c) =>
    ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", "'": "&apos;", '"': "&quot;" }[c]));
}

let toastTimer = null;
function toast(msg, isErr) {
  const t = $("#toast");
  t.textContent = msg;
  t.classList.toggle("error", !!isErr);
  t.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add("hidden"), 4000);
}

/* ---------- views ---------- */
function showList() {
  $("#loginCard").classList.add("hidden");
  $("#tablesCard").classList.remove("hidden");
  $("#listCard").classList.remove("hidden");
  $("#logoutBtn").hidden = false;
  $("#csvBtn").href = "/api/admin/export.csv?token=" + encodeURIComponent(token);
}

function showLogin(msg) {
  $("#tablesCard").classList.add("hidden");
  $("#listCard").classList.add("hidden");
  $("#loginCard").classList.remove("hidden");
  $("#logoutBtn").hidden = true;
  if (msg) {
    $("#loginErr").textContent = msg;
    $("#loginErr").classList.remove("hidden");
  }
}

/* ---------- login ---------- */
$("#loginForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("#loginErr").classList.add("hidden");
  try {
    const res = await post("/api/admin/login", { password: $("#fPass").value });
    token = res.token;
    sessionStorage.setItem(KEY, token);
    $("#fPass").value = "";
    showList();
    loadAll();
  } catch (err) {
    $("#loginErr").textContent = err.message;
    $("#loginErr").classList.remove("hidden");
  }
});

$("#logoutBtn").addEventListener("click", () => {
  token = "";
  sessionStorage.removeItem(KEY);
  showLogin();
});

/* ---------- data ---------- */
async function loadHeader() {
  const data = await api("/api/layout");
  layoutData = data;
  const ev = data.layout.event || {};
  $("#admMeta").textContent =
    (ev.title || "Dinner") + " — " + (ev.date || "") +
    (ev.time ? " · " + ev.time : "") +
    (ev.venue ? " · " + ev.venue : "") +
    (ev.organizer ? " · by " + ev.organizer : "");
  $("#bookedTxt").textContent = data.stats.booked;
  $("#totalTxt").textContent = data.stats.total;
  const pct = data.stats.total
    ? Math.round((data.stats.booked / data.stats.total) * 100) : 0;
  $("#capFill").style.width = Math.min(100, pct) + "%";
}

async function loadBookings() {
  const data = await api("/api/admin/bookings");
  const rows = data.bookings;
  allBookings = rows;
  renderTablesGrid();
  $("#countBadge").textContent =
    rows.filter((b) => b.status === "confirmed").length + " active";

  const tbody = $("#rows");
  if (!rows.length) {
    tbody.innerHTML = `<tr><td colspan="9" class="empty">No bookings yet — the plan is all green.</td></tr>`;
    return;
  }
  tbody.innerHTML = rows.map((b) => {
    const when = new Date(b.createdAt).toLocaleString();
    const cancelled = b.status === "cancelled";
    return `<tr class="${cancelled ? "cancelled" : ""}">
      <td class="ref">${esc(b.ref)}${cancelled ? '<span class="pill cancelled">cancelled</span>' : ""}</td>
      <td>${esc(b.name)}${b.notes ? `<br><span style="color:var(--muted);font-size:.76rem">${esc(b.notes)}</span>` : ""}</td>
      <td>${esc(b.phone)}</td>
      <td>${esc(b.email || "—")}</td>
      <td><b>${esc(b.tableId)}</b></td>
      <td>${b.seats.map((s) => s + 1).join(", ")}</td>
      <td>${b.partySize}</td>
      <td style="white-space:nowrap">${esc(when)} UTC</td>
      <td>${cancelled ? "" : `<button class="danger" data-ref="${esc(b.ref)}">Cancel</button>`}</td>
    </tr>`;
  }).join("");
}

$("#rows").addEventListener("click", async (e) => {
  const btn = e.target.closest("button.danger");
  if (!btn) return;
  const ref = btn.dataset.ref;
  if (!confirm("Cancel booking " + ref + "? The seats become free again.")) return;
  try {
    await post("/api/admin/cancel", { ref });
    toast("Booking " + ref + " cancelled.");
    loadAll();
  } catch (err) {
    toast(err.message, true);
  }
});

$("#refreshBtn").addEventListener("click", () => loadAll().catch((e) => toast(e.message, true)));

async function loadAll() {
  try {
    await Promise.all([loadHeader(), loadBookings()]);
  } catch (err) {
    if (err.status === 401) {
      sessionStorage.removeItem(KEY);
      token = "";
      showLogin("Session expired — log in again.");
    } else {
      toast(err.message, true);
    }
  }
}

/* ---------- boot ---------- */
(async function boot() {
  if (token) {
    showList();
    await loadAll();
  } else {
    showLogin();
    /* still show header stats on login page */
    try { await loadHeader(); } catch (_) { /* ignore */ }
  }
})();

/* ---------- table inspector ---------- */
function renderTablesGrid() {
  const grid = $("#tblGrid");
  if (!grid || !layoutData) return;
  const tables = layoutData.layout.tables || [];
  const takenMap = layoutData.taken || {};
  $("#tblBadge").textContent = tables.length;

  grid.innerHTML = tables.map((t) => {
    const taken = (takenMap[t.id] || []).length;
    const cls = taken === 0 ? "free" : (taken >= t.seats ? "full" : "partial");
    return `<button class="tbl-btn ${cls}" data-tid="${esc(t.id)}">
      <span class="tid-b">${esc(t.id)}</span>
      <span class="tstat">${taken} / ${t.seats} booked</span>
    </button>`;
  }).join("");
}

function openTableModal(tid) {
  if (!layoutData) return;
  const t = (layoutData.layout.tables || []).find((x) => x.id === tid);
  if (!t) return;
  const takenSet = new Set((layoutData.taken && layoutData.taken[tid]) || []);
  const st = layoutData.layout.tableStyle || {};
  const rTable = (st.diameter || 1.8) / 2;
  const rSeat = st.seatDistance || 1.28;
  const rChair = st.chairRadius || 0.2;

  $("#admTblTitle").textContent = "Table " + t.id;
  $("#admTblSub").textContent = `${takenSet.size} of ${t.seats} seats booked`;

  let s = `<circle class="dtable" cx="0" cy="0" r="${rTable.toFixed(3)}"/>`;
  s += `<text class="dtable-t" x="0" y="0.1">${esc(t.id)}</text>`;
  for (let i = 0; i < t.seats; i++) {
    const ang = (-Math.PI / 2) + (i * 2 * Math.PI) / t.seats;
    const cx = Math.cos(ang) * rSeat;
    const cy = Math.sin(ang) * rSeat;
    const isTaken = takenSet.has(i);
    s += `<circle class="dchair ${isTaken ? "taken" : "free"}" cx="${cx.toFixed(3)}" cy="${cy.toFixed(3)}" r="${rChair.toFixed(3)}"/>`;
    s += `<text class="seat-n ${isTaken ? "dim" : ""}" x="${cx.toFixed(3)}" y="${(cy + 0.065).toFixed(3)}">${i + 1}</text>`;
  }
  $("#admDetail").innerHTML = s;

  const list = allBookings.filter((b) => b.tableId === tid && b.status === "confirmed");
  const resEl = $("#admResList");
  if (!list.length) {
    resEl.innerHTML = `<p class="fine" style="margin:0">No active reservations at this table.</p>`;
  } else {
    resEl.innerHTML = list.map((b) => {
      const seatNums = (b.seats || []).map((n) => n + 1).join(", ");
      const count = (b.seats || []).length;
      return `<div class="adm-res-item">
        <div>
          <div class="r-name">${esc(b.name)}</div>
          <div class="r-meta">
            <span class="r-seats">${count} ${count === 1 ? "chair" : "chairs"}</span>
            (Seats ${esc(seatNums)}) · ${esc(b.phone)} · <code>${esc(b.ref)}</code>
          </div>
        </div>
        <button class="danger small" data-modal-cancel="${esc(b.ref)}">Cancel</button>
      </div>`;
    }).join("");
  }

  $("#tblModal").classList.remove("hidden");
}

$("#tblGrid").addEventListener("click", (e) => {
  const btn = e.target.closest(".tbl-btn");
  if (btn && btn.dataset.tid) openTableModal(btn.dataset.tid);
});

$("#admCloseModal").addEventListener("click", () => {
  $("#tblModal").classList.add("hidden");
});

$("#tblModal").addEventListener("click", (e) => {
  if (e.target.id === "tblModal") $("#tblModal").classList.add("hidden");
});

$("#admResList").addEventListener("click", async (e) => {
  const btn = e.target.closest("[data-modal-cancel]");
  if (!btn) return;
  const ref = btn.dataset.modalCancel;
  if (!confirm("Cancel booking " + ref + " and free its seats?")) return;
  btn.disabled = true;
  try {
    await post("/api/admin/cancel", { ref });
    toast("Cancelled " + ref);
    const title = $("#admTblTitle").textContent.replace("Table ", "");
    await loadAll();
    openTableModal(title);
  } catch (err) {
    toast(err.message, true);
    btn.disabled = false;
  }
});
