/* Gala Dinner — floor plan + seat picking + booking */
"use strict";

const $ = (s) => document.querySelector(s);

/* ---------------- state ---------------- */
let layout = null;          // from server
let takenSets = {};         // tableId -> Set(seatIndex)
let stats = null;           // {booked,total,bookings}
let selectedTable = null;   // tableId
let picked = new Set();     // seat indexes picked in modal
let submitting = false;
let lastResult = null;      // last successful booking (for .ics)

const plan = $("#plan");
const modal = $("#modal");
const detail = $("#detail");

/* viewBox in meters */
let view = { x: 0, y: 0, w: 10, h: 10 };

/* ---------------- utils ---------------- */
function api(path, opts) {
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

let toastTimer = null;
function toast(msg, isErr) {
  const t = $("#toast");
  t.textContent = msg;
  t.classList.toggle("error", !!isErr);
  t.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add("hidden"), 4200);
}

function tableById(id) {
  return layout.tables.find((t) => t.id === id);
}

function takenOf(id) {
  return takenSets[id] || new Set();
}

function freeCount(t) {
  return t.seats - takenOf(t.id).size;
}

function statusOf(t) {
  const f = freeCount(t);
  if (f <= 0) return "full";
  if (f >= t.seats) return "free";
  return "partial";
}

/* seat position around a table: seat 0 at top, clockwise */
function seatPos(t, i, radius) {
  const ang = (-90 + (i * 360) / t.seats) * (Math.PI / 180);
  return [t.x + radius * Math.cos(ang), t.y + radius * Math.sin(ang)];
}

function fmtDateLong(dateStr, timeStr) {
  try {
    const d = new Date(dateStr + "T12:00:00");
    const day = d.toLocaleDateString("en-GB", {
      weekday: "long", day: "numeric", month: "long", year: "numeric",
    });
    return timeStr ? day + " · " + timeStr : day;
  } catch (_) {
    return dateStr + (timeStr ? " · " + timeStr : "");
  }
}

/* ---------------- header ---------------- */
function renderHeader() {
  const ev = layout.event || {};
  $("#eventTitle").textContent = ev.title || "Dinner Reservation";
  document.title = (ev.title || "Dinner") + " — Seat Reservation";
  $("#eventMeta").textContent = fmtDateLong(ev.date, ev.time) +
    (ev.venue ? "  ·  " + ev.venue : "");

  const booked = stats ? stats.booked : 0;
  const total = stats ? stats.total : 0;
  $("#bookedTxt").textContent = booked;
  $("#totalTxt").textContent = total;
  const pct = total ? Math.round((booked / total) * 100) : 0;
  $("#capFill").style.width = Math.min(100, pct) + "%";
}

/* ---------------- floor plan ---------------- */
function fitView() {
  const p = 1.6;
  view = {
    x: -p, y: -p,
    w: layout.room.width + 2 * p,
    h: layout.room.height + 2 * p,
  };
  applyView();
}

function applyView() {
  plan.setAttribute("viewBox",
    `${view.x.toFixed(3)} ${view.y.toFixed(3)} ${view.w.toFixed(3)} ${view.h.toFixed(3)}`);
}

function clampView() {
  const minW = layout.room.width / 7;
  const maxW = layout.room.width * 2.2;
  if (view.w < minW) scaleView(minW / view.w);
  if (view.w > maxW) scaleView(maxW / view.w);
}

function scaleView(k) {
  const cx = view.x + view.w / 2;
  const cy = view.y + view.h / 2;
  view.w *= k;
  view.h *= k;
  view.x = cx - view.w / 2;
  view.y = cy - view.h / 2;
}

function zoomAt(factor, sx, sy) {
  const minW = layout.room.width / 7;
  const maxW = layout.room.width * 2.2;
  let nw = view.w * factor;
  nw = Math.max(minW, Math.min(maxW, nw));
  const k = nw / view.w;
  view.x = sx - (sx - view.x) * k;
  view.y = sy - (sy - view.y) * k;
  view.w *= k;
  view.h *= k;
  applyView();
}

