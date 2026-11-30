const xlsx = require('xlsx');
const pool = require('../../db');
const { parseSheetRows } = require('../../utils/excelUpload');
const { validateStaffAccount, findStaffEmailConflicts, insertPendingStaff } = require('../../services/staffAccount.service');
const staffActivation = require('../../services/studentActivation.service');

// Example workbooks so an admin always has the exact column layout the importer
// expects, plus a "Read me" sheet describing every field.
const TEMPLATE_SPECS = {
  teachers: {
    sheet: 'Teachers',
    columns: [
      'Employee ID',
      'First Name',
      'Last Name',
      'Email',
      'Phone Number',
      'Department',
      'Position',
    ],
    sample: [
      'T-1001',
      'Juan',
      'Dela Cruz',
      'juan.delacruz@wims.edu.ph',
      '09171234567',
      'Mathematics',
      'Department Head',
    ],
    guide: [
      ['Employee ID', 'Required', 'Unique ID used by the system', 'T-1001'],
      ['First Name', 'Required', 'Given name', 'Juan'],
      ['Last Name', 'Required', 'Family name', 'Dela Cruz'],
      ['Email', 'Required', 'Must be unique and a valid email', 'juan.delacruz@wims.edu.ph'],
      ['Phone Number', 'Optional', 'Contact number', '09171234567'],
      ['Department', 'Required', 'Department or strand handled', 'Mathematics'],
      ['Position', 'Required', 'Designation or job title', 'Department Head'],
    ],
    notes: [
      'Keep the header row exactly as shown; extra columns are ignored.',
      'Accepted header aliases: "Employee No", "Given Name", "Surname", "Designation", "Contact Number".',
      'Replace the sample row. Each new user gets an email with a temporary password.',
    ],
  },
  coordinators: {
    sheet: 'Coordinators',
    columns: [
      'Coordinator ID',
      'First Name',
      'Last Name',
      'Email',
      'Phone Number',
      'Department',
      'Position',
    ],
    sample: [
      'C-3001',
      'Ana',
      'Reyes',
      'ana.reyes@wims.edu.ph',
      '09191234567',
      'Senior High School',
      'Work Immersion Coordinator',
    ],
    guide: [
      ['Coordinator ID', 'Required', 'Unique ID used by the system (may be titled "Employee ID")', 'C-3001'],
      ['First Name', 'Required', 'Given name', 'Ana'],
      ['Last Name', 'Required', 'Family name', 'Reyes'],
      ['Email', 'Required', 'Must be unique and a valid email', 'ana.reyes@wims.edu.ph'],
      ['Phone Number', 'Optional', 'Contact number', '09191234567'],
      ['Department', 'Required', 'Department or strand handled', 'Senior High School'],
      ['Position', 'Required', 'Designation or job title', 'Work Immersion Coordinator'],
    ],
    notes: [
      'Keep the header row exactly as shown; extra columns are ignored.',
      'Accepted header aliases: "Employee ID", "Given Name", "Surname", "Designation", "Contact Number".',
      'Replace the sample row. Each new user gets an email with a temporary password.',
    ],
  },
};

const downloadUploadTemplate = async (req, res) => {
  if (!Object.hasOwn(TEMPLATE_SPECS, req.params.type)) {
    return res.status(400).json({ error: 'Unknown upload template.' });
  }

  const spec = TEMPLATE_SPECS[req.params.type];
  try {
    const workbook = xlsx.utils.book_new();

    const dataSheet = xlsx.utils.aoa_to_sheet([spec.columns, spec.sample]);
    dataSheet['!cols'] = spec.columns.map((column) => ({
      wch: Math.max(16, column.length + 4),
    }));
    xlsx.utils.book_append_sheet(workbook, dataSheet, spec.sheet);

    const guideRows = [
      ['Field', 'Requirement', 'Description', 'Example'],
      ...spec.guide,
      [],
      ['Notes', '', '', ''],
      ...spec.notes.map((note) => [note, '', '', '']),
    ];
    const guideSheet = xlsx.utils.aoa_to_sheet(guideRows);
    guideSheet['!cols'] = [
      { wch: 18 },
      { wch: 14 },
      { wch: 48 },
      { wch: 32 },
    ];
    xlsx.utils.book_append_sheet(workbook, guideSheet, 'Read me');

    const buffer = xlsx.write(workbook, { type: 'buffer', bookType: 'xlsx' });

    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${req.params.type}_upload_template.xlsx"`,
    );
    res.send(buffer);
  } catch (err) {
    console.error('Template download error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
};

function uploadStaffExcel(type, role) {
  return async (req, res) => {
    try {
      const parsed = parseSheetRows(req.file?.buffer, type);
      if (!parsed.ok) return res.status(400).json({ error: parsed.error });

      const rows = parsed.rows.map((row) => {
        const employeeId = role === 'coordinator'
          ? row.coordinatorId || row.employeeId || row.supervisorId
          : row.employeeId || row.supervisorId;
        return { rowNumber: row.rowNumber, ...validateStaffAccount({ ...row, employeeId }, role, { bulk: true }) };
      });
      const results = { success: 0, failed: 0, errors: [] };
      const created = [];
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const knownEmails = await findStaffEmailConflicts(client, rows.flatMap(({ account }) => account ? [account.email] : []));
        for (const { rowNumber, account, error } of rows) {
          const problem = error || (knownEmails.has(account.email) ? `Duplicate email: ${account.email}` : '');
          if (problem) {
            results.errors.push({ row: rowNumber, error: problem });
            continue;
          }

          // If the profile conflicts, roll back its user record before moving on.
          await client.query('SAVEPOINT staff_row');
          const result = await insertPendingStaff(client, role, account);
          if (result.error) {
            await client.query('ROLLBACK TO SAVEPOINT staff_row');
            results.errors.push({ row: rowNumber, error: result.error });
          } else {
            results.success += 1;
            created.push({ ...result, rowNumber });
          }
          await client.query('RELEASE SAVEPOINT staff_row');
        }
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }

      results.failed = results.errors.length;
      let credentialsSent = 0;
      const emailErrors = [];
      for (const { user, temporaryPassword, rowNumber } of created) {
        const delivery = await staffActivation.sendTemporaryPasswordEmail(user, temporaryPassword);
        if (delivery.emailSent) credentialsSent += 1;
        else emailErrors.push({ row: rowNumber, email: user.email, error: delivery.emailError });
      }
      return res.json({
        message: `Upload complete. ${results.success} ${type} added, ${results.failed} failed. Sign-in emails sent: ${credentialsSent}.` +
          (emailErrors.length ? ` Emails that could not be sent: ${emailErrors.length}. Resend them from Upload Users.` : ''),
        results: { ...results, credentialsSent, emailFailures: emailErrors.length, emailErrors },
      });
    } catch (error) {
      console.error('Staff Excel upload error:', error);
      return res.status(500).json({ error: 'Could not import this workbook. Please try again.' });
    }
  };
}

const uploadTeachersExcel = uploadStaffExcel('teachers', 'teacher');
const uploadCoordinatorsExcel = uploadStaffExcel('coordinators', 'coordinator');

module.exports = {
  uploadTeachersExcel,
  uploadCoordinatorsExcel,
  downloadUploadTemplate,
};
