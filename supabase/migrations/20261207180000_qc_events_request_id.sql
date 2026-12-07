-- D201 (review-k): a retried club scan looks its request id up across the shop's checklists (clubScan, the D168 fix), and
-- every club scan makes that lookup. The unique (session_id, request_id) index cannot serve a lookup by request_id alone,
-- so without this every club scan reads the whole qc_events table, which grows by one row per scan.
create index if not exists qc_events_request_id_idx on public.qc_events (request_id);
