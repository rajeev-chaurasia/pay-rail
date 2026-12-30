# API and correctness model

```mermaid
flowchart LR
    UI["Playground / API client"] --> EDGE["API-key authentication<br/>Tenant rate limit"]
    EDGE --> REDIS[("Redis<br/>Admission counters")]
    EDGE --> API["Spring Boot API<br/>Versioned response transforms"]
    API --> TX["PostgreSQL transaction<br/>Fingerprint + saved response<br/>Payment state + balanced journal<br/>V2 dual write + outbox"]
    TX --> PG[("PostgreSQL<br/>Authoritative state")]
    PG --> OUT["Fenced outbox dispatcher"]
    OUT --> KAFKA[("Kafka<br/>At-least-once delivery")]
    KAFKA --> WORKER["Provider worker<br/>Inbox deduplication"]
    WORKER --> PROVIDER["Simulated provider<br/>Stable operation key"]
    WORKER --> TX
    WORKER --> DLT[("Acknowledged quarantine<br/>Bounded retries + operator review")]
    PG --> INSPECT["Tenant-scoped inspection<br/>Journals + delivery observations"]
    INSPECT --> UI
    ADMIN["Explicit admin credential"] --> MIG["Backfill + reconcile<br/>Gate read cutover"]
    MIG --> PG

    classDef client fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    classDef api fill:#dcfce7,stroke:#16a34a,color:#14532d
    classDef store fill:#fef3c7,stroke:#d97706,color:#78350f
    classDef worker fill:#ede9fe,stroke:#7c3aed,color:#4c1d95
    classDef control fill:#fee2e2,stroke:#dc2626,color:#7f1d1d
    class UI client
    class EDGE,API,TX,INSPECT api
    class PG,KAFKA,REDIS,DLT store
    class OUT,WORKER,PROVIDER worker
    class ADMIN,MIG control
```

Blue shows clients, green the request and transaction path, amber durable
infrastructure and admission state, violet delivery/provider work, and red
administrative migration controls. The API and workers run from the same
codebase; arrows describe responsibility, not separate deployed microservices.

The API supports create, get, keyset list, confirm, capture, cancel, and refund under `/v1/payment_intents`. Every mutation requires `Idempotency-Key`. The database serializes a key, compares a recursively canonicalized SHA-256 request fingerprint (including API version), performs the state change, ledger posting, V2 dual write, and outbox append, then saves the exact transformed response bytes/status/version in one transaction. A post-commit lost response replays those bytes; a different request or version returns 409.

Supported immutable wire versions are `2025-01-01` (`state`) and `2026-01-01` (`status`). GET and list responses use the requested transform. Payment transitions are explicit: automatic confirmation enters `processing`; the provider worker completes it to `succeeded`, or to `failed` when the card is declined. Manual confirmation enters `authorized`, followed by full capture. Cancel, partial/full refund, and terminal-state rules return 409 on illegal edges.

The simulated provider persists a stable `tenant:intent` operation before responding. An injected response loss therefore reconciles on retry without a second provider operation or ledger effect. Kafka listener failures use bounded retries and acknowledged dead-letter publication. If quarantine publication fails, recovery remains unresolved. Every 15 seconds the service looks for payments that have been processing for over two minutes, asks the provider again under the same key and finishes them, so a lost or quarantined command does not leave a payment stuck. A declined card moves the payment to `failed` with no ledger entry. Quarantined messages still need alerting, access controls and a reviewed retention policy in production.

Ledger effects have a unique tenant business key. Deferred PostgreSQL constraint triggers require at least two balanced entries and `posted=true` at commit. Posted transactions and entries are immutable; refunds create reversing journals. Composite tenant foreign keys prevent cross-tenant refund, ledger, and V2 references. Tenant read isolation itself is enforced by authenticated predicates in this version; PostgreSQL RLS is not enabled.

The outbox claims bounded batches of independent aggregate heads with `FOR UPDATE SKIP LOCKED`, a 30-second fenced lease, a Kafka send timeout below that lease, and the intent ID as message key. A stale worker cannot acknowledge or fail a newer lease. Kafka preserves order for the normal single-key publish path, while an acknowledgement ambiguity can still produce a late duplicate predecessor; consumers must deduplicate IDs and enforce aggregate versions. Kafka delivery is at least once; `processed_events` supplies consumer-side unique event IDs in the same transaction as provider completion.

## Online V2 migration

Flyway V2 adds an additive representation. Compatibility writes update both tables atomically. `POST /v1/admin/migrations/payment-v2/backfill?batchSize=500` performs a resumable ID-keyset batch whose checkpoint commits with its writes. `/reconcile` compares missing, extra, version, money, status, metadata, and timestamps. `/gate-cutover` records readiness only when full reconciliation is clean. Deterministic tenant/intent cohorts use `MIGRATION_SHADOW_READ_PERCENT` and `MIGRATION_V2_READ_PERCENT`; V2 reads remain gated until reconciliation authorizes cutover. Keep dual writes enabled through the rollback window.