function clientToSvg(cx, cy) {
  const pt = plan.createSVGPoint();
  pt.x = cx; pt.y = cy;
  const m = plan.getScreenCTM();
  if (!m) return { x: 0, y: 0 };
  const p = pt.matrixTransform(m.inverse());
  return { x: p.x, y: p.y };
}

function renderPlan() {
  const st = layout.tableStyle || {};
  const tableR = (st.diameter || 1.8) / 2;
  const seatR = st.seatDistance || 1.28;
  const chairR = st.chairRadius || 0.2;

  let s = "";
  /* room */
  s += `<rect class="room" x="0" y="0" width="${layout.room.width}" height="${layout.room.height}" rx="0.25"/>`;

  /* stage */
  const g = layout.stage;
  if (g) {
    s += `<rect class="stage" x="${g.x}" y="${g.y}" width="${g.width}" height="${g.height}" rx="0.15"/>`;
    s += `<text class="stage-t" x="${g.x + g.width / 2}" y="${g.y + g.height / 2 + 0.22}">${escapeXml(g.label || "STAGE")}</text>`;
  }

  /* tables */
  for (const t of layout.tables) {
    const stt = statusOf(t);
    const sel = selectedTable === t.id ? " sel" : "";
    const free = freeCount(t);
    s += `<g class="tbl ${stt}${sel}" data-id="${t.id}" role="button" tabindex="0" aria-label="Table ${t.id}, ${free} of ${t.seats} seats free">`;
    s += `<circle class="hit" cx="${t.x}" cy="${t.y}" r="${seatR + chairR + 0.35}"/>`;
    s += `<circle class="top" cx="${t.x}" cy="${t.y}" r="${tableR}"/>`;
    for (let i = 0; i < t.seats; i++) {
      const [cx, cy] = seatPos(t, i, seatR);
      const cls = takenOf(t.id).has(i) ? "taken" : "free";
      s += `<circle class="chair ${cls}" cx="${cx.toFixed(3)}" cy="${cy.toFixed(3)}" r="${chairR}"/>`;
    }
    s += `<text class="tid" x="${t.x}" y="${t.y - 0.05}">${t.id}</text>`;
    s += `<text class="tfree" x="${t.x}" y="${t.y + 0.45}">${free}/${t.seats}</text>`;
    s += `</g>`;
  }

  plan.innerHTML = s;
}

