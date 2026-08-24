import 'dotenv/config'
import * as table from './schema'
import { DBTable } from './db_table'

import { createClient } from '@libsql/client';
import { drizzle } from 'drizzle-orm/libsql';

const client = createClient({ url: process.env.DATABASE_URL ?? 'file:local.db' });
const db = drizzle(client);

class DB {
  users = new DBTable(db, table.usersTable)
}

const dbInstance = new DB()
export { db as _db, dbInstance as db }
export default dbInstance
