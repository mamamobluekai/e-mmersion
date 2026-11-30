const { positiveId, requireThat } = require('../services/partnerDeploymentPolicy');

// These predicates use the deployment and placement aliases dr and tb.
const liveBatchAccess = {
  supervisor: 'tb.supervisor_id = $1 AND dr.supervisor_id = $1',
  teacher: `EXISTS (
    SELECT 1 FROM teachers teacher WHERE teacher.user_id = $1
      AND (tb.teacher_id = teacher.id OR EXISTS (
        SELECT 1 FROM partner_deployment_teachers team
        WHERE team.deployment_request_id = dr.id AND team.teacher_id = teacher.id
      ))
  )`,
};

function readPlacementIds(value) {
  if (value === undefined) return null;
  requireThat(typeof value === 'string' && /^\d+(,\d+)*$/.test(value), 'Choose valid deployments.');
  return [...new Set(value.split(',').map(positiveId))];
}

module.exports = { liveBatchAccess, readPlacementIds };

