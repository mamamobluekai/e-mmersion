const path = require('node:path');
const { pipeline } = require('node:stream/promises');

module.exports = (getFile) => async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  try {
    const file = await getFile(req.user.id, req.params.key, req.params.documentId);
    const source = file.cloudinary_url || file.file_path || '';
    const remote = URL.canParse(source) ? new URL(source) : null;
    const name = path.basename(file.original_name || 'requirement');
    if (remote?.origin === 'https://res.cloudinary.com' && !remote.username && !remote.password) {
      const response = await fetch(remote, { redirect: 'error', signal: AbortSignal.timeout(30000) });
      if (response.ok && response.body) {
        res.attachment(name).type('application/octet-stream').set('X-Content-Type-Options', 'nosniff');
        await pipeline(response.body, res);
        return;
      }
      await response.body?.cancel();
    }
    const localName = /^\/?uploads\/requirements\/([^/\\]+)$/.exec(source)?.[1];
    if (localName && localName !== '.' && localName !== '..') {
      res.download(localName, name, { root: path.join(__dirname, '../uploads/requirements'), dotfiles: 'deny' }, (error) => {
        if (error && !res.headersSent) res.status(404).json({ error: 'File not found.' });
      });
      return;
    }
    res.status(404).json({ error: 'File not found.' });
  } catch (error) {
    if (!res.headersSent && !res.destroyed) res.status(error.status || 502).json({ error: error.status ? error.message : 'Could not load the file.' });
  }
};
