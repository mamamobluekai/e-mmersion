const assert = require('node:assert/strict');
const { test } = require('node:test');
const { progressForDays, summarizeJourney, selectJourneyWorkdays } = require('../services/studentJourney.service');
const { planPlacementWorkdays } = require('../services/studentPlacementHours');
const { dateAfter } = require('../services/partnerDeploymentPolicy');

const today = '2026-08-04';
const first = { teacher_batch_id: 1, date: '2026-08-03', scheduledHours: 8 };
const second = { teacher_batch_id: 1, date: today, scheduledHours: 4 };
const approved = { complete: true, approved: 3, total: 3 };
const timed = {
  ...first,
  status: 'checked_out',
  check_in_time: '2026-08-03T08:00:00+08:00',
  check_out_time: '2026-08-03T16:00:00+08:00',
};

test('Immersion Proper requires approved requirements and a published schedule', () => {
  assert.deepEqual(summarizeJourney({ ...approved, complete: false }, [], {}).stages,
    { pre: 'active', immersion: 'locked', post: 'locked' });
  assert.deepEqual(summarizeJourney(approved, [], {}).stages,
    { pre: 'completed', immersion: 'locked', post: 'locked' });
  const days = progressForDays([first], [], [], [], today);
  assert.equal(summarizeJourney(approved, days, {}).stages.immersion, 'active');
});

test('a completed day, unmatched records, and submitted or pending work cannot unlock Post-Immersion', () => {
  const days = progressForDays([first, second], [timed, { ...timed, ...second, teacher_batch_id: 2 }],
    [{ ...first, status: 'graded' }, { ...second, status: 'submitted' }],
    [{ ...second, status: 'pending' }], today);

  assert.deepEqual(days.map(({ attendance, documentation }) => [attendance.status, documentation.status]),
    [['Completed', 'Completed'], ['Under Review', 'Submitted']]);
  const result = summarizeJourney(approved, days, {});
  assert.equal(result.stages.post, 'locked');
  assert.equal(result.completedMissions, 5);
  assert.equal(result.totalMissions, 8);
});

test('counts reviewed documentation and validated appeals without fabricating attendance hours', () => {
  const days = progressForDays([first, second], [timed, { ...second, status: 'present' }],
    [{ ...first, status: 'graded' }, { ...second, status: 'reviewed' }], [], today);
  const result = summarizeJourney(approved, days, {});

  assert.equal(result.stages.post, 'active');
  assert.deepEqual(result.hours, { required: 12, remaining: 0, scheduled: 12, recorded: 8, credited: 12, recordedOnly: false,
    byDeployment: [{ deployment_request_id: 'unknown', partner_name: 'Unknown Partner', scheduled: 12, recorded: 8,
      credited: 12, completed_days: 2, total_days: 2 }] });
  assert.equal(summarizeJourney(approved, days, { recordedHoursOnly: true }).stages.post, 'locked');
  assert.equal(summarizeJourney(approved, days, { schoolHours: 13 }).stages.post, 'locked');
  const awaitingEvaluation = summarizeJourney(approved, days, { evaluationBeforePost: true });
  assert.equal(awaitingEvaluation.awaitingEvaluation, true);
  assert.deepEqual(awaitingEvaluation.stages, { pre: 'completed', immersion: 'completed', post: 'locked' });
  assert.equal(summarizeJourney(approved, days, { evaluated: true }).stages.post, 'completed');
});

test('journey progress stays below 100 percent until the final mission is complete', () => {
  const days = Array.from({ length: 100 }, (_, index) => ({
    date: dateAfter(today, index - 100),
    scheduledHours: 8,
    attendance: { status: 'Completed', recordedHours: 8 },
    documentation: { status: 'Completed' },
  }));

  assert.equal(summarizeJourney(approved, days, { today }).percent, 99);
  assert.equal(summarizeJourney(approved, days, { today, evaluated: true }).percent, 100);
});

test('work replaced by a make-up day does not lower the final journey percentage', () => {
  const makeup = { ...second, scheduledHours: 8, isMakeup: true };
  const days = progressForDays([first, makeup], [{ ...makeup, status: 'present' }],
    [{ ...makeup, status: 'reviewed' }], [], today);
  const result = summarizeJourney(approved, days, { today, requiredTarget: 8, evaluated: true });

  assert.equal(result.stages.post, 'completed');
  assert.equal(result.percent, 100);
  assert.deepEqual(result.attendance, { completed: 1, total: 2 });
  assert.deepEqual(result.expectedDocumentation, { completed: 1, total: 1 });
  assert.deepEqual(result.days.map((day) => day.documentation.expected), [false, true]);
});

