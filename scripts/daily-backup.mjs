// A local opt-in scheduler. Backups are never uploaded or silently deleted.
export function createDailyBackup({ enabled, lastBackupAt, backup, status, now = Date.now }) {
  let last = Number.isFinite(Date.parse(lastBackupAt)) ? Date.parse(lastBackupAt) : 0;
  let busy = false;
  return async function check() {
    if (!enabled || busy || (last && now() - last < 86400000)) return;
    busy = true;
    try {
      await backup();
      last = now();
      await status({ lastBackupAt: new Date(last).toISOString(), backupState: 'ready' });
    } catch {
      // Backup failure is visible but must not stop the currently healthy app.
      await status({ backupState: 'failed' });
    } finally { busy = false; }
  };
}
