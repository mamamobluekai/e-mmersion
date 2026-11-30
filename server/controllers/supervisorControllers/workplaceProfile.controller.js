const pool = require('../../db');
const cloudinary = require('../../db/cloudinary');
const { randomUUID } = require('node:crypto');

const institutionFields = 'pi.id, pi.name, pi.industry, pi.address, pi.description, pi.workplace_website, pi.immersion_notes, pi.cover_photo_url';
const supervisorFields = 's.first_name, s.last_name, s.designation, s.department, s.office_hours, s.professional_bio';
const activeAssignment = `pi.id = $1 AND pi.is_active AND EXISTS (
  SELECT 1 FROM partner_institution_supervisor_history h
  WHERE h.institution_id = pi.id AND h.supervisor_user_id = $2 AND h.ended_at IS NULL
)`;

function readText(value, maxLength, label = 'Text', required = false) {
  if (typeof value !== 'string' || value.includes('\0') || value.trim().length > maxLength) {
    throw Object.assign(new Error(`${label} must be text up to ${maxLength} characters.`), { status: 400 });
  }
  if (required && !value.trim()) {
    throw Object.assign(new Error(`${label} is required.`), { status: 400 });
  }
  return value.trim() || null;
}

function readWebsite(value) {
  const website = readText(value, 255);
  if (!website) return null;
  try {
    const url = new URL(website);
    if (/^https?:\/\//i.test(website) && !url.username && !url.password) return website;
  } catch {
    // Report the same validation message for every invalid URL.
  }
  throw Object.assign(new Error('Enter a website starting with https:// or http://.'), { status: 400 });
}

function profileEndpoint(operation) {
  return async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    try {
      await operation(req, res);
    } catch (error) {
      if ([400, 502].includes(error.status)) return res.status(error.status).json({ error: error.message });
      if (error.code === '23505' && error.constraint === 'idx_partner_institutions_name_ci') {
        return res.status(409).json({ error: 'An institution with this name already exists.' });
      }
      console.error('Supervisor workplace profile:', error.code || error.name);
      res.status(500).json({ error: 'Could not process the workplace profile. Try again.' });
    }
  };
}

const getProfile = profileEndpoint(async (req, res) => {
  const [supervisors, institutions] = await Promise.all([
    pool.query(`SELECT ${supervisorFields}, u.email FROM supervisors s JOIN users u ON u.id = s.user_id WHERE s.user_id = $1`, [req.user.id]),
    pool.query(`SELECT ${institutionFields}
      FROM partner_institution_supervisor_history h JOIN partner_institutions pi ON pi.id = h.institution_id
      WHERE h.supervisor_user_id = $1 AND h.ended_at IS NULL AND pi.is_active`, [req.user.id]),
  ]);
  if (!supervisors.rows.length) return res.status(404).json({ error: 'Your supervisor profile could not be found.' });
  res.json({ supervisor: supervisors.rows[0], institution: institutions.rows[0] ?? null });
});

const updateSupervisor = profileEndpoint(async (req, res) => {
  const { office_hours, professional_bio } = req.body ?? {};
  const { rows: [supervisor] } = await pool.query(`UPDATE supervisors s
    SET office_hours = $2, professional_bio = $3, updated_at = CURRENT_TIMESTAMP
    FROM users u WHERE s.user_id = $1 AND u.id = s.user_id RETURNING ${supervisorFields}, u.email`,
  [req.user.id, readText(office_hours, 160), readText(professional_bio, 1000)]);
  if (!supervisor) return res.status(404).json({ error: 'Your supervisor profile could not be found.' });
  res.json({ supervisor });
});

