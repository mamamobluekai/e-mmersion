const xlsx = require('xlsx');
const { nowInManilaDateOnly } = require('../utils/manilaDate');

function csvCell(value) {
  let text = String(value);
  // Keep free-form student and staff fields from being evaluated as formulas.
  if (typeof value === 'string' && /^(?:[\t\r\n]|\s*[=+\-@＝＋－＠])/u.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

function sendSpreadsheetExport(res, { sheetName, filename, columns }, rows, format = 'xlsx') {
  if (format !== 'xlsx' && format !== 'csv') {
    return res.status(400).json({ error: 'Choose Excel or CSV as the export format.' });
  }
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

module.exports = { sendSpreadsheetExport };
