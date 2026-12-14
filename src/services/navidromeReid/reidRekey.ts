/**
 * The SQL half of the Navidrome re-key: rewrite every allowlisted column, one atomic
 * batch per FK cluster.
 *
 * `PRAGMA defer_foreign_keys` is what makes a parent-key update possible at all — without
 * it, rewriting `cached_songs.song_id` fails the instant the first child row is orphaned,
 * before we get to rewrite the child. It defers enforcement to the COMMIT of the
 * transaction it was set in, and each `runAtomicBatchAsync` is its own transaction, so a
 * batch must hold a parent AND every FK child referencing it. That is what `FK_CLUSTERS`
 * encodes; it is a correctness constraint, not a progress-reporting convenience.
 *
 * The pragma resets itself at commit, so it is set fresh inside every batch.
 */

import {
  ARTWORK_TOKEN_COLUMNS,
  FK_CLUSTERS,
  JSON_COLUMNS,
  NEVER_REKEY,
  REID_COLUMNS,
  SONG_ITEM_PREFIX,
  SONG_PREFIXED_COLUMNS,
  type ClusterMember,
} from './reidColumns';
import { ID_MAP_TABLE } from './reidMap';
import { canonicalId } from './canonicalId';
import { remapArtworkToken } from './artworkToken';
import { remapJsonEnvelope } from './jsonEnvelope';
import type { BatchCommand, InternalDb } from '../../store/persistence/db';

/** Rows per batch when rewriting JSON envelopes and artwork tokens row by row. */
const ROW_CHUNK = 250;

/**
 * Legacy envelope columns that exist ON DISK but not in `src/db/schema.ts`, so no
 * generated or schema-derived list can see them.
 *
 * `runLegacyColumnDropIfNeeded` removes them once its backfill has nothing left to do.
 * That drop is idle-staged and USED to be guaranteed to follow this pass; since the pass
 * can now be deferred across sessions (offline, or no confirmed server) the drop may run
 * first. That is safe rather than lucky: `jsonColumnsForThisInstall` probes
 * `PRAGMA table_info` per column, so a dropped column is simply skipped, and the backfill
 * that would have rewritten our values no longer exists once its source column is gone.
 *
 * Where the columns DO still exist, leaving them stale is not cosmetic: the backfill
 * parses the envelope and writes `song_id`, `album_id`, `artist_id`, `cover_art` and
 * `parent` back over the re-keyed values, and listening history has no server copy.
 */
const LEGACY_JSON_COLUMNS: Readonly<Record<string, string>> = {
  scrobble_events: 'song_json',
  pending_scrobble_events: 'song_json',
};

/** `JSON_COLUMNS` plus any legacy envelope column this install still carries. */
async function jsonColumnsForThisInstall(
  db: InternalDb,
): Promise<Record<string, readonly string[]>> {
  const out: Record<string, readonly string[]> = { ...JSON_COLUMNS };
  for (const [table, column] of Object.entries(LEGACY_JSON_COLUMNS)) {
    // eslint-disable-next-line no-await-in-loop
    const info = await db.getAllAsync<{ name: string }>(`PRAGMA table_info("${table}")`);
    if (!info.some((c) => c.name === column)) continue;
    out[table] = [...(out[table] ?? []), column];
  }
  return out;
}

/**
 * Prove the deferred-FK pragma actually works on this build before touching real data.
 *
 * The fourteen-case spike that justified this design ran better-sqlite3 3.53.3; the device
 * runs op-SQLite 3.51.3, a different build with a different threading model. Rather than
 * leave that as a gate someone has to remember, the pass checks it against a scratch table
 * every run — a few milliseconds, and it keeps protecting us if an op-SQLite bump ever
 * changes the behaviour.
 *
 * Returns true when a parent-key update with orphaned children survives to COMMIT.
 */
