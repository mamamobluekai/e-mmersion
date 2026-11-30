ALTER TABLE partner_institutions
  ADD COLUMN IF NOT EXISTS cover_photo_url text,
  ADD COLUMN IF NOT EXISTS cover_photo_public_id text;
