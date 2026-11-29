# Payment window: what changes for the admin team

From launch, an unpaid booking holds its units only for a limited time. This
page is for the people who review receipts and manage bookings in the admin
panel. The technical design is in
[booking-lifecycle-and-payment-window.md](booking-lifecycle-and-payment-window.md).

## The rule in one paragraph

A new booking is due at **the end of the 5th day after it was placed, Dhaka
time** (booked 27 Nov at 15:00 → pay by 2 Dec, 11:59 PM). Until then its units
are held for the investor and nobody else can book them. If no receipt arrives
by the deadline, the booking is **cancelled automatically** ("Expired"), its
units are released, and the investor is told by SMS, email and push. A booking
whose **receipt is under review never expires**: it keeps its units until
someone confirms or rejects the receipt.

## What investors are told

| When | Message |
|---|---|
| Booking placed | "Pay and submit the receipt by 2 Dec, 11:59 PM" (the real date) |
| 10:00 two days before the deadline | Reminder |
| 10:00 on the last day | Reminder |
| Deadline passed, no receipt | "Booking #X was not paid by … and has been cancelled. Its units are released. If you have already paid, write to info@digigramventures.com." |
| At launch, once | Investors with an unpaid booking from before launch: "Your booking now has a payment deadline" (at least the end of launch day + 2) |

## Your daily routine

1. **Open the dashboard.** The **Payment window** panel shows:
   - **Receipts waiting over 48 h**: review these first. Each one holds units
     that other investors cannot book.
   - **Deadline within 24 h**: bookings about to expire, no receipt yet.
   - **Past deadline, not cancelled yet**: the system cancels these within
     about 10 minutes; they no longer hold units.
2. **Review every receipt within 48 hours.** Confirm payment, or Deny with a
   reason.
3. Use the **bookings list filter "Payment deadline"** (Expiring in 24 h,
   Expired, Receipt under review, Receipt waiting over 48 h) to work through
   them. Under each payment status the list shows "Pay by …" or "Waiting …".

## Situations and what to do

| Situation | What to do |
|---|---|
| Receipt looks right | **Confirm payment** as before |
| Money came in outside the app (bank, cash, cheque) and the investor sent no receipt | **Record payment** on the booking page: attach the receipt and fill in the payment, and the booking is confirmed in one step (it no longer needs Upload, then Confirm) |
| Receipt is wrong or unreadable | **Deny** with a reason. The investor then has until the later of the original deadline and **48 hours after the rejection** to send a new one. The units stay held meanwhile |
| Investor asks for more time (before the deadline) | Booking page → Payment → **Move deadline**. Pick the new day (at most 60 days ahead) and give a reason; it is kept in the booking's history |
| Deadline already passed, booking not yet cancelled | **Move deadline** still works, but only if the units are still free. If someone else booked them, the system says so and refuses |
| Booking already expired (shows "Expired: not paid in time") | It **cannot be reinstated**. If the investor has paid, place a **new booking** for them (New booking page) and confirm it with their receipt |
| Investor uploads a receipt after the deadline | The app refuses it ("This booking expired on …"). Same as above: move the deadline first if the units are free, or make a new booking |
| Cash or cheque collection **failed** | Press **Failed** under Collection as before. The booking goes back to *awaiting payment* with at least 48 hours to pay |
| Cancel a booking by hand | As before. A booking with a line that has matured, been paid out or rolled over can no longer be cancelled |
| Investment matured | **Mark ready for withdrawal** with the actual profit (only on an Active investment). It becomes *Payout due* |
| Payout sent to the investor | **Mark paid out** on the payout-due investment: date, amount and bank reference. It becomes *Paid out* and leaves the payout queue |

## Numbers that look different

- **"Units left"** and a partner's **room** are smaller everywhere (app,
  website, admin): unpaid bookings within their window now count, not only
  paid ones. This is intended, and it is what stops two investors paying for
  the same units.
- The **per-investor limit** counts unpaid bookings too, so an investor can no
  longer pass it with several unpaid bookings.
- In booking **history**, automatic expiries show **System** as the actor.

## What the investor sees in the app

- The booking notice and reminders carry the deadline. The app screens do not
  show a countdown yet (that needs an app release).
- An expired booking shows as **Cancelled** when opened, and leaves the
  Portfolio list like any cancelled booking.

## Who to ask

Anything that looks wrong (a booking expired that had a receipt, units that do
not add up): note the booking number and tell the developer. Every automatic
change is in the booking's history with the time and "System".
