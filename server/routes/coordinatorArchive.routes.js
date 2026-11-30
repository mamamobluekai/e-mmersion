const express = require('express');
const authorize = require('../middleware/authorizeRole');
const { writeLimiter } = require('../middleware/rateLimiters');
const archiveDownload = require('../middleware/requirementArchiveDownload');
const archive = require('../services/coordinatorArchive.service');

const router = express.Router();
router.use(authorize('coordinator'), (_req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  next();
});

function endpoint(operation) {
  return async (req, res) => {
    try {
      res.json(await operation(req));
    } catch (error) {
      if (error.status) return res.status(error.status).json({ error: error.message });
      console.error('Coordinator archive:', error);
      res.status(500).json({ error: 'Could not load or update the coordinator archive.' });
    }
  };
}

router.get('/', endpoint((req) => archive.listCoordinatorArchive(req.user.id)));
router.post('/', writeLimiter, endpoint((req) => archive.changeCoordinatorArchive(req.user.id, req.body || {})));
router.get('/students/:key', endpoint((req) => archive.getCoordinatorArchivedStudent(req.user.id, req.params.key)));
router.get('/students/:key/files/:documentId', archiveDownload(archive.getCoordinatorArchiveFile));

module.exports = router;
