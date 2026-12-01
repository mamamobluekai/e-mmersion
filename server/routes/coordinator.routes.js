const express = require('express');
const multer = require('multer');
const path = require('path');
const fs = require('fs');

const {
  getPendingStudents,
  getStudentStrands,
  approveStudent,
  disapproveStudent,
  resendStudentApprovalLink,
  bulkApproveStudents,
  bulkDisapproveStudents,
  upsertRequirements,
  submitRequirements,
  getRequirements,
  uploadDocument,
  deleteDocument,
  listSubmissions,
  exportStudentRequirements,
  reviewSubmission,
  reviewRequirement,
  bulkReviewSubmissions,
  listDocumentTypes,
  createDocumentType,
  updateDocumentType,
  deleteDocumentType,
  restoreDocumentType,
  permanentDeleteDocumentType,
  getMyTeacherBatches,
  getTeacherBatchStudents,
  getMyTeacherPartnerInstitutions,
  getPartnerInstitutionStudents,
  getTeacherInstitutionOverview,
  getTeacherPartnerInstitution,
  listPartnerInstitutions,
  createPartnerInstitution,
  updatePartnerInstitution,
  deactivatePartnerInstitution,
  reactivatePartnerInstitution,
  replacePartnerSupervisor,
  restorePartnerSupervisor,
  updatePartnerSupervisor,
  deactivatePartnerSupervisor,
  resendPartnerSupervisorActivation,
  getCoordinatorDashboard,
  getCoordinatorProfile,
  archiveStudent,
  restoreStudent,
  permanentDeleteStudent,
  getArchivedStudents,
  bulkArchiveStudents,
  bulkRestoreStudents,
  bulkPermanentDeleteStudents,
  updateStudentEmail,
  getAllStudents,
  getStudentUploaders,
  getSpecialNeedsStudents,
  exportStudentList,
  exportSpecialStudents,
  exportPendingStudents,
} = require('../controllers/coordinatorControllers');
const { getTeacherReportsConcerns, confirmReportConcern } = require('../controllers/supervisorControllers/supervisor.controller');
const { uploadStudentsExcel } = require('../controllers/coordinatorControllers/uploadStudents.controller');
const { createStudentAccountReport } = require('../controllers/accountProblem.controller');
const {
  options, partners, partnerDetail, list, detail, create, review,
  resubmit, decideCounterproposal, proposeAmendment, decideAmendment, cancel, proposalCandidates, candidates, updateRoster,
  assignmentCandidates, studentAssignments, submitStudentAssignments, reviewStudentAssignments,
  createDeploymentBatch, listDeploymentBatches, deploymentBatchRoster,
  monitorDeployedStudents, monitorDeploymentStudent, exportDeployedStudents,
  requestReassignment, reviewReassignment, listReassignmentRequests,
  adjustStudentHours, listStudentHoursAdjustments,
} = require('../controllers/coordinatorControllers/partnerDeployment.controller');

const authenticate = require('../middleware/verifyToken');
const authorize = require('../middleware/authorizeRole');
const { uploadLimiter } = require('../middleware/rateLimiters');
const { uploadGuard } = require('../middleware/uploadGuard');
const { scopeTeacherMutation, claimStudentIntake } = require('../services/teacherStudentIntake.service');

const router = express.Router();
const uploadsDir = path.join(__dirname, '../uploads/requirements');
fs.mkdirSync(uploadsDir, { recursive: true });
const uploadExcel = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });
const uploadDoc = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024 } });

router.use(authenticate);
const intakeStaff = authorize('teacher', 'admin');
const intakeStudent = scopeTeacherMutation('student');
const intakeStudents = scopeTeacherMutation('student', true);
const intakeSubmission = scopeTeacherMutation('submission');

router.get('/dashboard', authorize('coordinator', 'admin'), getCoordinatorDashboard);
router.get('/profile', authorize('coordinator', 'admin'), getCoordinatorProfile);

