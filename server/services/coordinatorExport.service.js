const xlsx = require('xlsx');
const { nowInManilaDateOnly } = require('../utils/manilaDate');

const dateFormat = new Intl.DateTimeFormat('en-PH', {
  timeZone: 'Asia/Manila', year: 'numeric', month: 'short', day: 'numeric',
});

function formatDate(value) {
  if (!value) return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : dateFormat.format(date);
}

function studentName(student) {
  return [student.first_name, student.middle_name, student.last_name, student.suffix].filter(Boolean).join(' ');
}

const studentNumber = (row) => String(row.student_number ?? '');
const trackStrand = (row) => row.track_strand;

const reports = {
  students: {
    sheetName: 'Student List',
    filename: 'student-list',
    columns: [
      ['Student', 32, studentName],
      ['Student ID', 18, studentNumber],
      ['Email', 36, (row) => row.email],
      ['Grade', 10, (row) => row.grade_level],
      ['Section', 20, (row) => row.section],
      ['Strand', 23, trackStrand],
      ['Requirements Completed', 26, (row) => row.requirements_completed ? 'Yes' : 'No'],
      ['Activity Status', 22, (row) => row.activity_status === 'pending' ? 'Pending Activation' : row.activity_label || row.activity_status],
      ['Deployment Status', 20, (row) => row.deployment_status === 'deployed' ? 'Deployed' : 'Not Deployed'],
      ['Date Created', 17, (row) => formatDate(row.created_at)],
      ['Uploaded by Teacher', 28, (row) => row.uploaded_by_teacher || 'Not recorded'],
    ],
  },
  support: {
    sheetName: 'Student Support Roster',
    filename: 'student-support-roster',
    columns: [
      ['Student', 36, studentName],
      ['Student ID', 18, studentNumber],
      ['Section', 20, (row) => row.section],
      ['Strand', 23, (row) => row.strand],
    ],
  },
  requirements: {
    sheetName: 'Student Requirements',
    filename: 'student-requirements',
    columns: [
      ['Student', 32, (row) => studentName(row).replace(/(^|\s)RM\b\.?\s*/gi, ' ').replace(/\s+/g, ' ').trim()],
      ['Student ID', 18, studentNumber],
      ['Email', 36, (row) => row.email],
      ['Strand', 23, trackStrand],
      ['Requirements Submitted', 25, (row) => row.uploaded_documents ?? 0],
      ['Requirements Required', 25, (row) => row.required_documents ?? 0],
      ['Requirements Missing', 24, (row) => row.missing_documents ?? 0],
      ['Status', 15, () => 'Completed'],
      ['Last Updated', 17, (row) => formatDate(row.updated_at)],
    ],
  },
};

function csvCell(value) {
  let text = String(value);
  // Keep free-form student and staff fields from being evaluated as formulas.
  if (typeof value === 'string' && /^(?:[\t\r\n]|\s*[=+\-@＝＋－＠])/u.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

function sendCoordinatorExport(res, report, rows, format = 'xlsx') {
  if (format !== 'xlsx' && format !== 'csv') {
    return res.status(400).json({ error: 'Choose Excel or CSV as the export format.' });
  }
  const { sheetName, filename, columns } = reports[report];
  const table = [
    columns.map(([header]) => header),
    ...rows.map((row) => columns.map(([, , value]) => value(row) ?? '')),
  ];
  res.set('Cache-Control', 'private, no-store');
  res.attachment(`${filename}-${nowInManilaDateOnly()}.${format}`);
  if (format === 'csv') {
    const csv = table.map((row) => row.map(csvCell).join(',')).join('\r\n');
    return res.send(`\uFEFF${csv}\r\n`);
  }

  const sheet = xlsx.utils.aoa_to_sheet(table);
  sheet['!cols'] = columns.map(([, wch]) => ({ wch }));
  sheet['!autofilter'] = { ref: sheet['!ref'] };
  const workbook = xlsx.utils.book_new();
  xlsx.utils.book_append_sheet(workbook, sheet, sheetName);
  const buffer = xlsx.write(workbook, { bookType: 'xlsx', type: 'buffer', compression: true });
  res.send(buffer);
}

module.exports = { sendCoordinatorExport, studentName };
