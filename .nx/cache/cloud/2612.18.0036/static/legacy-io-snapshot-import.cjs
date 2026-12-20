// Executed in a separate process. Closing a second SQLite library's handle in Nx's process
// would release the POSIX locks held by its native database connection.
const { DatabaseSync } = require('node:sqlite');

function supportsLegacyTables(db) {
  const columns = (table) =>
    db
      .prepare('SELECT name, type, pk FROM pragma_table_info(?) ORDER BY cid')
      .all(table)
      .map(({ name, type, pk }) => `${name}:${type}:${pk}`)
      .join(',');
  return (
    columns('io_snapshot_versions') ===
      'commit_sha:TEXT:1,fetched_at:INTEGER:2,tasks:INTEGER:0' &&
    columns('io_snapshot_entries') ===
      'commit_sha:TEXT:1,fetched_at:INTEGER:2,task_id:TEXT:3,entry:TEXT:0'
  );
}

const [targetPath, stagedPath, commit, count] = process.argv.slice(2);
const taskCount = Number(count);
const target = new DatabaseSync(targetPath);
try {
  target.exec('PRAGMA busy_timeout = 10000');
  if (supportsLegacyTables(target)) {
    target.prepare('ATTACH DATABASE ? AS staged').run(stagedPath);
    target.exec('BEGIN IMMEDIATE');
    let fetchedAt;
    try {
      const previous = target
        .prepare(
          'SELECT MAX(fetched_at) AS latest FROM io_snapshot_versions WHERE commit_sha = ?',
        )
        .get(commit)?.latest;
      fetchedAt = Math.max(Date.now(), Number(previous ?? 0) + 1);
      target
        .prepare(
          'INSERT INTO io_snapshot_versions (commit_sha, fetched_at, tasks) VALUES (?, ?, ?)',
        )
        .run(commit, fetchedAt, taskCount);
      const copied = target
        .prepare(
          'INSERT INTO io_snapshot_entries (commit_sha, fetched_at, task_id, entry) ' +
            'SELECT ?, ?, task_id, entry FROM staged.io_snapshot_entries',
        )
        .run(commit, fetchedAt);
      if (Number(copied.changes) !== taskCount)
        throw new Error('Incomplete Ultracache import');
      target.exec('COMMIT');
    } catch (error) {
      target.exec('ROLLBACK');
      throw error;
    }
    process.stdout.write(String(fetchedAt));
  }
} finally {
  target.close();
}
