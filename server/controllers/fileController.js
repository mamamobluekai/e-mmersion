const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const cloudinary = require('../db/cloudinary');
const pool = require('../db');
const streamifier = require('streamifier');
const { accessibleDeployments, assignedWorkday } = require('../services/documentationAccess');

const metadata = 'f.id, f.student_id, f.original_name, f.mime_type, f.file_size, f.created_at';
const fileAccess = `
  ($2 = 'admin' OR ($2 = 'student' AND s.user_id = $1) OR ($2 IN ('teacher', 'coordinator', 'supervisor') AND EXISTS (
    SELECT 1 FROM student_daily_documentation sdd
    JOIN deployments d ON d.id = sdd.teacher_batch_id
    JOIN teacher_batch_students tbs ON tbs.student_id = sdd.student_id AND tbs.teacher_batch_id = d.id
    WHERE sdd.file_id = f.id AND sdd.student_id = f.student_id
      AND sdd.status IN ('submitted', 'reviewed', 'graded') AND ${assignedWorkday}
  )))`;

function fileIdFrom(req) {
  const fileId = Number(req.params.id);
  return Number.isInteger(fileId) && fileId > 0 && fileId <= 2147483647 ? fileId : null;
}

function readFiles(user, fileId, fields = metadata) {
  return pool.query(`
    WITH deployments AS (${accessibleDeployments})
    SELECT ${fields}, s.student_number, concat_ws(' ', s.first_name, s.last_name) AS student_name,
      u.email AS student_email
    FROM files f JOIN students s ON s.id = f.student_id JOIN users u ON u.id = s.user_id
    WHERE ($3::int IS NULL OR f.id = $3) AND ${fileAccess}
    ORDER BY f.created_at DESC, f.id DESC`, [user.id, user.role, fileId]);
}

function uploadToCloudinary(file, resourceType) {
  return new Promise((resolve, reject) => {
    const options = { resource_type: resourceType, folder: 'student_uploads', type: 'authenticated' };
    if (resourceType === 'raw') {
      options.public_id = randomUUID() + path.extname(file.originalname).toLowerCase();
    }
    const stream = cloudinary.uploader.upload_stream(options, (error, result) => error ? reject(error) : resolve(result));
    streamifier.createReadStream(file.buffer).pipe(stream);
  });
}

async function uploadFile(req, res) {
  const file = req.file;
  if (!file) return res.status(400).json({ error: 'No file uploaded.' });
  let uploaded;
  const resourceType = file.mimetype.startsWith('image/') ? 'image' : 'raw';
  try {
    const { rows: [student] } = await pool.query('SELECT id FROM students WHERE user_id = $1', [req.user.id]);
    if (!student) return res.status(404).json({ error: 'Student profile not found.' });

    uploaded = await uploadToCloudinary(file, resourceType);
    const { rows: [saved] } = await pool.query(`
      INSERT INTO files (student_id, original_name, cloudinary_public_id, cloudinary_url, resource_type, file_size, mime_type)
      VALUES ($1, $2, $3, $4, $5, $6, $7)
      RETURNING id, student_id, original_name, mime_type, file_size, created_at`,
    [student.id, file.originalname, uploaded.public_id, uploaded.secure_url, resourceType, file.size, file.mimetype]);
    res.status(201).json(saved);
  } catch (error) {
    if (uploaded?.public_id) {
      await cloudinary.uploader.destroy(uploaded.public_id, { type: 'authenticated', resource_type: resourceType })
        .catch(() => console.error('Could not remove a failed student file upload.'));
    }
    console.error('Student file upload failed:', error.message);
    res.status(500).json({ error: 'Upload failed.' });
  }
}

async function getAllFiles(req, res) {
  try {
    const { rows } = await readFiles(req.user, null);
    res.set('Cache-Control', 'private, no-store').json(rows);
  } catch (error) {
    console.error('Could not list student files:', error.message);
    res.status(500).json({ error: 'Could not load files.' });
  }
}

async function getFileById(req, res) {
  const fileId = fileIdFrom(req);
  if (!fileId) return res.status(400).json({ error: 'Invalid file ID.' });
  try {
    const { rows: [file] } = await readFiles(req.user, fileId);
    if (!file) return res.status(404).json({ error: 'File not found.' });
    res.set('Cache-Control', 'private, no-store').json(file);
  } catch (error) {
    console.error('Could not load student file metadata:', error.message);
    res.status(500).json({ error: 'Could not load the file.' });
  }
}

async function downloadFile(req, res) {
  const fileId = fileIdFrom(req);
  if (!fileId) return res.status(400).json({ error: 'Invalid file ID.' });
  try {
    const { rows: [file] } = await readFiles(req.user, fileId, 'f.*');
    if (!file) return res.status(404).json({ error: 'File not found.' });

    const location = new URL(file.cloudinary_url);
    const type = location.pathname.match(/\/(?:image|raw|video)\/(upload|private|authenticated)\//)?.[1] || 'upload';
    const resourceType = file.resource_type || 'image';
    const format = resourceType === 'raw' ? '' : path.extname(location.pathname).slice(1);
    const storageUrl = cloudinary.private_download_url(file.cloudinary_public_id, format, {
      resource_type: resourceType, type, secure: true, expires_at: Math.floor(Date.now() / 1000) + 60,
    });
    const asset = await fetch(storageUrl, { signal: AbortSignal.timeout(20000) });
    if (!asset.ok || !asset.body) return res.status(502).json({ error: 'File storage is temporarily unavailable.' });

    res.attachment(file.original_name);
    res.set('Cache-Control', 'private, no-store');
    const previewable = ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'application/pdf'].includes(file.mime_type);
    res.type(previewable ? file.mime_type : 'application/octet-stream');
    await pipeline(Readable.fromWeb(asset.body), res);
  } catch (error) {
    // Fetch errors can contain provider credentials in the signed URL.
    console.error('Could not stream student file:', fileId, error.name);
    if (!res.headersSent && !res.destroyed) res.status(502).json({ error: 'Could not download the file.' });
  }
}

async function deleteFile(req, res) {
  const fileId = fileIdFrom(req);
  if (!fileId) return res.status(400).json({ error: 'Invalid file ID.' });
  try {
    const { rows: [file] } = await pool.query(`
      DELETE FROM files f USING students s
      WHERE f.id = $1 AND s.id = f.student_id AND s.user_id = $2
        AND NOT EXISTS (SELECT 1 FROM student_daily_documentation WHERE file_id = f.id)
      RETURNING f.id`, [fileId, req.user.id]);
    if (!file) {
      const { rowCount } = await pool.query(
        'SELECT 1 FROM files f JOIN students s ON s.id = f.student_id WHERE f.id = $1 AND s.user_id = $2',
        [fileId, req.user.id]
      );
      if (rowCount) return res.status(409).json({ error: 'This file is attached to daily documentation.' });
      return res.status(404).json({ error: 'File not found.' });
    }
    res.json({ message: 'File deleted successfully.' });
  } catch (error) {
    if (error.code === '23503') {
      return res.status(409).json({ error: 'This file is attached to daily documentation.' });
    }
    console.error('Could not delete student file:', error.message);
    res.status(500).json({ error: 'Could not delete the file.' });
  }
}

module.exports = { uploadFile, getMyFiles: getAllFiles, getAllFiles, getFileById, downloadFile, deleteFile };