router.get('/students/pending', intakeStaff, getPendingStudents);
router.get('/students/pending/export', intakeStaff, exportPendingStudents);
router.get('/students/all', authorize('coordinator', 'admin'), getAllStudents);
router.get('/students/uploaders', authorize('coordinator'), getStudentUploaders);
router.get('/students/special', authorize('coordinator'), getSpecialNeedsStudents);
router.get('/students/all/export', authorize('coordinator'), exportStudentList);
router.get('/students/special/export', authorize('coordinator'), exportSpecialStudents);
router.get('/students/strands', authorize('teacher', 'coordinator', 'admin'), getStudentStrands);
router.post('/students/:studentId/reports', authorize('teacher'), intakeStudent, createStudentAccountReport);
router.post('/students/upload', authorize('teacher'), uploadLimiter, uploadExcel.single('file'), uploadGuard(['spreadsheet']), uploadStudentsExcel);
router.post('/students/claim', authorize('teacher'), uploadLimiter, claimStudentIntake);
// Register literal bulk paths before the matching parameterized :id paths.
router.put('/students/bulk/approve', intakeStaff, intakeStudents, bulkApproveStudents);
router.put('/students/bulk/disapprove', intakeStaff, intakeStudents, bulkDisapproveStudents);
router.post('/students/bulk/archive', intakeStaff, intakeStudents, bulkArchiveStudents);
router.post('/students/bulk/restore', intakeStaff, intakeStudents, bulkRestoreStudents);
router.delete('/students/bulk/permanent', intakeStaff, intakeStudents, bulkPermanentDeleteStudents);
router.put('/students/:id/approve', intakeStaff, intakeStudent, approveStudent);
router.put('/students/:id/disapprove', intakeStaff, intakeStudent, disapproveStudent);
router.post('/students/:id/resend-approval', intakeStaff, intakeStudent, resendStudentApprovalLink);
router.put('/students/:id/email', intakeStaff, intakeStudent, updateStudentEmail);
router.post('/students/:id/restore', intakeStaff, intakeStudent, restoreStudent);
router.delete('/students/:id/permanent', intakeStaff, intakeStudent, permanentDeleteStudent);
router.delete('/students/:id', intakeStaff, intakeStudent, archiveStudent);
router.get('/students/archived', authorize('teacher', 'coordinator', 'admin'), getArchivedStudents);

router.put('/requirements', authorize('student', 'admin'), upsertRequirements);
router.post('/requirements/submit', authorize('student', 'admin'), submitRequirements);
router.get('/requirements/:studentId', authorize('student', 'teacher', 'coordinator', 'admin'), getRequirements);
router.post('/documents/upload', authorize('student', 'admin'), uploadDoc.single('file'), uploadDocument);
router.delete('/documents/:id', authorize('student', 'admin'), deleteDocument);

router.get('/submissions', authorize('teacher', 'coordinator', 'admin'), listSubmissions);
router.get('/submissions/export', authorize('teacher', 'coordinator', 'admin'), exportStudentRequirements);
// Registered before '/submissions/:id/review' so the literal segment wins over
// the parametric one.
router.post('/submissions/bulk-review', intakeStaff, scopeTeacherMutation('submission', true), bulkReviewSubmissions);
router.put('/submissions/:submissionId/requirements/:documentTypeId/review', intakeStaff, intakeSubmission, reviewRequirement);
router.post('/submissions/:id/review', intakeStaff, intakeSubmission, reviewSubmission);

router.get('/document-types', authorize('student', 'coordinator', 'admin', 'teacher', 'supervisor'), listDocumentTypes);
router.post('/document-types', intakeStaff, createDocumentType);
router.put('/document-types/:id', intakeStaff, updateDocumentType);
router.delete('/document-types/:id', intakeStaff, deleteDocumentType);

router.put('/document-types/:id/restore', intakeStaff, restoreDocumentType);
router.delete('/document-types/:id/permanent', intakeStaff, permanentDeleteDocumentType);

