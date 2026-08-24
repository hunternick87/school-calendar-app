import path from 'node:path'
import { migrate } from 'drizzle-orm/libsql/migrator'
import { _db } from '.'

let migrationPromise: Promise<void> | undefined

// The container starts with an empty persistent SQLite volume. Running the
// checked-in Drizzle migrations once makes a fresh deploy immediately usable.
export function ensureDatabaseMigrated() {
  migrationPromise ??= migrate(_db, {
    migrationsFolder: path.resolve(process.cwd(), 'drizzle'),
  })
  return migrationPromise
}
