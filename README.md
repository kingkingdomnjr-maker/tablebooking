# StudySeat — Campus Table & Chair Booking Website

A mobile-first web application for booking outdoor study tables and chairs with individual QR codes, pre-booking (₹50 college fee + Transaction ID), live availability, overdue return alarms, and a Security Admin return-scanning portal.

## Quick Start

```bash
npm install
npm start
```

Open:
- **Student Website:** `http://localhost:3000`
- **Security / Admin Portal:** `http://localhost:3000/#admin`

Default Security Admin login (change in `.env`):
- **Username:** `security`
- **Password:** `CampusGuard@2026`

## Key Features Included

- **Inventory (9 QR Units):** 3 Tables (`T1–T3`) and 6 Chairs (`C1–C6`), each with its own unique QR code (`STUDYSEAT:TABLE:T1`, `STUDYSEAT:CHAIR:C1`, etc.).
- **Printable QR Sheet:** Sign in to **Security → QR Codes** to view and print all 9 real scannable QR stickers.
- **Operating Hours Enforced:** Booking/taking is strictly blocked from **7:45 PM until 7:00 AM**.
- **Per-Student Limit:** A student can hold at most **1 table and 5 chairs** at a time until returned to Security.
- **On-Time Booking:** Choose tables/chairs → check live availability → allocate specific IDs → fill student details → scan allocated QR codes with your phone camera to activate.
- **Pre-Booking:** Allowed **1 day (24 hrs) before up to 2 hours before** the required time. Shows the **₹50 college account details** and requires entering the **Transaction ID / UTR**. No QR scan is needed during pre-booking — scan later under **My Pass** when your booking time arrives (opens 15 min before start).
- **Overdue Return Alarm:** Live countdown timer on the student's phone triggers a repeating Web Audio alarm + vibration + browser notification + fullscreen alert modal when the return time is over.
- **Security Admin Portal:**
  - Single username & password login.
  - **Overdue / Not Returned** panel shown front and center with student phone number (one-tap `tel:` call), ID, name, department, year, and missing furniture IDs.
  - Dedicated **Scan Returned Table / Chair QR** portal that marks individual items returned and releases them immediately.
  - Verify ₹50 pre-booking Transaction IDs.
  - **Testing / Demo Clock Override** under **Settings** so you can test daytime bookings, 7:45 PM cutoff, pre-booking check-ins, and overdue alarms anytime.

## Configuration (`.env`)

Copy `.env.example` to `.env` to customize:
- `ADMIN_USERNAME` / `ADMIN_PASSWORD`
- `COLLEGE_ACCOUNT_NAME`, `COLLEGE_UPI_ID`, `COLLEGE_ACCOUNT_NO`, `COLLEGE_IFSC`, `COLLEGE_BANK_NAME`
- `PREBOOK_FEE_INR` (default `50`)
- `PORT` (default `3000`)

## Testing on a Phone Camera

Modern mobile browsers require **HTTPS** (or `localhost`) to grant camera access for QR scanning.
- On laptop/desktop Chrome: `http://localhost:3000` works directly with camera!
- On phones over the same Wi-Fi: deploy to a free HTTPS host (Render, Railway, Fly.io) or use a quick HTTPS tunnel (such as Cloudflare Tunnel / ngrok) so `getUserMedia` camera scanning works seamlessly on Android & iOS.
- Inside the scanner modal, there is also a manual QR / quick-chip fallback for testing on devices without a camera.

## Run Unit Tests

```bash
npm test
```