export async function verifyDeferredForeignKeys(db: InternalDb): Promise<boolean> {
  const parent = '_reid_fk_probe_parent';
  const child = '_reid_fk_probe_child';
  try {
    await db.runAsync(`DROP TABLE IF EXISTS ${child};`);
    await db.runAsync(`DROP TABLE IF EXISTS ${parent};`);
    await db.runAsync(`CREATE TABLE ${parent} (id TEXT PRIMARY KEY NOT NULL);`);
    await db.runAsync(
      `CREATE TABLE ${child} (`
      + `pid TEXT NOT NULL REFERENCES ${parent}(id) ON DELETE CASCADE, `
      + 'n INTEGER NOT NULL);',
    );
    await db.runAsync(`INSERT INTO ${parent} (id) VALUES ('old');`);
    await db.runAsync(`INSERT INTO ${child} (pid, n) VALUES ('old', 1);`);

    // The parent update orphans the child mid-batch; only the deferral lets it reach the
    // child update. If the pragma is a no-op here this throws.
    await db.runAtomicBatchAsync([
      ['PRAGMA defer_foreign_keys = ON', []],
      [`UPDATE ${parent} SET id = 'new' WHERE id = 'old'`, []],
      [`UPDATE ${child} SET pid = 'new' WHERE pid = 'old'`, []],
    ] as BatchCommand[]);

    const row = await db.getFirstAsync<{ n: number }>(
      `SELECT COUNT(*) AS n FROM ${child} WHERE pid = 'new'`,
    );
    return (row?.n ?? 0) === 1;
  } catch {
    return false;
  } finally {
    await db.runAsync(`DROP TABLE IF EXISTS ${child};`).catch(() => undefined);
    await db.runAsync(`DROP TABLE IF EXISTS ${parent};`).catch(() => undefined);
  }
}

/**
 * The plain-column updates for one cluster member: its allowlisted, non-artwork columns,
 * narrowed to `only` when the table spans more than one cluster.
 */
function plainColumnCommands(member: ClusterMember): BatchCommand[] {
  const { table, only } = member;
  const artwork = new Set(ARTWORK_TOKEN_COLUMNS[table] ?? []);
  const scoped = only === undefined
    ? (REID_COLUMNS[table] ?? [])
    : (REID_COLUMNS[table] ?? []).filter((c) => only.includes(c));
  const commands = scoped
    .filter((c) => !artwork.has(c) && !(`${table}.${c}` in NEVER_REKEY))
    .map((column) => [
      `UPDATE OR IGNORE "${table}" SET "${column}" = `
      + `(SELECT new_id FROM ${ID_MAP_TABLE} WHERE old_id = "${table}"."${column}") `
      + `WHERE "${column}" IN (SELECT old_id FROM ${ID_MAP_TABLE})`,
      [],
    ] as BatchCommand);

  // A single-song download keys its item as `song:<songId>`, so the statement above
  // cannot see the id inside it. Re-emit the prefix around the mapped id. `substr` is
  // 1-based, hence prefix length + 1.
  const offset = SONG_ITEM_PREFIX.length + 1;
  for (const column of SONG_PREFIXED_COLUMNS[table] ?? []) {
    if (only !== undefined && !only.includes(column)) continue;
    commands.push([
      `UPDATE OR IGNORE "${table}" SET "${column}" = '${SONG_ITEM_PREFIX}' || `
      + `(SELECT new_id FROM ${ID_MAP_TABLE} `
      + `  WHERE old_id = substr("${table}"."${column}", ${offset})) `
      + `WHERE "${column}" LIKE '${SONG_ITEM_PREFIX}%' `
      + `AND substr("${column}", ${offset}) IN (SELECT old_id FROM ${ID_MAP_TABLE})`,
      [],
    ] as BatchCommand);
  }
  return commands;
}

/**
 * Rewrite every plain id column, one batch per FK cluster.
 *
 * `UPDATE OR IGNORE` is the duplicate policy: where a re-synced row already holds the
 * canonical id, the update silently skips rather than failing the whole batch on the
 * primary key. Existing row wins. The rows it skipped are then stale duplicates, which
 * {@link deleteSupersededRows} removes.
 */
export async function rekeyPlainColumns(db: InternalDb): Promise<void> {
  for (const cluster of FK_CLUSTERS) {
    const commands: BatchCommand[] = [['PRAGMA defer_foreign_keys = ON', []]];
    for (const member of cluster) commands.push(...plainColumnCommands(member));
    if (commands.length === 1) continue;
    // eslint-disable-next-line no-await-in-loop
    await db.runAtomicBatchAsync(commands);
  }
}

