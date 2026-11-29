BEGIN;

ALTER TABLE student_reassignment_requests
  ALTER COLUMN requested_by DROP NOT NULL,
  ALTER COLUMN to_deployment_request_id DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS verified_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS verified_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS confirmed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS confirmed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS required_hours_at_transfer NUMERIC(6,2),
  ADD COLUMN IF NOT EXISTS effective_on DATE;

-- Earlier endpoints could create several pending requests for one placement.
WITH ranked AS (
  SELECT id, row_number() OVER (PARTITION BY student_id, from_deployment_request_id ORDER BY id DESC) AS position
  FROM student_reassignment_requests WHERE status = 'pending'
)
UPDATE student_reassignment_requests req SET status = 'cancelled', updated_at = now(),
  review_notes = 'Superseded by a later request for this placement.'
FROM ranked WHERE req.id = ranked.id AND ranked.position > 1;

CREATE UNIQUE INDEX IF NOT EXISTS uq_student_pending_reassignment
  ON student_reassignment_requests (student_id, from_deployment_request_id) WHERE status = 'pending';

ALTER TABLE student_hours_adjustments
  ALTER COLUMN adjusted_by DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS immersion_period_id INTEGER REFERENCES immersion_periods(id);

-- Legacy adjustment rows recorded daily hours. Only rows explicitly linked
-- to a period represent a student's full curriculum requirement.
CREATE INDEX IF NOT EXISTS idx_student_period_hour_target
  ON student_hours_adjustments (student_id, immersion_period_id, id DESC)
  WHERE immersion_period_id IS NOT NULL;

ALTER TABLE student_reassignment_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE student_hours_adjustments ENABLE ROW LEVEL SECURITY;

COMMIT;