function escapeXml(s) {
  return String(s).replace(/[<>&'"]/g, (c) =>
    ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", "'": "&apos;", '"': "&quot;" }[c]));
}

/* ---------------- zoom / pan / pinch ---------------- */
function setupPlanInteraction() {
  const pointers = new Map();
  let lastMid = null;
  let lastDist = 0;
  let dragged = false;
  let downPt = null;

  plan.addEventListener("wheel", (e) => {
    e.preventDefault();
    const p = clientToSvg(e.clientX, e.clientY);
    zoomAt(e.deltaY > 0 ? 1.13 : 1 / 1.13, p.x, p.y);
  }, { passive: false });

  plan.addEventListener("pointerdown", (e) => {
    /* No pointer capture on press: capturing would retarget the click that
       follows a plain tap away from the table the user pressed. Capture is
       only taken once the user actually starts dragging. */
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 1) {
      downPt = { x: e.clientX, y: e.clientY };
      dragged = false;
    }
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      lastDist = Math.hypot(a.x - b.x, a.y - b.y);
      lastMid = clientToSvg((a.x + b.x) / 2, (a.y + b.y) / 2);
    }
  });

  plan.addEventListener("pointermove", (e) => {
    if (!pointers.has(e.pointerId)) return;
    const prev = pointers.get(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (pointers.size === 1) {
      /* Start panning only after a real drag (4px) — a plain tap must keep
         its original click target so table selection works. */
      if (!dragged && downPt &&
          Math.hypot(e.clientX - downPt.x, e.clientY - downPt.y) > 4) {
        dragged = true;
        try { plan.setPointerCapture(e.pointerId); } catch (_) {}
        plan.classList.add("dragging");
      }
      if (dragged) {
        const a = clientToSvg(prev.x, prev.y);
        const b = clientToSvg(e.clientX, e.clientY);
        view.x -= (b.x - a.x);
        view.y -= (b.y - a.y);
        applyView();
      }
    } else if (pointers.size === 2) {
      if (!dragged) {
        dragged = true;
        try { plan.setPointerCapture(e.pointerId); } catch (_) {}
        plan.classList.add("dragging");
      }
      const [a, b] = [...pointers.values()];
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      const mid = clientToSvg((a.x + b.x) / 2, (a.y + b.y) / 2);
      /* pan with midpoint */
      view.x -= (mid.x - lastMid.x);
      view.y -= (mid.y - lastMid.y);
      /* pinch zoom */
      if (lastDist > 0) zoomAt(lastDist / dist, mid.x, mid.y);
      lastDist = dist;
      lastMid = mid;
      applyView();
    }
  });

  function up(e) {
    const px = e.clientX, py = e.clientY;
    pointers.delete(e.pointerId);
    if (pointers.size === 0) {
      plan.classList.remove("dragging");
      /* Plain tap on pointerup: open the table under the cursor right away.
         (pointercancel never opens — the browser took the gesture over.) */
      if (e.type === "pointerup" && !dragged && downPt &&
          Math.hypot(px - downPt.x, py - downPt.y) <= 6) {
        const el = document.elementFromPoint(px, py);
        const g = el && el.closest ? el.closest("g.tbl") : null;
        if (g && g.dataset.id) openTable(g.dataset.id);
      }
      downPt = null;
      /* dragged stays true until the next pointerdown, so the synthetic
         click that follows a drag can never open a table by accident. */
    } else if (pointers.size === 1) {
      const [a] = [...pointers.values()];
      lastMid = clientToSvg(a.x, a.y);
      lastDist = 0;
    }
  }
  plan.addEventListener("pointerup", up);
  plan.addEventListener("pointercancel", up);

  plan.addEventListener("click", (e) => {
    if (dragged) return;
    /* Resolve by screen position: depending on pointer capture / retargeting,
       e.target may be the <svg> itself instead of the table that was hit. */
    let el = e.target;
    try {
      const hit = document.elementFromPoint(e.clientX, e.clientY);
      if (hit) el = hit;
    } catch (_) { /* ignore */ }
    const g = el && el.closest ? el.closest("g.tbl") : null;
    if (!g || !g.dataset.id) return;
    openTable(g.dataset.id);
  });

  plan.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    const g = e.target.closest("g.tbl");
    if (!g) return;
    e.preventDefault();
    openTable(g.dataset.id);
  });

  $("#zin").onclick = () => zoomAt(1 / 1.4,
    view.x + view.w / 2, view.y + view.h / 2);
  $("#zout").onclick = () => zoomAt(1.4,
    view.x + view.w / 2, view.y + view.h / 2);
  $("#zfit").onclick = fitView;
}

/* ---------------- modal / seat picking ---------------- */
function openTable(id) {
  const t = tableById(id);
  if (!t) return;
  /* already open on this table (pointerup + click may both fire) */
  if (selectedTable === id && !modal.classList.contains("hidden")) return;
  if (freeCount(t) <= 0) {
    toast("Table " + id + " is fully booked — pick another one.", true);
    return;
  }
  selectedTable = id;
  picked = new Set();
  renderPlan();

  $("#tableTitle").textContent = "Table " + id;
  $("#tableSub").textContent =
    `${t.seats} seats · ${freeCount(t)} free · pick exactly the seats you need.`;
  $("#pickView").classList.remove("hidden");
  $("#successView").classList.add("hidden");
  $("#formErr").classList.add("hidden");
  $("#bookForm").reset();
  updateSubmit();

  renderDetail();
  modal.classList.remove("hidden");
  document.body.style.overflow = "hidden";
  setTimeout(() => $("#fName").focus(), 60);
}

