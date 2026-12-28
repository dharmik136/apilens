-- name: InsertOutbox :one
-- Transactional outbox (ADR 0006): called only through
-- internal/controlplane/outbox.Emit, in the same transaction as the change
-- the row describes. The relay (#291) reads rows in id order.
INSERT INTO outbox (topic, aggregate_id, payload)
VALUES (@topic, @aggregate_id, @payload)
RETURNING id;

-- name: NotifyOutbox :exec
-- Wakes the relay. A NOTIFY sent inside a transaction is delivered on commit
-- only, and never on rollback.
SELECT pg_notify('outbox', '');

-- name: LockOutboxRelay :exec
-- Serialises relay passes across processes for the rest of the transaction,
-- so the rows of one aggregate are applied to SpiceDB in id order.
SELECT pg_advisory_xact_lock(@lock_key::bigint);

-- name: ClaimPendingOutbox :many
-- The relay's batch: the oldest unprocessed rows, locked until its
-- transaction ends. A row set aside is left out until its retry is due, and
-- the later rows of its aggregate until it was applied, also while SKIP LOCKED
-- passes over it because someone edits it.
SELECT o.id, o.topic, o.aggregate_id, o.payload, o.created_at, o.attempts
FROM outbox o
WHERE o.processed_at IS NULL
  AND (o.retry_at IS NULL OR o.retry_at <= now())
  AND NOT EXISTS (
    SELECT 1 FROM outbox s
    WHERE s.aggregate_id = o.aggregate_id AND s.id < o.id
      AND s.processed_at IS NULL AND s.retry_at IS NOT NULL
  )
ORDER BY o.id
LIMIT @batch_size
FOR UPDATE OF o SKIP LOCKED;

-- name: MarkOutboxProcessed :exec
UPDATE outbox SET processed_at = now() WHERE id = @id;

-- name: SetOutboxAside :exec
-- Sets a refused row aside: the relay retries it after 1, 2 and then every 4
-- minutes. clock_timestamp, not now: a pass can outlast the wait.
UPDATE outbox
SET attempts = attempts + 1,
    retry_at = clock_timestamp() + interval '1 minute' * (1 << least(attempts, 2)),
    last_error = @last_error
WHERE id = @id;

-- name: ListHeldOutbox :many
-- Every pending row of an aggregate that has a row set aside.
SELECT o.id, o.topic, o.aggregate_id
FROM outbox o
WHERE o.processed_at IS NULL
  AND EXISTS (
    SELECT 1 FROM outbox s
    WHERE s.aggregate_id = o.aggregate_id
      AND s.processed_at IS NULL AND s.retry_at IS NOT NULL
  )
ORDER BY o.id;

-- name: MarkOutboxSuperseded :exec
-- Marks rows processed whose changes the reconciler wrote from Postgres.
UPDATE outbox SET processed_at = now() WHERE id = ANY(@ids::bigint[]);

-- name: OutboxBacklog :one
-- How far the relay is behind. lag is the age of the oldest unprocessed row
-- the relay can still get to, 0 when there is none; rows set aside and the
-- rows waiting behind them are counted apart, so one of them neither hides
-- nor fakes a relay that stopped.
WITH pending AS (
    SELECT o.created_at, EXISTS (
        SELECT 1 FROM outbox s
        WHERE s.aggregate_id = o.aggregate_id AND s.id <= o.id
          AND s.processed_at IS NULL AND s.retry_at IS NOT NULL
    ) AS held
    FROM outbox o
    WHERE o.processed_at IS NULL
)
SELECT COALESCE(EXTRACT(EPOCH FROM now() - min(created_at) FILTER (WHERE NOT held)), 0)::float8 AS lag,
       count(*) FILTER (WHERE held) AS held_rows,
       COALESCE(EXTRACT(EPOCH FROM now() - min(created_at) FILTER (WHERE held)), 0)::float8 AS held_lag
FROM pending;