router.use('/teacher/batch-archive', require('./batchArchive.routes')('teacher'));
router.use('/teacher/finished-records', require('./teacherFinishedRecords.routes'));
router.use('/immersion-archive', require('./coordinatorArchive.routes'));
router.get('/teacher-batches/me', authorize('teacher'), getMyTeacherBatches);
router.get('/teacher-partner-institutions/me', authorize('teacher'), getMyTeacherPartnerInstitutions);
router.get('/teacher-partner-institutions/:institutionId', authorize('teacher'), getTeacherPartnerInstitution);
router.get('/teacher-partner-institutions/:institutionId/overview', authorize('teacher'), getTeacherInstitutionOverview);
router.get('/partner-institutions/:institutionId/students', authorize('teacher', 'coordinator', 'admin'), getPartnerInstitutionStudents);
router.get('/partner-institutions/:institutionId/batches/:batchId/students/:studentId', authorize('teacher'), getPartnerInstitutionStudents);
router.get('/teacher-batches/:batchId/students', authorize('teacher', 'coordinator', 'admin'), getTeacherBatchStudents);
router.get('/teacher/reports-concerns', authorize('teacher'), getTeacherReportsConcerns);
router.patch('/teacher/reports-concerns/:reportId/confirm', authorize('teacher'), confirmReportConcern);
router.get('/partner-institutions', authorize('coordinator'), listPartnerInstitutions);
router.post('/partner-institutions', authorize('coordinator'), createPartnerInstitution);
router.put('/partner-institutions/:id', authorize('coordinator'), updatePartnerInstitution);
router.post('/partner-institutions/:id/deactivate', authorize('coordinator'), deactivatePartnerInstitution);
router.post('/partner-institutions/:id/reactivate', authorize('coordinator'), reactivatePartnerInstitution);
router.post('/partner-institutions/:id/supervisors', authorize('coordinator'), replacePartnerSupervisor);
router.post('/partner-institutions/:id/supervisors/:userId/restore', authorize('coordinator'), restorePartnerSupervisor);
router.put('/partner-institutions/:id/supervisors/:userId', authorize('coordinator'), updatePartnerSupervisor);
router.post('/partner-institutions/:id/supervisors/:userId/deactivate', authorize('coordinator'), deactivatePartnerSupervisor);
router.post('/partner-institutions/:id/supervisors/:userId/resend-activation', authorize('coordinator'), resendPartnerSupervisorActivation);

const schoolRoles = authorize('coordinator', 'admin');
const coordinatorOnly = authorize('coordinator');
router.get('/partner-deployments/options', schoolRoles, options);
router.get('/partner-deployments/partners', schoolRoles, partners);
router.get('/partner-deployments/partners/:partnerId', schoolRoles, partnerDetail);
router.get('/partner-deployments/proposal-candidates', coordinatorOnly, proposalCandidates);
router.get('/partner-deployments/student-approvals', coordinatorOnly, studentAssignments);
router.get('/partner-deployments/monitoring', coordinatorOnly, monitorDeployedStudents);
router.get('/partner-deployments/monitoring/export', coordinatorOnly, exportDeployedStudents);
router.get('/partner-deployments/monitoring/:batchId/students/:studentId', coordinatorOnly, monitorDeploymentStudent);
router.get('/partner-deployments/batches', coordinatorOnly, listDeploymentBatches);
router.post('/partner-deployments/batches', coordinatorOnly, createDeploymentBatch);
router.get('/partner-deployments/batches/:batchId/roster', coordinatorOnly, deploymentBatchRoster);
router.get('/partner-deployments', schoolRoles, list);
router.post('/partner-deployments', coordinatorOnly, create);
router.get('/partner-deployments/reassignments', coordinatorOnly, listReassignmentRequests);
router.get('/partner-deployments/hours-adjustments', coordinatorOnly, listStudentHoursAdjustments);
router.get('/partner-deployments/:id', schoolRoles, detail);
router.put('/partner-deployments/:id/resubmit', coordinatorOnly, resubmit);
router.put('/partner-deployments/:id/counterproposal-decision', coordinatorOnly, decideCounterproposal);
router.put('/partner-deployments/:id/finalize', coordinatorOnly, submitStudentAssignments);
router.get('/partner-deployments/:id/assignment-candidates', coordinatorOnly, assignmentCandidates);
router.put('/partner-deployments/:id/submit-students', coordinatorOnly, submitStudentAssignments);
router.put('/partner-deployments/:id/amendment', coordinatorOnly, proposeAmendment);
router.put('/partner-deployments/:id/amendment-decision', coordinatorOnly, decideAmendment);
router.put('/partner-deployments/:id/cancel', coordinatorOnly, cancel);
router.get('/partner-deployments/:id/candidates', coordinatorOnly, candidates);
router.put('/partner-deployments/:id/roster', coordinatorOnly, updateRoster);

// Student reassignment routes
router.post('/partner-deployments/reassignment', coordinatorOnly, requestReassignment);
router.put('/partner-deployments/reassignment/:id', coordinatorOnly, reviewReassignment);

// Update a student's curriculum requirement for this immersion period.
router.put('/partner-deployments/:id/adjust-hours', coordinatorOnly, adjustStudentHours);

module.exports = router;