test('excused attendance receives no hours and pending documentation needs submission', () => {
  const future = { ...first, date: dateAfter(today, 1) };
  const days = progressForDays([{ ...first, acceptsDocumentation: false }, second, future],
    [timed, { ...timed, ...second, status: 'excused' }],
    [{ ...first, status: 'pending' }, { ...second, status: 'pending' }, { ...future, status: 'graded' }],
    [{ ...second, status: 'approved' }], today);
  const result = summarizeJourney(approved, days, { today, requiredTarget: 12 });

  assert.equal(result.asOfDate, today);
  assert.equal(result.hours.credited, 8);
  assert.deepEqual(result.days.map(({ attendance }) => [attendance.status, attendance.creditedHours]),
    [['Completed', 8], ['Excused', 0], ['Not Started', 0]]);
  assert.deepEqual(result.days.map(({ documentation }) => [documentation.status, documentation.canSubmit, documentation.expected]),
    [['Draft', false, true], ['Draft', true, false], ['Not Started', false, true]]);
  assert.deepEqual(result.expectedDocumentation, { completed: 0, total: 2 });
});

test('current period workdays retain recorded batches and collapse overlapping dates', () => {
  const future = dateAfter(today, 1);
  const schedule = { attendance_dates: [first.date, future].join(','), makeup_dates: [] };
  const records = [timed, { ...timed, date: future }];
  const { latest, workdays, journeySchedules } = selectJourneyWorkdays([
    { ...schedule, teacher_batch_id: 3, immersion_period_id: 1, assigned_at: '2026-08-04T09:00:00Z', historical: true },
    { ...schedule, teacher_batch_id: 2, immersion_period_id: 2, assigned_at: '2026-08-01T09:00:00Z', required_target: 8 },
    { ...schedule, teacher_batch_id: 1, immersion_period_id: 2, assigned_at: '2026-07-31T09:00:00Z',
      historical: true, transferred: true },
  ], records, today);
  assert.equal(latest.teacher_batch_id, 2);
  assert.equal(journeySchedules.length, 2);
  assert.deepEqual(workdays.map(({ date, teacher_batch_id }) => [date, teacher_batch_id]),
    [[first.date, 1], [future, 2]]);
});

test('a receiving placement schedules the remaining 72 hours and retains the first placement’s evidence', () => {
  const later = Array.from({ length: 10 }, (_, index) => dateAfter(today, index + 1));
  const [source, receiving] = planPlacementWorkdays([
    { teacher_batch_id: 2, immersion_period_id: 1, required_target: 80, daily_hours: 8, attendance_dates: later, historical_days: [] },
    { teacher_batch_id: 1, immersion_period_id: 1, required_target: 80, daily_hours: 8,
      attendance_dates: [first.date], historical_days: [first.date], transferred: true },
  ], [timed], [], today, false);
  assert.deepEqual(source.attendance_dates, [first.date]);
  assert.deepEqual(receiving.attendance_dates, later.slice(0, 9));
  assert.equal(receiving.unscheduled_hours, 0);
  const days = progressForDays([{ ...first, deployment_request_id: 1, partner_name: 'Company A' },
    ...receiving.attendance_dates.map((date) => ({ date, teacher_batch_id: 2, deployment_request_id: 2,
      partner_name: 'Company B', scheduledHours: receiving.day_hours[date] }))], [timed], [], [], today);
  const journey = summarizeJourney(approved, days, { requiredTarget: 80 });
  assert.equal(journey.hours.required, 80);
  assert.equal(journey.hours.credited, 8);
  assert.equal(journey.hours.remaining, 72);
  assert.deepEqual(journey.hours.byDeployment.map(({ credited, scheduled }) => ({ credited, scheduled })),
    [{ credited: 8, scheduled: 8 }, { credited: 0, scheduled: 72 }]);
  assert.equal(journey.stages.post, 'locked');
});

test('a curriculum increase reports shortfalls and a lower target permits a partial final workday', () => {
  const following = dateAfter(today, 1);
  const schedule = { teacher_batch_id: 1, immersion_period_id: 1, daily_hours: 8,
    attendance_dates: [first.date, following], historical_days: [first.date] };
  const [higher] = planPlacementWorkdays([{ ...schedule, required_target: 24 }], [timed], [], today, false);
  const [lower] = planPlacementWorkdays([{ ...schedule, required_target: 12 }], [timed], [], today, false);
  assert.equal(higher.unscheduled_hours, 8);
  assert.equal(lower.day_hours[first.date], 8);
  assert.equal(lower.day_hours[following], 4);
});

test('future, rejected, and incomplete records do not earn completed missions', () => {
  const future = { ...first, date: '2026-08-05' };
  const days = progressForDays([first, second, future],
    [{ ...timed, ...future }, { ...second, status: 'checked_in', check_in_time: timed.check_in_time }],
    [{ ...first, status: 'rejected' }, { ...future, status: 'graded' }],
    [{ ...first, status: 'rejected' }], today);
  assert.deepEqual(days.map(({ attendance, documentation }) => [attendance.status, documentation.status]),
    [['Needs Revision', 'Needs Revision'], ['In Progress', 'Not Started'], ['Not Started', 'Not Started']]);
});
