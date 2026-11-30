const express = require('express');
const requirementArchiveDownload = require('../middleware/requirementArchiveDownload');
const authorize = require('../middleware/authorizeRole');
const { writeLimiter } = require('../middleware/rateLimiters');
const records = require('../services/teacherFinishedRecords.service');

const router = express.Router();
router.use(authorize('teacher'));

function endpoint(operation) {
  return async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    try {
      res.json(await operation(req));
    } catch (error) {
      if (error.status) return res.status(error.status).json({ error: error.message });
      console.error('Finished student records:', error);
      res.status(500).json({ error: 'Could not load or update the finished student records.' });
    }
  };
}

router.get('/', endpoint((req) => records.listFinishedRecords(req.user.id)));
router.post('/', writeLimiter, endpoint((req) => records.changeFinishedRecords(req.user.id, req.body || {})));
router.get('/:key', endpoint((req) => records.getFinishedRecord(req.user.id, req.params.key)));
router.get('/:key/files/:documentId', requirementArchiveDownload(records.getFinishedRecordFile));

module.exports = router;
