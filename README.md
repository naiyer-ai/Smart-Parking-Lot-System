# Smart parking | Node.js low-level design

One urban facility, multiple floors and concurrent gates. Each gate calls the same Express 5 service. PostgreSQL owns the session history and the current inventory. Node.js 24 runs the application and tests.

## Start locally

Install Node.js 24 and PostgreSQL 16+ with psql. Use a fresh database owned by your local role. Adjust the connection URL if your server requires credentials.

```sh
npm ci
createdb parking
export DATABASE_URL=postgresql://localhost/parking
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f schema.sql -f demo.sql
TEST_DATABASE_URL="$DATABASE_URL" npm test
npm start
```

The integration test creates and removes an isolated schema. Without TEST_DATABASE_URL only the billing test runs. The demo has four spaces across two floors.

## Gate and display contracts

Open the live stream in a separate terminal with `curl -N http://localhost:3000/events`. Run these commands in order, replacing TICKET_UUID with the id returned by check-in.

```sh
curl http://localhost:3000/availability
curl -X POST http://localhost:3000/tickets -H 'Content-Type: application/json' \
  -d '{"plate":"KA01AB1234","kind":"CAR"}'
curl -X POST http://localhost:3000/tickets/TICKET_UUID/exit
```

Check-in returns 201 with the ticket UUID, timestamp, rate and nested spot including floor and label. Exit returns 200 with the saved ticket, exit time and fee_paise as a decimal string for bigint safety. The display receives arrays of floor_no, capacity, total and free. Replace the entire display state on each event.

| HTTP | Gate behavior |
|---|---|
| 400 | Correct malformed ID, plate or vehicle kind |
| 404 | Check ticket ID |
| 409 | Check for active vehicle, type mismatch or full compatible inventory |
| 503 | Retry busy allocations with jitter or investigate clock errors |

## Components and data flow

```text
Gate → Express routes → transaction(pool, operation) → enter / leave → PostgreSQL
                                                            ↓
                                                    fee(start,end,rate)
Commit → broadcast → availability view → Server-Sent Events → display
```

- **server.js** owns HTTP, connection pooling and the live display stream. The stream is one-way, so a browser can use EventSource directly.
- **parking.js** owns allocation, time billing and transaction boundaries. All queries in a transaction share one checked-out pg client. Exceptions roll back changes and the client returns to the pool.
- **schema.sql** defines tariff 1—many vehicle, vehicle 1—many ticket and spot 1—many ticket. A spot is identified by ID with a unique label per floor. Floors need only a number here. An open ticket has no exit timestamp. Two partial unique indexes enforce at most one open ticket per plate and per spot.
- **demo.sql** sets the example business rules. Rates are integer paise per started hour with a one-hour minimum.

| Kind | Eligible capacity in order | INR/hour |
|---|---|---:|
| MOTORCYCLE | 1 small, 2 medium, 3 large | 10 |
| CAR | 2 medium, 3 large | 20 |
| BUS | 3 large | 50 |

## Entry and contention

1. Normalize the plate to uppercase alphanumerics. Insert if new and lock the vehicle row. Concurrent requests for one plate serialize. Reject a changed type or an existing stay.
2. Read compatible spaces in capacity, floor and ID order. The best_fit B-tree supports ordered traversal. Probe active_spot to exclude occupied spaces. A nearly full lot may require scanning all compatible spaces.
3. Lock the first available candidate with FOR UPDATE SKIP LOCKED. Other gates may take a larger space if a preferred one is locked. A second nonlocking read distinguishes apparent exhaustion from contention. Retry up to four attempts within the transaction.
4. Insert the ticket with the current rate and database time. A unique conflict from a stale snapshot causes a new search. Commit before returning the assignment. A lost check-in response followed by a repeat request yields 409 while the original stay remains active.

## Exit and billing

Lock the ticket by UUID. If closed, return the stored receipt. Otherwise read the database clock at millisecond precision. Compute max(1, ceil(elapsedMs / 3600000)) × saved hourly rate using integer money. For example a car staying 135 minutes pays 3 × ₹20 = ₹60 even if tariffs change mid-stay. Save exit and fee together. Commit makes the spot available. Concurrent retries read the same receipt after the lock is released.

## Availability and deployment boundaries

The availability view counts spaces without open tickets. A single server sends full snapshots on connect and after each committed write. Serialized refreshes preserve order. A 15-second refresh recovers missed updates. With multiple Node processes, database integrity still holds, but remote writes can take until the next refresh to appear. For immediate cross-process updates, issue pg_notify inside each write transaction and LISTEN on a dedicated connection per replica. Refresh on reconnect.

The sample binds to loopback. Before exposing it to gates, add authenticated gate identities, TLS and persistent check-in idempotency keys for lost responses. Physical sensors, barrier control and payment collection are outside this example.
