const pool = require('../db');
const cloudinary = require('../db/cloudinary');

async function protectStudentFiles() {
  const apply = process.argv.includes('--apply');
  const certificates = process.argv.includes('--certificates');
  const table = certificates ? 'certificates' : 'files';
  const resourceTypeColumn = certificates ? "'raw'::text" : 'resource_type';
  const assetLabel = certificates ? 'certificate' : 'student file';
  const { rows: assets } = await pool.query(`
    SELECT DISTINCT cloudinary_public_id AS public_id, ${resourceTypeColumn} AS resource_type,
      CASE WHEN cloudinary_url LIKE '%/private/%' THEN 'private' ELSE 'upload' END AS delivery_type
    FROM ${table}
    WHERE NULLIF(cloudinary_url, '') IS NOT NULL AND cloudinary_url NOT LIKE '%/authenticated/%'
    ORDER BY resource_type, delivery_type, public_id`);

  if (!apply) {
    console.log(`${assets.length} ${assetLabel} assets need authenticated delivery. Pass --apply to migrate them.`);
    return;
  }

  let migrated = 0;
  let failed = 0;
  for (const { public_id: publicId, resource_type: resourceType, delivery_type: deliveryType } of assets) {
    try {
      let asset;
      try {
        asset = await cloudinary.uploader.rename(publicId, publicId, {
          resource_type: resourceType, type: deliveryType, to_type: 'authenticated', invalidate: true,
        });
      } catch (error) {
        if (error.http_code !== 404) throw error;
        // The Cloudinary step may have succeeded before an earlier database update failed.
        asset = await cloudinary.api.resource(publicId, { resource_type: resourceType, type: 'authenticated' });
      }
      if (asset.type !== 'authenticated' || !asset.secure_url?.includes('/authenticated/')) {
        throw new Error('The storage provider did not confirm authenticated delivery.');
      }
      await pool.query(`
        UPDATE ${table} SET cloudinary_url = $3
        WHERE cloudinary_public_id = $1 AND ${resourceTypeColumn} = $2
          AND cloudinary_url NOT LIKE '%/authenticated/%'
          AND (cloudinary_url LIKE '%/private/%') = ($4 = 'private')`,
      [publicId, resourceType, asset.secure_url, deliveryType]);
      migrated += 1;
    } catch (error) {
      failed += 1;
      console.error(`Could not protect one ${assetLabel} asset (${error.http_code || error.code || error.name}).`);
    }
  }
  console.log(`Protected ${migrated} asset(s). ${failed} failed.`);
  if (failed) process.exitCode = 1;
}

protectStudentFiles().catch((error) => {
  console.error('Could not migrate student file assets:', error.code || error.name);
  process.exitCode = 1;
}).finally(() => pool.end());
