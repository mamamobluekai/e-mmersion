ALTER TABLE archive_periods
  ADD COLUMN IF NOT EXISTS overview_metrics JSONB;
