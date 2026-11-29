ALTER TABLE supervisors
  ADD COLUMN IF NOT EXISTS office_hours VARCHAR(160),
  ADD COLUMN IF NOT EXISTS professional_bio VARCHAR(1000);

ALTER TABLE partner_institutions
  ADD COLUMN IF NOT EXISTS workplace_website VARCHAR(255),
  ADD COLUMN IF NOT EXISTS immersion_notes VARCHAR(1000);