function closeModal() {
  modal.classList.add("hidden");
  document.body.style.overflow = "";
  selectedTable = null;
  picked = new Set();
  renderPlan();
}

function renderDetail() {
  const t = tableById(selectedTable);
  if (!t) return;
  const st = layout.tableStyle || {};
  const seatR = st.seatDistance || 1.28;
  const chairR = 0.30;
  const taken = takenOf(t.id);

  let s = `<circle class="dtable" cx="0" cy="0" r="${(st.diameter || 1.8) / 2}"/>`;
  s += `<text class="dtable-t" x="0" y="0.12">${t.id}</text>`;

  for (let i = 0; i < t.seats; i++) {
    const ang = (-90 + (i * 360) / t.seats) * (Math.PI / 180);
    const cx = seatR * Math.cos(ang);
    const cy = seatR * Math.sin(ang);
    const isTaken = taken.has(i);
    const isPicked = picked.has(i);
    const cls = isTaken ? "taken" : isPicked ? "picked" : "free";
    s += `<circle class="dchair ${cls}" data-seat="${i}" cx="${cx.toFixed(3)}" cy="${cy.toFixed(3)}" r="${chairR}"><title>Seat ${i + 1}${isTaken ? " — taken" : ""}</title></circle>`;
    const nCls = isTaken ? "dim" : isPicked ? "on-gold" : "";
    s += `<text class="seat-n ${nCls}" x="${cx.toFixed(3)}" y="${(cy + 0.065).toFixed(3)}">${i + 1}</text>`;
  }
  detail.innerHTML = s;

  const freeLeft = freeCount(t) - picked.size;
  $("#selCount").textContent = picked.size === 0
    ? `Tap the chairs you want · ${freeCount(t)} free`
    : `${picked.size} seat${picked.size > 1 ? "s" : ""} selected · ${freeLeft} still free`;
  updateSubmit();
}

detail.addEventListener("click", (e) => {
  const c = e.target.closest(".dchair");
  if (!c || c.classList.contains("taken")) return;
  const i = Number(c.dataset.seat);
  if (picked.has(i)) picked.delete(i);
  else picked.add(i);
  renderDetail();
});

function updateSubmit() {
  const name = $("#fName").value.trim();
  const phone = $("#fPhone").value.trim();
  const ok = picked.size > 0 &&
    name.length >= 2 &&
    phone.replace(/\D/g, "").length >= 7 &&
    !submitting;
  $("#submitBtn").disabled = !ok;
}

["#fName", "#fPhone"].forEach((sel) =>
  $(sel).addEventListener("input", updateSubmit));

/* ---------------- booking submit ---------------- */
$("#bookForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (submitting) return;
  const errBox = $("#formErr");
  errBox.classList.add("hidden");

  const t = tableById(selectedTable);
  if (!t) return;
  if (picked.size === 0) {
    errBox.textContent = "Pick at least one seat first.";
    errBox.classList.remove("hidden");
    return;
  }

  submitting = true;
  const btn = $("#submitBtn");
  const oldLabel = btn.textContent;
  btn.textContent = "Reserving…";
  updateSubmit();

  try {
    const res = await post("/api/book", {
      tableId: t.id,
      seats: [...picked].sort((a, b) => a - b),
      name: $("#fName").value,
      phone: $("#fPhone").value,
      email: $("#fEmail").value,
      notes: $("#fNotes").value,
    });
    /* update local state */
    const set = takenOf(t.id);
    res.seats.forEach((s) => set.add(s));
    takenSets[t.id] = set;
    stats.booked += res.seats.length;
    stats.bookings += 1;
    lastResult = res;
    renderHeader();
    renderPlan();
    showSuccess(res);
  } catch (err) {
    if (err.status === 409) {
      /* someone took our seats — refresh from server */
      errBox.textContent = err.message;
      errBox.classList.remove("hidden");
      await refreshLayout(true);
      picked = new Set([...picked].filter((i) => !takenOf(t.id).has(i)));
      renderDetail();
      renderPlan();
    } else {
      toast(err.message, true);
    }
  } finally {
    submitting = false;
    btn.textContent = oldLabel;
    updateSubmit();
  }
});

