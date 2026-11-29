// routes/attendance.routes.js
const express = require('express');
const router = express.Router();

const attendanceSettings = require('../controllers/teacherControllers/attendanceSettings.controller');
const attendanceManagement = require('../controllers/teacherControllers/attendanceManagement.controller');
const attendanceController = require('../controllers/studentControllers/attendance.controller');
const attendanceAppeal = require('../controllers/studentControllers/attendanceAppeal.controller');
const attendancePush = require('../controllers/studentControllers/attendancePush.controller');
const immersionSchedule = require('../controllers/teacherControllers/immersionSchedule.controller');
const { listReassignmentRequests, reviewReassignment, listMakeupWorkdays, scheduleMakeupWorkdays } = require('../controllers/coordinatorControllers/partnerDeployment.controller');
const { requireImmersion } = require('../middleware/studentJourneyAccess');
const authenticate = require('../middleware/verifyToken');
const authorize = require('../middleware/authorizeRole');
const { writeLimiter } = require('../middleware/rateLimiters');

// Batch-scoped attendance endpoints are shared by the SUPERVISOR, the
// TEACHERS assigned to the batch, and the
// COORDINATOR who created it. Fine-grained per-batch ownership is enforced
// inside the controllers via utils/batchAccess.
const BATCH_ROLES = ['teacher', 'supervisor', 'coordinator'];
router.get('/teacher/reassignments', authenticate, authorize('teacher'), listReassignmentRequests);
router.put('/teacher/reassignments/:id', authenticate, authorize('teacher'), reviewReassignment);
router.get('/makeup-workdays', authenticate, authorize('teacher', 'supervisor'), listMakeupWorkdays);
router.post('/makeup-workdays', authenticate, authorize('supervisor'), writeLimiter, scheduleMakeupWorkdays);

// ----- Schedule + manual override -----
router.post('/teacher/batch/:batchId/open', authenticate, authorize(...BATCH_ROLES), attendanceSettings.openBatchAttendance);
router.post('/teacher/batch/:batchId/close', authenticate, authorize(...BATCH_ROLES), attendanceSettings.closeBatchAttendance);
router.get('/teacher/batch/:batchId/status', authenticate, authorize(...BATCH_ROLES), attendanceSettings.getBatchAttendanceStatus);
router.get('/teacher/batch/:batchId/config', authenticate, authorize(...BATCH_ROLES), attendanceSettings.getBatchConfig);

// ----- Records, stats, appeals -----
router.get('/teacher/batch/:batchId/records', authenticate, authorize(...BATCH_ROLES), attendanceManagement.getBatchRecords);
router.get('/teacher/batch/:batchId/report', authenticate, authorize(...BATCH_ROLES),
  (req, res) => attendanceManagement.getBatchAttendanceReport(req, res));
router.get('/teacher/batch/:batchId/report/export', authenticate, authorize(...BATCH_ROLES),
  (req, res) => attendanceManagement.getBatchAttendanceReport(req, res, true));
router.get('/teacher/batch/:batchId/stats', authenticate, authorize(...BATCH_ROLES), attendanceManagement.getBatchStats);
router.get('/teacher/batch/:batchId/appeals', authenticate, authorize(...BATCH_ROLES), attendanceManagement.getBatchAppeals);
router.post('/teacher/appeals/:appealId/review', authenticate, authorize('teacher', 'coordinator', 'supervisor'), attendanceManagement.reviewAppeal);

// ----- Work immersion schedules -----
router.get('/teacher/batch/:batchId/schedules', authenticate, authorize(...BATCH_ROLES), immersionSchedule.getBatchSchedules);

// ----- Student: view own schedule -----
router.get('/student/schedule', authenticate, authorize('student'), requireImmersion, immersionSchedule.getMySchedule);
router.get('/student/records', authenticate, authorize('student'), requireImmersion, attendanceController.getMyAttendanceRecords);

// ----- Student: status, check-in/out, appeals -----
router.get('/student/push/vapid-public-key', authenticate, authorize('student'), requireImmersion, attendancePush.getVapidPublicKey);
router.post('/student/push/subscriptions', authenticate, authorize('student'), requireImmersion, writeLimiter, attendancePush.saveSubscription);
router.delete('/student/push/subscriptions', authenticate, authorize('student'), requireImmersion, writeLimiter, attendancePush.deleteSubscription);
router.get('/student/status', authenticate, authorize('student'), requireImmersion, attendanceController.getStudentAttendanceAccess);
router.post('/check-in', authenticate, authorize('student'), requireImmersion, attendanceController.checkIn);
router.post('/check-out', authenticate, authorize('student'), requireImmersion, attendanceController.checkOut);
router.post('/location-issue', authenticate, authorize('student'), requireImmersion, attendanceController.reportLocationIssue);
router.post('/appeal', authenticate, authorize('student'), requireImmersion, attendanceAppeal.upload.single('file'), attendanceAppeal.submitAppeal);
router.get('/appeals/me', authenticate, authorize('student'), requireImmersion, attendanceAppeal.getMyAppeals);
router.delete('/appeals/:appealId', authenticate, authorize('student'), requireImmersion, attendanceAppeal.deleteMyAppeal);

module.exports = router;
