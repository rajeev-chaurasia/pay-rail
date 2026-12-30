-- Finding stuck payments must not scan every payment ever made.
set lock_timeout = '5s';
create index concurrently payment_intents_processing_idx
  on payment_intents(updated_at)
  where status = 'processing';
reset lock_timeout;