/**
 * Drop lyrics held under an old id when the canonical id already has them. Runs BEFORE
 * {@link rekeyPlainColumns}: `UPDATE OR IGNORE` would leave the old `lyrics` row in place
 * but still move its `lyric_lines` beyond the canonical set's length, grafting a tail onto
 * the canonical lyrics. The old lines cascade with their parent. Duplicate "none found"
 * markers go the same way.
 */
export async function deleteLyricsSupersededByCanonical(db: InternalDb): Promise<void> {
  const superseded = (table: string): BatchCommand => [
    `DELETE FROM "${table}" `
    + `WHERE song_id IN (SELECT old_id FROM ${ID_MAP_TABLE}) `
    + 'AND EXISTS ('
    + `  SELECT 1 FROM "${table}" canonical `
    + `  WHERE canonical.song_id = (SELECT new_id FROM ${ID_MAP_TABLE} `
    + `                             WHERE old_id = "${table}".song_id))`,
    [],
  ];
  await db.runAtomicBatchAsync([superseded('lyrics'), superseded('lyrics_absent')]);
}

/**
 * Remove rows the re-key could not move because the canonical id was already taken.
 *
 * Only the tables with a re-keyed single-column primary key can strand a row this way. A row
 * still holding a mapped old id after the update is one `UPDATE OR IGNORE` skipped, and its
 * content is a duplicate of the row that won.
 */
export async function deleteSupersededRows(db: InternalDb): Promise<number> {
  let removed = 0;

  // Two shapes of stranded link row, both from `UPDATE OR IGNORE` declining to move a
  // row onto a key that already exists. Left in place, each one still points at a
  // `cached_songs` row we are about to delete — and that FK is the DDL's only
  // ON DELETE no action, so the delete would throw at COMMIT.
  //
  // Clear stranded link rows FIRST. `cached_item_songs` has UNIQUE(item_id, song_id), so
  // an item holding both the old and the new id for one song — edges (I, 1, old) and
  // (I, 2, new) where old maps to new — makes `UPDATE OR IGNORE` skip the first edge. It
  // is then still pointing at a `cached_songs` row we are about to delete, and that FK is
  // the DDL's only ON DELETE no action, so the delete below would throw at COMMIT.
  // The surviving edge already carries the canonical id, so the stranded one is redundant.
  await db.runAtomicBatchAsync([
    ['PRAGMA defer_foreign_keys = ON', []],
    [
      'DELETE FROM cached_item_songs '
      + `WHERE song_id IN (SELECT old_id FROM ${ID_MAP_TABLE}) `
      + 'AND EXISTS ('
      + '  SELECT 1 FROM cached_item_songs peer '
      + '  WHERE peer.item_id = cached_item_songs.item_id '
      + `  AND peer.song_id = (SELECT new_id FROM ${ID_MAP_TABLE} `
      + '                      WHERE old_id = cached_item_songs.song_id))',
      [],
    ],
    // The other shape: PK is (item_id, position), so an item downloaded under both the old
    // and the canonical id keeps whichever positions already existed under the canonical
    // one. The survivors carry the same songs, so the stranded rows are redundant.
    [
      'DELETE FROM cached_item_songs '
      + `WHERE item_id IN (SELECT old_id FROM ${ID_MAP_TABLE})`,
      [],
    ],
  ] as BatchCommand[]);

  // `mbid_overrides` and `scrobble_exclusions` have composite PKs on (type, entity_id), so
  // they can strand too. Nothing cascades from them, so a stranded row is not dangerous —
  // it is a user-authored correction that has quietly stopped applying, which is worth
  // removing and counting rather than leaving to rot.
  for (const [table, key] of [
    ['cached_songs', 'song_id'],
    ['cached_items', 'item_id'],
    ['cached_artists', 'artist_id'],
    ['mbid_overrides', 'entity_id'],
    ['scrobble_exclusions', 'entity_id'],
  ] as const) {
    // eslint-disable-next-line no-await-in-loop
    const row = await db.getFirstAsync<{ n: number }>(
      `SELECT COUNT(*) AS n FROM "${table}" WHERE "${key}" IN (SELECT old_id FROM ${ID_MAP_TABLE})`,
    );
    const n = row?.n ?? 0;
    if (n === 0) continue;
    // eslint-disable-next-line no-await-in-loop
    await db.runAtomicBatchAsync([
      ['PRAGMA defer_foreign_keys = ON', []],
      [`DELETE FROM "${table}" WHERE "${key}" IN (SELECT old_id FROM ${ID_MAP_TABLE})`, []],
    ] as BatchCommand[]);
    removed += n;
  }
  return removed;
}

