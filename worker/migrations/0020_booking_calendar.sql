-- The calendar a booking's event was written to. Bookings made before this column existed have null,
-- and the Worker treats null as "primary", the only calendar it ever wrote to then. New bookings store
-- the id when the hold is created, so moving, confirming, declining or cancelling a booking later always
-- reaches the calendar its event is on, even after the configured calendar changes.
ALTER TABLE bookings ADD COLUMN calendar_id TEXT;
