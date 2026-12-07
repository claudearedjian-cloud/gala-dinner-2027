# 🍽 Gala Dinner — Seat Reservation App

Interactive online reservations for the dinner on **5 January 2027**.
Guests see the restaurant's 2D floor plan (round tables, 180 cm, 10–12 chairs each),
pick their exact seats, and leave their details. Staff manage everything from a
password-protected dashboard.

## Quick start

```bash
cd dinner-reservation
python3 server.py            # serves on http://localhost:3000
```

- **Guests:** http://localhost:3000/
- **Staff:**  http://localhost:3000/admin  — default password `admin123`

No dependencies — Python 3 standard library only. Data lives in
`data/reservations.db` (SQLite; back up = copy that file).

### Run on your own PC (Windows)

1. **Download & extract** this project (`dinner-reservation.zip`) —
   right-click → *Extract All*. Don't run it from inside the zip.
2. **Install Python 3** from <https://www.python.org/downloads/> —
   run the installer and **tick "Add python.exe to PATH"** → *Install Now*.
3. **Open a terminal in the extracted folder** — click the folder's address
   bar in Explorer, type `cmd` and press Enter.
4. Start the server:
   ```
   python server.py
   ```
   (If it says `'python' is not recognized`, try `py server.py`.)
5. Wait for `Dinner reservation server on http://0.0.0.0:3000`, then open
   <http://localhost:3000> — staff area at <http://localhost:3000/admin>.
6. If Windows asks to allow Python through the firewall → **Allow** (needed
   only if other devices on your Wi-Fi should open it too).

**Stop:** close the terminal window. **Start again later:** same command.
**Reset all bookings:** delete `data\reservations.db`.

Mac/Linux: `python3 server.py` (same rules).

## How it works

| Piece | File | Notes |
|---|---|---|
| Layout & config | `layout.json` | room size, stage, table positions, seats per table, event info, staff password |
| Server | `server.py` | REST API + static files + SQLite booking store |
| Guest UI | `public/index.html`, `public/app.js` | floor plan, seat picker, booking form, .ics download |
| Staff UI | `public/admin.html`, `public/admin.js` | list, cancel, CSV export |

**Guest flow:** tap a table → zoomed view of its chairs → tap the exact seats →
enter name / phone / (optional) email & notes → confirm → reference code
(`DN-XXXXXXXX`) + "add to calendar" file.

**Safety:** seat claims are made inside a single SQLite `BEGIN IMMEDIATE`
transaction with a unique constraint per seat, so two guests can never take the
same chair — the loser gets a clear "just taken" message and a refreshed plan.

## Editing the layout (`layout.json`)

All coordinates are in **meters**, origin = top-left corner of the room.

```jsonc
"event":  { "title": "Gala Dinner", "date": "2027-01-05", "time": "19:30",
            "venue": "Byblos Palace Restaurant",
            "organizer": "Armenian Community Center – Jbeil" },
"room":   { "width": 40, "height": 20 },              // hall dimensions (meters)
"stage":  { "x": 15, "y": 1.5, "width": 10, "height": 3.5, "label": "STAGE" },
"tableStyle": { "diameter": 1.8, "seatDistance": 1.28, "chairRadius": 0.2 },
"adminPassword": "admin123",                          // CHANGE THIS
"tables": [
  { "id": "T1", "x": 3.2, "y": 8.6, "seats": 12 }     // add/move tables here
]
```

- **Add tables:** append objects to `tables` — capacity counter updates itself.
- **Different seat counts:** set `"seats": 10` on any table.
- Changes take effect on the next page refresh (no restart needed).
- Current layout: **40 × 20 m hall**, stage top-centre (10 × 3.5 m),
  **26 tables in 3 rows of 9 / 9 / 8** at 4.2 m spacing, 12 seats each = 312 seats.
  The capacity counter updates itself whenever tables are added.

## API (for later integrations)

| Method | Route | Body / notes |
|---|---|---|
| GET | `/api/layout` | layout + taken seats + stats |
| POST | `/api/book` | `{tableId, seats:[0..n], name, phone, email?, notes?}` → `{ref, …}` |
| POST | `/api/admin/login` | `{password}` → `{token}` (send as `X-Admin-Token`) |
| GET | `/api/admin/bookings` | all bookings incl. cancelled |
| POST | `/api/admin/cancel` | `{ref}` — frees the seats |
| GET | `/api/admin/export.csv` | CSV download |

## Roadmap (phase 2)

1. **Payments** — insert a payment step between seat-pick and confirmation
   (local gateways: Whish / OMT / bank transfer; or Stripe where available).
   The `/api/book` flow already has a clean place to hang a `paymentStatus`.
2. **Email / SMS confirmations & reminders** (Twilio, Unipile, local SMS gateways).
3. **Google Sheets sync** — push every booking to a Sheet in your Drive for
   the events team (the Google Drive app is already connected here).
4. **QR check-in** on the night; scan = mark seat occupied.
5. **Time slots / multiple seatings**, waitlist, held seats (10-min checkout hold).
6. Rate limiting + CAPTCHA before going fully public.

## Notes

- **Capacity decision (Nov 2026):** stay at **3 rows** — the ceiling is about
  324 seats (27 tables × 12). Reaching 400 would require a 4th row plus stage
  changes, deferred for now.
- The staff password is stored in `layout.json` — change it before launch.
- Bookings are per-table: a party larger than one table books twice (by design).
- The dinner date/time shown to guests comes from `layout.event`.
