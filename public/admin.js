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
    return `<div class="tbl-btn ${cls}" data-tid="${esc(t.id)}" role="button" tabindex="0" title="Click to inspect table ${esc(t.id)}">
      <button class="tbl-del" data-del="${esc(t.id)}" title="Remove table ${esc(t.id)}" aria-label="Remove table ${esc(t.id)}">&times;</button>
      <span class="tid-b">${esc(t.id)}</span>
      <span class="tstat">${taken} / ${t.seats} booked</span>
    </div>`;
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

/* ---------- Floor Plan PDF (print-to-PDF) ---------- */
$("#pdfBtn").addEventListener("click", () => {
  if (!layoutData) return;
  const L = layoutData.layout;
  const ev = L.event || {};
  const rm = L.room || { width: 32, height: 20 };
  const st = L.stage;
  const ts = L.tableStyle || {};
  const rTable = (ts.diameter || 1.8) / 2;
  const rSeat = ts.seatDistance || 1.28;
  const rChair = ts.chairRadius || 0.2;
  const takenMap = layoutData.taken || {};

  let svg = `<svg viewBox="-1 -1 ${rm.width + 2} ${rm.height + 2}" style="width:100%;max-height:82vh;display:block;margin:0 auto">`;
  svg += `<rect x="0" y="0" width="${rm.width}" height="${rm.height}" fill="#ffffff" stroke="#333" stroke-width="0.1"/>`;
  if (st) {
    svg += `<rect x="${st.x}" y="${st.y}" width="${st.width}" height="${st.height}" fill="#f1f5f9" stroke="#475569" stroke-width="0.08" stroke-dasharray="0.4 0.25"/>`;
    svg += `<text x="${st.x + st.width / 2}" y="${st.y + st.height / 2 + 0.25}" font-size="0.8" font-weight="700" fill="#334155" text-anchor="middle">${esc(st.label || "STAGE")}</text>`;
  }
  for (const t of L.tables || []) {
    const taken = new Set(takenMap[t.id] || []);
    const free = t.seats - taken.size;
    const stroke = free === 0 ? "#dc2626" : (free < t.seats ? "#d97706" : "#16a34a");
    svg += `<g transform="translate(${t.x},${t.y})">`;
    for (let i = 0; i < t.seats; i++) {
      const ang = (-Math.PI / 2) + (i * 2 * Math.PI) / t.seats;
      const cx = Math.cos(ang) * rSeat;
      const cy = Math.sin(ang) * rSeat;
      const fill = taken.has(i) ? "#ef4444" : "#22c55e";
      svg += `<circle cx="${cx.toFixed(3)}" cy="${cy.toFixed(3)}" r="${rChair}" fill="${fill}" stroke="#111" stroke-width="0.03"/>`;
    }
    svg += `<circle cx="0" cy="0" r="${rTable}" fill="#ffffff" stroke="${stroke}" stroke-width="0.1"/>`;
    svg += `<text x="0" y="0.08" font-size="0.52" font-weight="700" fill="#111" text-anchor="middle">${esc(t.id)}</text>`;
    svg += `<text x="0" y="0.48" font-size="0.3" fill="#475569" text-anchor="middle">${free}/${t.seats} free</text>`;
    svg += `</g>`;
  }
  svg += `</svg>`;

  const w = window.open("", "_blank");
  if (!w) { toast("Please allow popups to generate the PDF.", true); return; }
  w.document.write(`<!doctype html><html><head><title>${esc(ev.title || "Floor Plan")}</title>
    <style>
      body{font-family:system-ui,sans-serif;margin:18px;color:#111}
      h1{margin:0 0 4px;font-size:18px}
      .meta{color:#475569;font-size:13px;margin-bottom:10px}
      .leg{display:flex;gap:16px;font-size:12px;margin-bottom:8px}
      .dot{display:inline-block;width:10px;height:10px;border-radius:50%;margin-right:4px}
      @media print{@page{size:landscape;margin:10mm}}
    </style></head><body>
    <h1>${esc(ev.title || "Gala Dinner")} — Floor Plan (${layoutData.stats.booked}/${layoutData.stats.total} booked)</h1>
    <div class="meta">${esc(ev.date || "")} · ${esc(ev.time || "")} · ${esc(ev.venue || "")} · Organized by ${esc(ev.organizer || "")}</div>
    <div class="leg">
      <span><i class="dot" style="background:#22c55e"></i>Available seat</span>
      <span><i class="dot" style="background:#ef4444"></i>Booked seat</span>
    </div>
    ${svg}
    <script>window.onload=()=>setTimeout(()=>window.print(),250);</script>
    </body></html>`);
  w.document.close();
});

/* ---------- Add / Remove Table ---------- */
$("#addTblBtn").addEventListener("click", async () => {
  const nextNum = (layoutData?.layout?.tables?.length || 0) + 1;
  const id = prompt("New table ID (e.g. T" + nextNum + "):", "T" + nextNum);
  if (!id) return;
  const x = prompt("X position in meters (room width is " + (layoutData?.layout?.room?.width || 31.65) + "m):", "15");
  if (x === null) return;
  const y = prompt("Y position in meters (room height is " + (layoutData?.layout?.room?.height || 20.42) + "m):", "10");
  if (y === null) return;
  const seats = prompt("Number of seats:", "12");
  if (seats === null) return;
  try {
    await post("/api/admin/table/add", { id: id.trim(), x: parseFloat(x), y: parseFloat(y), seats: parseInt(seats, 10) });
    toast("Added table " + id.trim());
    await loadAll();
  } catch (err) {
    toast(err.message, true);
  }
});

$("#admRemoveTbl").addEventListener("click", async () => {
  const tid = $("#admTblTitle").textContent.replace("Table ", "").trim();
  if (!tid) return;
  if (!confirm("Remove table " + tid + " from the floor plan?")) return;
  try {
    await post("/api/admin/table/remove", { id: tid });
    $("#tblModal").classList.add("hidden");
    toast("Removed table " + tid);
    await loadAll();
  } catch (err) {
    toast(err.message, true);
  }
});
