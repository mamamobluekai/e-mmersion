const express = require('express');
const authorize = require('../middleware/authorizeRole');
const { writeLimiter } = require('../middleware/rateLimiters');
const archive = require('../services/supervisorBatchArchive.service');

function endpoint(operation) {
  return async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    try {
      res.json(await operation(req));
    } catch (error) {
      if (error.status) return res.status(error.status).json({ error: error.message });
      console.error('Immersion batch archive:', error);
      res.status(500).json({ error: 'Could not load or update the batch archive.' });
    }
  };
}

module.exports = function batchArchiveRoutes(role) {
  const router = express.Router();
  router.use(authorize(role));
  router.get('/', endpoint((req) => archive.getSupervisorArchive(req.user.id, role)));
  router.post('/', writeLimiter, endpoint((req) => archive.changeSupervisorArchive(req.user.id, req.body || {}, role)));
  router.post('/review', endpoint((req) => archive.reviewArchiveSelection(req.user.id, req.body || {}, role)));
  router.get('/:key', endpoint((req) => archive.getSupervisorArchiveDetails(req.user.id, req.params.key, role)));
  if (role === 'teacher') {
    router.get('/:key/placements/:batchId/students/:studentId', endpoint((req) =>
      archive.getArchivedTeacherStudent(req.user.id, req.params.key, req.params.batchId, req.params.studentId)));
  }
  return router;
};
