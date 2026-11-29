const { readFile } = require('node:fs/promises');
const { join } = require('node:path');
const pool = require('../db');

let certificateSchema;

function ensureCertificateSchema() {
  certificateSchema ??= readFile(join(__dirname, '../db/migrations/048_partner_institution_certificates.sql'), 'utf8')
    .then((sql) => pool.query(sql))
    .catch((error) => {
      certificateSchema = undefined;
      throw error;
    });
  return certificateSchema;
}

module.exports = { ensureCertificateSchema };
