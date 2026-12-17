// Invoke regularly from a trusted worker. The saved cadence determines when a copy is due.
// No web endpoint. Dry runs never create archives or update the application.
const path = require('node:path');
const fs = require('node:fs/promises');
const child = require('node:child_process');
const { randomUUID, createHash } = require('node:crypto');
const db = require('../backend/src/db');
const invoice = require('../backend/src/invoice');
const archives = require('../backend/src/archives');
const ops = require('../backend/src/operations');

async function saveFolder(folder, bytes) {
  if (!folder || !path.isAbsolute(folder)) throw new Error('Use a pre-existing private archive directory.');
  const directory = await fs.realpath(folder);
  const project = await fs.realpath(path.resolve(__dirname, '..'));
  const relative = path.relative(project, directory);
  if (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep) &&
      !(process.env.NODE_ENV === 'test' && relative.startsWith('.audit-test-'))) {
    throw new Error('Do not put archives under the application or its web root.');
  }
  const file = path.join(directory, `quotedesk-${new Date().toISOString().slice(0,10)}-${randomUUID()}.qdb`);
  await fs.writeFile(file + '.tmp', bytes, { flag: 'wx', mode: 0o600 });
  await fs.rename(file + '.tmp', file);
  return fs.readFile(file);
}

// Optional CLI-only storage, e.g. an operator's Google Drive or MEGA remote.
// No shell, browser-supplied path, account registration or directory sync.
// Only the encrypted bytes are piped to the tool. Never pass the passphrase,
// database configuration, admin settings or mail credentials to the child.
function saveRemote(bytes) {
  const binary = process.env.QD_RCLONE_PATH || '';
  const remote = process.env.QD_ARCHIVE_REMOTE || '';
  if (!path.isAbsolute(binary) || !/^rclone(?:\.exe)?$/i.test(path.basename(binary)) || !/^[a-z][a-z\d_-]{1,47}$/i.test(remote)) {
    throw new Error('Configure an absolute rclone executable and an existing named backup remote.');
  }
  const env = {};
  for (const name of ['SystemRoot', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'XDG_CONFIG_HOME', 'TEMP', 'TMP', 'TMPDIR']) {
    if (process.env[name]) env[name] = process.env[name];
  }
  const object = `${remote}:QuoteDesk/quotedesk-${new Date().toISOString().slice(0,10)}-${randomUUID()}.qdb`;
  const transfer = (operation, input) => {
    const args = [operation, object, '--ask-password=false', '--retries=1', '--low-level-retries=1'];
    if (input) args.push(`--size=${input.length}`);
    const result = child.spawnSync(binary, args, {
      env, input, windowsHide:true, shell:false, timeout:11000, maxBuffer:bytes.length + 1024,
      stdio:['pipe', 'pipe', 'ignore'],
    });
    if (result.error || result.status !== 0) throw new Error('Remote archive transfer not confirmed. Check the worker and provider.');
    return result.stdout;
  };
  transfer('rcat', bytes);
  return transfer('cat');
}

async function execute({ apply = false } = {}) {
  if (apply && db.storage === 'file' && process.env.QD_OFFLINE_FILE_STORE !== '1') {
    throw new Error('Stop the local app before a file store backup.');
  }
  return db.requestScope(async () => {
    try {
      await db.init({ lock: apply });
      const store = db.load();
      const plan = archives.status(store);
      if (!apply || !plan.due || plan.policy === 'manual') {
        return { applied: false, due: plan.due, policy: plan.policy, eligible: plan.eligible,
          next: plan.next, lastVerified: plan.last?.at || null };
      }
      const target = process.env.QD_ARCHIVE_TARGET;
      const phrase = process.env.QD_ARCHIVE_PASSPHRASE;
      const database = ['database', 'both'].includes(target);
      const folder = ['folder', 'both'].includes(target);
      const remote = target === 'remote';
      if ((!database && !folder && !remote) || (database && db.storage !== 'supabase')) throw new Error('Select a supported private target.');
      if (plan.policy === 'prune' && (!database || process.env.QD_PRUNE_DISCARDED !== '1')) {
        throw new Error('Cleanup requires database read-back and operator permission.');
      }
      const { pack, readArchive } = await import('../frontend/js/backup.js');
      const started = new Date().toISOString();
      invoice.applySettings(store.settings.company);
      const source = archives.snapshot();
      const file = await pack(source, phrase);
      const original = Buffer.from(await file.arrayBuffer());
      async function verify(copy) {
        if (!original.equals(copy)) throw new Error('Archive read-back did not match.');
        const { records, summary } = await readArchive(new Blob([copy]), phrase);
        if (!summary.reconciled || JSON.stringify(records) !== JSON.stringify(source)) throw new Error('Unverified backup.');
      }
      if (folder) await verify(await saveFolder(process.env.QD_ARCHIVE_DIR, original));
      if (remote) await verify(saveRemote(original));
      if (database) {
        const id = await db.saveArchive(original.toString('base64'));
        await verify(Buffer.from(await db.readArchive(id), 'base64'));
      }
      const ids = plan.policy === 'prune' ? new Set(archives.discarded(store, Date.parse(started)).map(q => q.id)) : new Set();
      if (ids.size) store.quotes = store.quotes.filter(q => !ids.has(q.id));
      const at = new Date().toISOString();
      const digest = createHash('sha256').update(original).digest('hex');
      store.archiveRun = { at, target, digest, bytes: original.length, removed: ids.size, ...source.manifest };
      ops.audit(store, 'backup', `Encrypted ${target} copy verified; ${ids.size} old discarded drafts removed`);
      ops.activity(store, { started, actor: 'Scheduled worker', action: 'archive read-back', record: '', ip: '' }, 'Verified');
      db.save();
      await db.settle();
      return { applied: true, target, digest, removed: ids.size };
    } finally {
      await db.release();
    }
  });
}
module.exports = { execute };
if (require.main === module) {
  const apply = process.argv.length === 3 && process.argv[2] === '--apply';
  execute({ apply }).then(result => console.log(JSON.stringify(result))).catch(() => {
    console.error('Archive not confirmed. Check the target, passphrase, permissions and available space.');
    process.exitCode = 1;
  });
}