const updateInstitution = profileEndpoint(async (req, res) => {
  const id = Number(req.params.id);
  const details = req.body ?? {};
  if (!Number.isInteger(id) || id <= 0 || id > 2147483647) {
    return res.status(400).json({ error: 'Invalid partner institution.' });
  }
  const params = [id, req.user.id];
  const fields = [
    ['name', 255, 'Institution name', true],
    ['industry', 120, 'Industry', true],
    ['address', 2000, 'Address', true],
    ['description', 2500, 'Description'],
    ['workplace_website', 255, 'Website'],
    ['immersion_notes', 1000, 'Work immersion notes'],
  ];
  const changes = fields.filter(([field]) => Object.hasOwn(details, field))
    .map(([field, limit, label, required]) => {
      const value = field === 'workplace_website' ? readWebsite(details[field]) : readText(details[field], limit, label, required);
      params.push(value);
      return `${field} = $${params.length}`;
    });
  if (!changes.length) return res.status(400).json({ error: 'No institution details were provided.' });

  const { rows: [institution] } = await pool.query(`WITH target AS MATERIALIZED (
      SELECT pi.id FROM partner_institutions pi WHERE ${activeAssignment} FOR UPDATE OF pi
    ), assignment AS MATERIALIZED (
      SELECT h.institution_id FROM target JOIN partner_institution_supervisor_history h ON h.institution_id = target.id
      WHERE h.supervisor_user_id = $2 AND h.ended_at IS NULL FOR SHARE OF h
    ), updated AS (
      UPDATE partner_institutions pi
      SET ${changes.join(', ')}, updated_at = CURRENT_TIMESTAMP
      FROM assignment WHERE pi.id = assignment.institution_id AND pi.is_active
      RETURNING ${institutionFields}
    ), supervisor_company AS (
      UPDATE supervisors s
      SET company_name = updated.name, company_address = updated.address, updated_at = CURRENT_TIMESTAMP
      FROM updated WHERE s.user_id = $2
        AND (s.company_name, s.company_address) IS DISTINCT FROM (updated.name, updated.address)
    )
    SELECT * FROM updated`, params);
  if (!institution) return res.status(404).json({ error: 'This partner institution is no longer assigned to you.' });
  res.json({ institution });
});

async function discardCover(publicId) {
  try {
    await cloudinary.uploader.destroy(publicId, { resource_type: 'image', invalidate: true });
  } catch (error) {
    console.warn('Could not remove a replaced institution cover:', error.code || error.name);
  }
}

const uploadInstitutionCover = profileEndpoint(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0 || id > 2147483647) {
    return res.status(400).json({ error: 'Invalid partner institution.' });
  }
  if (!req.file) return res.status(400).json({ error: 'Choose a cover photo to upload.' });
  const scope = [id, req.user.id];
  const current = await pool.query(`SELECT pi.cover_photo_public_id FROM partner_institutions pi WHERE ${activeAssignment}`, scope);
  if (!current.rowCount) return res.status(404).json({ error: 'This partner institution is no longer assigned to you.' });

  const prefix = `partner_institution_covers/${id}/`;
  const publicId = prefix + randomUUID();
  const photo = await new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream({
      resource_type: 'image',
      public_id: publicId,
      overwrite: false,
      format: 'jpg',
      transformation: [{ width: 1440, height: 960, crop: 'limit', quality: 'auto' }],
    }, (error, result) => {
      if (error || !result?.secure_url) {
        reject(Object.assign(new Error('Could not upload the cover photo. Try again.'), { status: 502 }));
      } else resolve(result);
    });
    stream.end(req.file.buffer);
  });

  const { rows: [institution] } = await pool.query(`WITH target AS MATERIALIZED (
    SELECT pi.id, pi.cover_photo_public_id FROM partner_institutions pi WHERE ${activeAssignment} FOR UPDATE OF pi
  ), assignment AS MATERIALIZED (
    SELECT h.institution_id FROM target JOIN partner_institution_supervisor_history h ON h.institution_id = target.id
    WHERE h.supervisor_user_id = $2 AND h.ended_at IS NULL FOR SHARE OF h
  )
  UPDATE partner_institutions pi SET cover_photo_url = $3, cover_photo_public_id = $4, updated_at = CURRENT_TIMESTAMP
  FROM target JOIN assignment ON assignment.institution_id = target.id WHERE pi.id = target.id
  RETURNING pi.id, pi.cover_photo_url, target.cover_photo_public_id AS previous_photo`,
  [...scope, photo.secure_url, publicId]);
  if (!institution) {
    await discardCover(publicId);
    return res.status(404).json({ error: 'This partner institution is no longer assigned to you.' });
  }
  if (institution.previous_photo?.startsWith(prefix)) await discardCover(institution.previous_photo);
  res.json({ institution: { id: institution.id, cover_photo_url: institution.cover_photo_url } });
});

module.exports = { getProfile, updateSupervisor, updateInstitution, uploadInstitutionCover };
