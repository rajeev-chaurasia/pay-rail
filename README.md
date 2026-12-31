# PayRail

[![CI](https://github.com/rajeev-chaurasia/pay-rail/actions/workflows/ci.yml/badge.svg)](https://github.com/rajeev-chaurasia/pay-rail/actions/workflows/ci.yml)

A payment service in Java that charges once, even when buttons are pressed twice, replies get lost and servers crash.

**[Try the demo](https://pay-rail.vercel.app)**: pick what goes wrong with a $25 payment and follow the money. Every run was recorded from the real service.

[![Eight presses of Pay become one $25 charge](docs/assets/demo.png)](https://pay-rail.vercel.app)

## What it survives

| What goes wrong | What PayRail does |
|---|---|
| Pay is pressed 8 times at once | Takes one payment and gives all 8 requests the same saved answer |
| The shop never gets the reply | Returns the saved answer, byte for byte, when the shop asks again with the same key |
| The same key comes back with another amount | Refuses it |
| The provider takes the money but its reply is lost | Asks again under the same name, so the provider cannot charge twice |
| The server is killed halfway | Finds the unsent message in its database and finishes the payment |
| A message disappears | Finds the stuck payment after 2 minutes and asks the provider itself |
| Two refunds add up to more than was paid | Pays one and refuses the other |
| Someone edits the books in the database | The database refuses |

## How it works

```mermaid
flowchart LR
    shop[Shop] -->|request with a key| api[PayRail API]
    api -->|one transaction| db[(PostgreSQL<br/>payment, saved answer,<br/>books, message to send)]
    db --> sender[Sender] --> kafka[(Kafka)] --> worker[Worker]
    worker -->|asks under a fixed name| card[Card provider]
    worker -->|result and books| db
    db -.->|stuck for 2 minutes| worker
```

- **One key, one answer.** The first request with a key saves its answer. Later ones wait for it and get the same bytes.
- **All saved, or nothing.** The payment, the answer, the ledger lines and the outgoing message are saved in one database transaction, so a crash cannot leave half a payment.
- **Books that must balance.** Every movement of money is two matching lines. PostgreSQL itself rejects lines that do not balance, and any later edit.
- **Messages may repeat, money may not.** Kafka can deliver a message twice. The worker completes a payment only while it is waiting, and each charge has one possible place in the books.

[Design notes](docs/design.md) cover the details, including API versions and moving payments to a new table while the service runs.

## Results

Measured in October 2026 on a 32-core Google Cloud machine running four copies of the service, with generated payments and a simulated card provider.

| | Result |
|---|---|
| Repeated, conflicting and lost-reply requests | **1,000,000**, with no duplicate ledger line |
| Payment records copied to a new table layout | **100,000,000**, all compared, none different |
| New payments accepted | **2,000 a second** for one minute, 95% within 7.3 ms |
| Kafka, Redis, the service or PostgreSQL stopped during a payment | **20 of 20** recovered, and each payment was made once |

At 5,000 new payments a second, this setup started to drop requests. The 100 million records were written straight to the database, not sent through the API. [How it was measured](docs/gcp-qualification-results.md)

## Run it

Needs Docker.

```bash
./scripts/dev-up.sh
```

Then open http://localhost:18080 to make payments by hand, or call the API:

```bash
curl -X POST http://localhost:18080/v1/payment_intents \
  -H 'Authorization: Bearer pr_test_demo' \
  -H 'Idempotency-Key: order-42' \
  -H 'Content-Type: application/json' \
  -d '{"amount": 2500, "currency": "usd"}'
```

Confirm the payment with `POST /v1/payment_intents/{id}/confirm`. Create it with `"metadata": {"test_card": "declined"}` to see a declined card. Every endpoint is listed at http://localhost:18080/swagger-ui.html, and `./scripts/dev-down.sh` stops everything.

## Test it

```bash
docker compose -p payrail --profile test build verify
docker compose -p payrail --profile test run --rm verify
```

This runs the Java tests against real PostgreSQL and Redis, and rechecks the stored measurements. GitHub also scans for known security problems, kills the service during payments, and restores the database from a backup. To record the demo again, run `mvn package` and then `python3 demo/record.py`.

## Scope

The card provider is simulated, and no real money or card data is handled. Payments that are authorized first and captured later do not contact the simulated provider.
