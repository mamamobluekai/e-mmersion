const express = require('express');
const multer = require('multer');

const {
  getMySubmissionStatus,
  getProgress,
  getMyPlacementInfo,
} = require('../controllers/studentControllers/student.controller');
const {
  getRequirements,
  upsertRequirements,
  updatePartnerPreference,
  submitRequirements,
  uploadDocument,
  deleteDocument,
} = require('../controllers/coordinatorControllers/requirements.controller');
const { MAX_REQUIREMENT_PHOTOS, MAX_REQUIREMENT_PHOTO_BYTES } = require('../controllers/coordinatorControllers/requirementsFilePolicy');
const authenticate = require('../middleware/verifyToken');
const authorize = require('../middleware/authorizeRole');
const { getStudentJourney } = require('../services/studentJourney.service');
const { requireImmersion, requirePostImmersion } = require('../middleware/studentJourneyAccess');
const { requestReassignment, listReassignmentRequests } = require('../controllers/coordinatorControllers/partnerDeployment.controller');

const router = express.Router();
const uploadPhotos = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_REQUIREMENT_PHOTO_BYTES + 1, files: MAX_REQUIREMENT_PHOTOS },
}).array('file', MAX_REQUIREMENT_PHOTOS);

function parseRequirementPhotos(req, res, next) {
  uploadPhotos(req, res, (error) => {
    if (!error) return next();
    if (error instanceof multer.MulterError) {
      const message = error.code === 'LIMIT_FILE_SIZE' ? 'Each photo must be 10 MB or smaller.'
        : error.code === 'LIMIT_FILE_COUNT' ? 'Select up to two photos per requirement.'
          : 'Could not read the selected photos. Choose them again and retry.';
      return res.status(error.code === 'LIMIT_FILE_SIZE' ? 413 : 400).json({ error: message });
    }
    return next(error);
  });
}

router.use(authenticate);

router.get('/requirements/me', authorize('student'), getRequirements);
router.get('/requirements/me/status', authorize('student'), getMySubmissionStatus);
router.get('/journey', authorize('student'), async (req, res) => {
  try {
    res.set('Cache-Control', 'private, no-store').json(await getStudentJourney(req.user.id));
  } catch (error) {
    console.error('Could not load student journey:', error);
    res.status(503).json({ error: 'Could not load your immersion journey. Try again.' });
  }
});
router.get('/progress', authorize('student'), requirePostImmersion, getProgress);
router.get('/placement/me', authorize('student'), requireImmersion, getMyPlacementInfo);
router.get('/placement/reassignments', authorize('student'), listReassignmentRequests);
router.post('/placement/reassignments', authorize('student'), requireImmersion, requestReassignment);
router.put('/requirements/me', authorize('student'), upsertRequirements);
router.put('/requirements/me/partner-preference', authorize('student'), updatePartnerPreference);
router.post('/requirements/me/submit', authorize('student'), submitRequirements);
router.post('/documents/me/upload', authorize('student'), parseRequirementPhotos, uploadDocument);
router.delete('/documents/me/:id', authorize('student'), deleteDocument);

module.exports = router;