function showSuccess(res) {
  const ev = layout.event || {};
  $("#sucTable").textContent = "Table " + res.tableId;
  $("#sucRef").textContent = res.ref;
  $("#sucName").textContent = res.name;
  $("#sucTable2").textContent = res.tableId;
  $("#sucSeats").textContent =
    res.seats.map((s) => s + 1).join(", ");
  $("#sucParty").textContent = res.partySize +
    (res.partySize > 1 ? " guests" : " guest");
  $("#sucWhen").textContent = fmtDateLong(ev.date, ev.time);
  $("#sucWhere").textContent = ev.venue || "—";

  $("#pickView").classList.add("hidden");
  $("#successView").classList.remove("hidden");
  toast("Table " + res.tableId + " reserved — reference " + res.ref);
}

/* ---------------- .ics calendar file ---------------- */
function pad(n) { return String(n).padStart(2, "0"); }

function icsStamp(d) {
  return d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) +
    "T" + pad(d.getHours()) + pad(d.getMinutes()) + "00";
}

$("#icsBtn").addEventListener("click", () => {
  if (!lastResult) return;
  const ev = layout.event || {};
  const start = new Date((ev.date || "2027-01-05") + "T" + (ev.time || "19:30") + ":00");
  const end = new Date(start.getTime() + 3 * 3600 * 1000);
  const desc =
    `Reservation ${lastResult.ref} — Table ${lastResult.tableId}, ` +
    `seats ${lastResult.seats.map((s) => s + 1).join(", ")}, ` +
    `party of ${lastResult.partySize}. Guest: ${lastResult.name}.`;

  const ics = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//GalaDinner//Reservation//EN",
    "BEGIN:VEVENT",
    "UID:" + lastResult.ref + "@gala-dinner",
    "DTSTAMP:" + icsStamp(new Date()),
    "DTSTART:" + icsStamp(start),
    "DTEND:" + icsStamp(end),
    "SUMMARY:" + (ev.title || "Dinner") + " — Table " + lastResult.tableId,
    "DESCRIPTION:" + desc.replace(/[,;]/g, "\\$&"),
    "LOCATION:" + (ev.venue || "").replace(/,/g, "\\,"),
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");

  const blob = new Blob([ics], { type: "text/calendar;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "dinner-" + lastResult.ref + ".ics";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
});

$("#doneBtn").addEventListener("click", closeModal);
$("#closeModal").addEventListener("click", closeModal);
modal.addEventListener("click", (e) => { if (e.target === modal) closeModal(); });
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !modal.classList.contains("hidden")) closeModal();
});

/* ---------------- refresh ---------------- */
async function refreshLayout(silent) {
  try {
    const data = await api("/api/layout");
    layout = data.layout;
    stats = data.stats;
    takenSets = {};
    for (const [k, arr] of Object.entries(data.taken || {})) {
      takenSets[k] = new Set(arr);
    }
    renderHeader();
    renderPlan();
    if (!silent) toast("Floor plan updated.");
  } catch (e) {
    if (!silent) toast("Could not refresh: " + e.message, true);
  }
}

/* ---------------- boot ---------------- */
async function init() {
  try {
    const data = await api("/api/layout");
    layout = data.layout;
    stats = data.stats;
    takenSets = {};
    for (const [k, arr] of Object.entries(data.taken || {})) {
      takenSets[k] = new Set(arr);
    }
    $("#planLoading").classList.add("hidden");
    fitView();
    renderPlan();
    renderHeader();
    setupPlanInteraction();
    /* keep fresh if another guest books while page open */
    setInterval(() => {
      if (modal.classList.contains("hidden")) refreshLayout(true);
    }, 30000);
  } catch (e) {
    $("#planLoading").textContent =
      "Could not load the floor plan — is the server running? (" + e.message + ")";
  }
}

init();
