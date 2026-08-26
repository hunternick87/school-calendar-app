import { integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core'

// Kept for compatibility with the starter project's original table. New
// accounts are stored in `user`, which is Better Auth's expected model name.
export const usersTable = sqliteTable('users', {
  id: text().primaryKey(),
  name: text().notNull(),
})

export const user = sqliteTable('user', {
  id: text().primaryKey(),
  name: text().notNull(),
  email: text().notNull().unique(),
  emailVerified: integer({ mode: 'boolean' }).notNull(),
  image: text(),
  username: text().unique(),
  displayUsername: text(),
  createdAt: integer({ mode: 'timestamp' }).notNull(),
  updatedAt: integer({ mode: 'timestamp' }).notNull(),
})

export const session = sqliteTable('session', {
  id: text().primaryKey(),
  expiresAt: integer({ mode: 'timestamp' }).notNull(),
  token: text().notNull().unique(),
  createdAt: integer({ mode: 'timestamp' }).notNull(),
  updatedAt: integer({ mode: 'timestamp' }).notNull(),
  ipAddress: text(),
  userAgent: text(),
  userId: text().notNull().references(() => user.id, { onDelete: 'cascade' }),
})

export const account = sqliteTable('account', {
  id: text().primaryKey(),
  accountId: text().notNull(),
  providerId: text().notNull(),
  issuer: text(),
  userId: text().notNull().references(() => user.id, { onDelete: 'cascade' }),
  accessToken: text(),
  refreshToken: text(),
  idToken: text(),
  accessTokenExpiresAt: integer({ mode: 'timestamp' }),
  refreshTokenExpiresAt: integer({ mode: 'timestamp' }),
  scope: text(),
  password: text(),
  createdAt: integer({ mode: 'timestamp' }).notNull(),
  updatedAt: integer({ mode: 'timestamp' }).notNull(),
})

export const verification = sqliteTable('verification', {
  id: text().primaryKey(),
  identifier: text().notNull(),
  value: text().notNull(),
  expiresAt: integer({ mode: 'timestamp' }).notNull(),
  createdAt: integer({ mode: 'timestamp' }),
  updatedAt: integer({ mode: 'timestamp' }),
})

// A single JSON document per user keeps the current planner model flexible
// while all reads and writes still go through the authenticated server.
export const plannerState = sqliteTable('planner_state', {
  userId: text().primaryKey().references(() => user.id, { onDelete: 'cascade' }),
  data: text().notNull(),
  updatedAt: integer({ mode: 'timestamp' }).notNull(),
})

// Sharing is deliberately one-way: the owner chooses each viewer, and only
// that owner's class-meeting data is exposed through the shared-schedule API.
export const classScheduleShare = sqliteTable('class_schedule_share', {
  ownerId: text().notNull().references(() => user.id, { onDelete: 'cascade' }),
  viewerId: text().notNull().references(() => user.id, { onDelete: 'cascade' }),
  createdAt: integer({ mode: 'timestamp' }).notNull(),
}, table => [uniqueIndex('class_schedule_share_owner_viewer_unique').on(table.ownerId, table.viewerId)])

// A school Google account is an optional, read-only calendar source. Tokens
// are encrypted by the API before they reach this table.
export const googleCalendarConnection = sqliteTable('google_calendar_connection', {
  userId: text().primaryKey().references(() => user.id, { onDelete: 'cascade' }),
  email: text().notNull(),
  accessToken: text().notNull(),
  refreshToken: text().notNull(),
  accessTokenExpiresAt: integer({ mode: 'timestamp' }).notNull(),
  selectedCalendarIds: text().notNull().default('[]'),
  createdAt: integer({ mode: 'timestamp' }).notNull(),
  updatedAt: integer({ mode: 'timestamp' }).notNull(),
})
