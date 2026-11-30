const express = require('express');
const multer = require('multer');
const router = express.Router();

const supervisor = require('../controllers/supervisorControllers/supervisor.controller');
const supervisorDashboard = require('../controllers/supervisorControllers/dashboard.controller');
const workplaceProfile = require('../controllers/supervisorControllers/workplaceProfile.controller');
const immersionExclusions = require('../controllers/supervisorControllers/immersionExclusions.controller');
const batchArchiveRoutes = require('./batchArchive.routes');
const {
  list, studentAssignments, reviewStudentAssignments, options, detail, review,
  proposeAmendment, decideAmendment, listReassignmentRequests, listStudentHoursAdjustments,
  adjustStudentHours, reviewReassignment,
} = require('../controllers/coordinatorControllers/partnerDeployment.controller');
const authenticate = require('../middleware/verifyToken');
const authorize = require('../middleware/authorizeRole');
const { writeLimiter, uploadLimiter } = require('../middleware/rateLimiters');
const { uploadGuard } = require('../middleware/uploadGuard');

const coverPhoto = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 1, fields: 0 },
}).single('cover');

router.use(authenticate);

router.get('/dashboard', authorize('supervisor'), supervisorDashboard.getSupervisorDashboard);
router.use('/batch-archive', batchArchiveRoutes('supervisor'));
router.get('/workplace-profile', authorize('supervisor'), workplaceProfile.getProfile);
router.put('/workplace-profile', authorize('supervisor'), writeLimiter, workplaceProfile.updateSupervisor);
router.put('/workplace-profile/institutions/:id', authorize('supervisor'), writeLimiter, workplaceProfile.updateInstitution);
router.put('/workplace-profile/institutions/:id/cover', authorize('supervisor'), uploadLimiter, (req, res, next) => {
  coverPhoto(req, res, (error) => {
    if (!error) return next();
    if (error.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: 'Choose a cover photo up to 5 MB.' });
    return res.status(400).json({ error: 'Upload one image as the cover photo.' });
  });
}, uploadGuard(['image']), workplaceProfile.uploadInstitutionCover);
router.get('/partner-deployments', authorize('supervisor'), list);
router.get('/partner-deployments/student-approvals', authorize('supervisor'), studentAssignments);
router.get('/partner-deployments/reassignments', authorize('supervisor'), listReassignmentRequests);
router.get('/partner-deployments/hours-adjustments', authorize('supervisor'), listStudentHoursAdjustments);
router.put('/partner-deployments/reassignment/:id', authorize('supervisor'), reviewReassignment);
router.put('/partner-deployments/:id/review-students', authorize('supervisor'), reviewStudentAssignments);
router.get('/partner-deployments/:id/review-options', authorize('supervisor'), options);
router.get('/partner-deployments/:id', authorize('supervisor'), detail);
router.put('/partner-deployments/:id/review', authorize('supervisor'), review);
router.put('/partner-deployments/:id/amendment', authorize('supervisor'), proposeAmendment);
router.put('/partner-deployments/:id/amendment-decision', authorize('supervisor'), decideAmendment);

router.put('/partner-deployments/:id/adjust-hours', authorize('supervisor'), adjustStudentHours);

// Supervisor: their partner institutions and the students assigned to each.
router.get('/partner-institutions', authorize('supervisor'), supervisor.getSupervisorPartnerInstitutions);
router.get('/partner-institutions/:institutionId/students', authorize('supervisor'), supervisor.getSupervisorPartnerInstitutionStudents);

// Legacy batch endpoints
router.get('/batches', authorize('supervisor'), supervisor.getSupervisorBatchStudents);
router.get('/batches/:requestId/progress', authorize('supervisor'), supervisor.getBatchProgress);
router.get('/batches/:requestId/attendance', authorize('supervisor'), supervisor.getBatchAttendance);
router.get('/batches/:requestId/attendance/export', authorize('supervisor'), supervisor.exportBatchAttendance);
router.put('/batches/:requestId/attendance/:recordId/verify', authorize('supervisor'), writeLimiter, supervisor.verifyBatchAttendance);
router.put('/batches/:requestId/attendance-windows', authorize('supervisor'), supervisor.updateBatchAttendanceWindows);

// Per-student progress (requirements, attendance, daily documentation).
// The controller scopes the student to the calling supervisor.
router.get(
  '/students/:studentId/progress',
  authorize('supervisor'),
  supervisor.getStudentProgress
);
// Export every assigned student's progress summary (xlsx or csv).
router.get(
  '/students/progress/export',
  authorize('supervisor'),
  supervisor.exportStudentProgress
);
router.get(
  '/batches/:batchId/blocked-dates',
  authorize('supervisor'),
  immersionExclusions.getBlockedDates
);
router.get('/holidays', authorize('supervisor'), immersionExclusions.getHolidays);
router.post('/holidays', authorize('supervisor'), immersionExclusions.addHoliday);
router.delete('/holidays/:id', authorize('supervisor'), immersionExclusions.removeHoliday);

router.get('/reports-concerns', authorize('supervisor'), supervisor.getReportsConcerns);
router.post('/reports-concerns', authorize('supervisor'), supervisor.createReportConcern);
router.delete('/reports-concerns/:id', authorize('supervisor'), supervisor.deleteReportConcern);

module.exports = router;
