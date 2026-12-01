const express = require('express');
const multer = require('multer');

const authenticate = require('../middleware/verifyToken');
const authorize = require('../middleware/authorizeRole');
const { writeLimiter } = require('../middleware/rateLimiters');
const { uploadGuard } = require('../middleware/uploadGuard');

const {
  createSupportReport,
  listSupportReports,
  getSupportReport,
  updateSupportReport,
  addSupportReportReply,
  getSupportReportStats,
} = require('../controllers/supportReport.controller');

const router = express.Router();

// Public endpoint - no authentication required (submitted from login pages).
// Rate-limited and CSRF-protected via the global middleware chain.
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 1 },
});

router.post(
  '/reports',
  writeLimiter,
  upload.single('attachment'),
  uploadGuard(['image']),
  createSupportReport,
  (err, req, res, next) => {
    if (!(err instanceof multer.MulterError)) return next(err);
    if (err.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).json({ error: 'Attachment must be 5 MB or smaller.' });
    }
    return res.status(400).json({ error: 'Attach a single PNG or JPG screenshot.' });
  }
);

// Admin-only management endpoints.
const adminOnly = [authenticate, authorize('admin')];

router.get('/reports', adminOnly, listSupportReports);
router.get('/reports/stats', adminOnly, getSupportReportStats);
router.get('/reports/:id', adminOnly, getSupportReport);
router.patch('/reports/:id', adminOnly, writeLimiter, updateSupportReport);
router.post(
  '/reports/:id/replies',
  adminOnly,
  writeLimiter,
  addSupportReportReply
);

module.exports = router;