/**
 * Rewrite the artwork tokens and JSON envelopes, which cannot be done in SQL because the
 * id is embedded in a larger string.
 *
 * Addressed by ROWID rather than by the row's own key: the plain-column pass has already
 * rewritten those keys, so reading them back would mean tracking which value each row now
 * holds. ROWID is stable across an UPDATE and needs no bookkeeping.
 */
export async function rekeyEmbeddedIds(
  db: InternalDb,
  onProgress?: (done: number, total: number) => void,
): Promise<number> {
  // `canonicalId` directly, NOT the pre-built map. The map is built from the plain
  // columns, and an envelope can hold ids that exist in no column: `cached_items.raw_json`
  // carries `artists[]`, but `cached_albums` has only a single `artist_id`, so a featured
  // album artist appears nowhere else. Rows still on the legacy metadata shape are worse —
  // until `runLegacyMetadataConversion` promotes them the envelope is the ONLY source of
  // their artist and album ids, and the promotion would later write the stale values into
  // the re-keyed columns. The walk is key-allowlisted, so only genuine id fields reach
  // this, which is the same exposure the plain columns already have.
  const lookup = (id: string): string | undefined => {
    const next = canonicalId(id);
    return next === id ? undefined : next;
  };
  const json = await jsonColumnsForThisInstall(db);
  const tables = new Set([...Object.keys(ARTWORK_TOKEN_COLUMNS), ...Object.keys(json)]);
  let rewritten = 0;
  let seen = 0;

  // A rough total for the progress bar; exactness is not worth a second pass.
  let total = 0;
  for (const table of tables) {
    // eslint-disable-next-line no-await-in-loop
    const row = await db.getFirstAsync<{ n: number }>(`SELECT COUNT(*) AS n FROM "${table}"`);
    total += row?.n ?? 0;
  }

  for (const table of tables) {
    const artwork = ARTWORK_TOKEN_COLUMNS[table] ?? [];
    const jsonCols = json[table] ?? [];
    const columns = [...artwork, ...jsonCols];
    if (columns.length === 0) continue;

    const select = columns.map((c) => `"${c}"`).join(', ');
    let after = 0;
    for (;;) {
      // eslint-disable-next-line no-await-in-loop
      const rows = await db.getAllAsync<Record<string, unknown>>(
        `SELECT rowid AS _rid, ${select} FROM "${table}" WHERE rowid > ? ORDER BY rowid LIMIT ?`,
        [after, ROW_CHUNK],
      );
      if (rows.length === 0) break;

      const commands: BatchCommand[] = [];
      for (const row of rows) {
        const sets: string[] = [];
        const values: unknown[] = [];
        for (const column of artwork) {
          const current = row[column];
          if (typeof current !== 'string') continue;
          const next = remapArtworkToken(current, lookup);
          if (next !== current) { sets.push(`"${column}" = ?`); values.push(next); }
        }
        for (const column of jsonCols) {
          const current = row[column];
          if (typeof current !== 'string') continue;
          const next = remapJsonEnvelope(current, lookup);
          if (next !== current) { sets.push(`"${column}" = ?`); values.push(next); }
        }
        if (sets.length === 0) continue;
        commands.push([
          `UPDATE "${table}" SET ${sets.join(', ')} WHERE rowid = ?`,
          [...values, row._rid],
        ] as BatchCommand);
      }

      if (commands.length > 0) {
        // eslint-disable-next-line no-await-in-loop
        await db.runAtomicBatchAsync(commands);
        rewritten += commands.length;
      }
      after = Number(rows[rows.length - 1]._rid);
      seen += rows.length;
      onProgress?.(seen, total);
      // eslint-disable-next-line no-await-in-loop
      await new Promise((resolve) => { setTimeout(resolve, 0); });
    }
  }

  return rewritten;
}
