const express = require('express');
const multer = require('multer');

const authenticate = require('../middleware/verifyToken');
const authorize = require('../middleware/authorizeRole');
const loginLimiter = require('../middleware/loginLimter');
const { authLimiter, credentialLimiter, uploadLimiter, writeLimiter } = require('../middleware/rateLimiters');
const { uploadGuard } = require('../middleware/uploadGuard');
const { loginValidation, handleValidation } = require('../validators/auth.validator');

const {
  getAllUsers,
  exportUsers,
  getStaffUploadAccounts,
  getUserDirectorySummary,
  getCoordinators,
  getUsersByStatus,
  createAdmin,
  createUser,
  resendStaffCredentials,
  approveStaff,
  disapproveStaff,
  archiveUser,
  getUserById,
  updateUser,
  updateUserStatus,
  resendApprovalLink,
  resetUserPassword,
  updatePassword,
  uploadProfilePicture,
  listPendingCoordinators,
  approveCoordinator,
  rejectCoordinator,
  getCoordinatorManagement,
  updateCoordinatorStudentLimit,
  updateCoordinatorStrand,
  getSettings,
  updateSettings,
  setMaintenanceMode,
  getLogs,
  deleteLog,
  deleteLogs,
  deleteAllLogs,
  getNotifications,
  markNotificationsRead,
  deleteNotification,
  deleteAllNotifications,
  getReport,
  uploadLogo,
  getImmersionPeriods,
  createImmersionPeriod,
  updateImmersionPeriod,
  deleteImmersionPeriod,
  getImmersionAccess,
  previewPeriodArchive,
  archivePeriod,
  listArchivePeriods,
  getArchivePeriod,
} = require('../controllers/adminContollers/admin.controller');

const { login, logout, profile, updateProfile } = require('../controllers/adminContollers/auth.controller');
const { dashboard, periodAnalytics } = require('../controllers/adminContollers/dashboard.controller');
const { listLoginActivity, terminateLoginSession, revokeTrustedDevice } = require('../controllers/adminContollers/loginActivity.controller');
const { listMonitoring, monitoringDetail } = require('../controllers/adminContollers/monitoring.controller');
const { listAttendancePartners, attendancePartner, attendanceDay } = require('../controllers/adminContollers/studentAttendance.controller');
const {
  listAccountProblemReports,
  getAccountProblemReportStats,
  resolveAccountProblemReport,
  archiveReportedStudent,
} = require('../controllers/accountProblem.controller');

const {
  uploadTeachersExcel,
  uploadCoordinatorsExcel,
  downloadUploadTemplate,
} = require('../controllers/adminContollers/upload.users.controller');

const router = express.Router();
const upload = multer({ storage: multer.memoryStorage() });

const adminOnly = [authenticate, authorize('admin')];
const profileChanges = require('../controllers/profileChange.controller');

router.post('/login', authLimiter, credentialLimiter, loginLimiter, loginValidation, handleValidation, login);

router.use(...adminOnly);
router.get('/profile-change-requests', profileChanges.adminList);
router.patch('/profile-change-requests/:id', writeLimiter, profileChanges.review);

router.post('/logout', logout);
router.get('/profile', profile);
router.put('/profile', updateProfile);

router.patch('/profile/password', updatePassword);
router.post('/profile/picture', uploadLimiter, upload.single('photo'), uploadGuard(['image']), uploadProfilePicture);

router.get('/dashboard', dashboard);
router.get('/dashboard/period-analytics', periodAnalytics);
router.get('/login-activity', listLoginActivity);
router.delete('/login-activity/:userId/sessions/:id', writeLimiter, terminateLoginSession);
router.delete('/login-activity/:userId/devices/:id/trust', writeLimiter, revokeTrustedDevice);
router.get('/monitoring/:role', listMonitoring);
router.get('/monitoring/:role/:userId', monitoringDetail);
router.get('/student-attendance', listAttendancePartners);
router.get('/student-attendance/:partnerId', attendancePartner);
router.get('/student-attendance/:partnerId/day', attendanceDay);

router.get('/users', getAllUsers);
router.get('/users/summary', getUserDirectorySummary);
router.get('/users/export', exportUsers);
router.get('/account-problems', listAccountProblemReports);
router.get('/account-problems/stats', getAccountProblemReportStats);
router.patch('/account-problems/:reportId/resolve', resolveAccountProblemReport);
router.post('/account-problems/:reportId/archive-student', archiveReportedStudent);
router.post('/users', createUser);
router.get('/users/status/:status', getUsersByStatus);
router.get('/users/:id', getUserById);
router.put('/users/:id', updateUser);
router.patch('/users/:id/archive', archiveUser);
router.patch('/users/:id/status', updateUserStatus);
router.post('/users/:id/resend-approval', resendApprovalLink);
router.patch('/users/:id/reset-password', resetUserPassword);

router.get('/coordinators', getCoordinators);
router.get('/coordinators/pending', listPendingCoordinators);
router.get('/coordinators/management', getCoordinatorManagement);
router.patch('/coordinators/:id/approve', approveCoordinator);
router.patch('/coordinators/:id/reject', rejectCoordinator);
router.post('/coordinators/:id/student-limit', updateCoordinatorStudentLimit);
router.post('/coordinators/:id/strand', updateCoordinatorStrand);

router.put('/staff/:id/approve', approveStaff);
router.put('/staff/:id/disapprove', disapproveStaff);

router.get('/settings', getSettings);
router.put('/settings', updateSettings);
router.put('/settings/maintenance', setMaintenanceMode);
router.post('/settings/logo', uploadLimiter, upload.single('logo'), uploadGuard(['image']), uploadLogo);

router.get('/logs', getLogs);
router.delete('/logs/all', deleteAllLogs);
router.delete('/logs/bulk', deleteLogs);
router.delete('/logs/:id', deleteLog);

router.get('/notifications', getNotifications);
router.patch('/notifications/read', markNotificationsRead);
router.delete('/notifications', deleteAllNotifications);
router.delete('/notifications/:id', deleteNotification);

router.get('/reports/:type', getReport);

router.post('/admins', createAdmin);

router.get('/immersion/periods', getImmersionPeriods);
router.post('/immersion/periods', createImmersionPeriod);
router.put('/immersion/periods/:id', updateImmersionPeriod);
router.delete('/immersion/periods/:id', deleteImmersionPeriod);
router.get('/immersion/access', getImmersionAccess);

router.get('/immersion/periods/:periodId/archive-preview', previewPeriodArchive);
router.post('/immersion/periods/:periodId/archive', archivePeriod);
router.get('/archives', listArchivePeriods);
router.get('/archives/:archiveId', getArchivePeriod);

router.get('/upload/template/:type', downloadUploadTemplate);
router.get('/upload/staff', getStaffUploadAccounts);
router.post('/upload/resend-credentials', writeLimiter, resendStaffCredentials);

router.post('/upload/teachers', uploadLimiter, upload.single('file'), uploadGuard(['spreadsheet']), uploadTeachersExcel);
router.post('/upload/coordinators', uploadLimiter, upload.single('file'), uploadGuard(['spreadsheet']), uploadCoordinatorsExcel);

module.exports = router;
