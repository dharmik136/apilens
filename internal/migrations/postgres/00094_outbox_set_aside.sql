-- Outbox rows the relay sets aside (ADR 0006). A row that can never be
-- applied as it is (its payload does not translate, or SpiceDB refuses the
-- write itself) used to stop the relay for every organization. The relay now
-- sets it aside and goes on with other aggregates; later rows of the same
-- aggregate_id wait behind it, because they must not overtake it.
--
--   attempts    how often the row was refused; stays 0 through an outage,
--               however long, since only the row's own failures count
--   retry_at    when the relay tries the row again; null: never set aside
--   last_error  why it was refused last
--
-- A row is set aside while processed_at is null and retry_at is not. It ends
-- when a retry succeeds or when the reconciler has made SpiceDB match
-- Postgres, which includes the row's change; both set processed_at and keep
-- the other columns as the record of what happened.

-- +goose Up
ALTER TABLE outbox
    ADD COLUMN IF NOT EXISTS attempts   integer     NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS retry_at   timestamptz,
    ADD COLUMN IF NOT EXISTS last_error text        NOT NULL DEFAULT '';
-- The relay looks up whether a pending row waits behind one set aside.
CREATE INDEX IF NOT EXISTS outbox_set_aside ON outbox (aggregate_id, id)
    WHERE processed_at IS NULL AND retry_at IS NOT NULL;

-- +goose Down
DROP INDEX IF EXISTS outbox_set_aside;
ALTER TABLE outbox
    DROP COLUMN IF EXISTS last_error,
    DROP COLUMN IF EXISTS retry_at,
    DROP COLUMN IF EXISTS attempts;
