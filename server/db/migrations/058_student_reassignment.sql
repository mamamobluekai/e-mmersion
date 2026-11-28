BEGIN;

-- Student reassignment requests for transferring between partner institutions
CREATE TABLE IF NOT EXISTS student_reassignment_requests (
  id SERIAL PRIMARY KEY,
  student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  from_deployment_request_id INTEGER NOT NULL REFERENCES deployment_requests(id) ON DELETE CASCADE,
  to_deployment_request_id INTEGER NOT NULL REFERENCES deployment_requests(id) ON DELETE CASCADE,
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled')),
  verified_hours_at_source NUMERIC(6,2) NOT NULL DEFAULT 0 CHECK (verified_hours_at_source >= 0),
  requested_by INTEGER NOT NULL REFERENCES users(id) ON DELETE SET NULL,
  reviewed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at TIMESTAMPTZ,
  review_notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT different_deployments CHECK (from_deployment_request_id <> to_deployment_request_id)
);

CREATE INDEX IF NOT EXISTS idx_reassignment_student ON student_reassignment_requests (student_id, status);
CREATE INDEX IF NOT EXISTS idx_reassignment_from_deployment ON student_reassignment_requests (from_deployment_request_id);
CREATE INDEX IF NOT EXISTS idx_reassignment_to_deployment ON student_reassignment_requests (to_deployment_request_id);
CREATE INDEX IF NOT EXISTS idx_reassignment_status ON student_reassignment_requests (status);

-- Track student hours adjustments by partner institutions
CREATE TABLE IF NOT EXISTS student_hours_adjustments (
  id SERIAL PRIMARY KEY,
  student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  deployment_request_id INTEGER NOT NULL REFERENCES deployment_requests(id) ON DELETE CASCADE,
  partner_institution_id INTEGER NOT NULL REFERENCES partner_institutions(id) ON DELETE CASCADE,
  previous_hours NUMERIC(6,2) NOT NULL,
  new_hours NUMERIC(6,2) NOT NULL CHECK (new_hours >= 0),
  adjustment_reason TEXT NOT NULL,
  adjusted_by INTEGER NOT NULL REFERENCES users(id) ON DELETE SET NULL,
  notification_sent BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_hours_adjustment_student ON student_hours_adjustments (student_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_hours_adjustment_deployment ON student_hours_adjustments (deployment_request_id);
CREATE INDEX IF NOT EXISTS idx_hours_adjustment_institution ON student_hours_adjustments (partner_institution_id);

COMMIT;