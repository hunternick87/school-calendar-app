import { betterAuth } from 'better-auth'
import { drizzleAdapter } from '@better-auth/drizzle-adapter'
import { username } from 'better-auth/plugins'
import { _db } from './db'
import * as schema from './db/schema'

export const auth = betterAuth({
  baseURL: process.env.BETTER_AUTH_URL ?? 'http://localhost:3001',
  secret: process.env.BETTER_AUTH_SECRET,
  database: drizzleAdapter(_db, {
    provider: 'sqlite',
    schema,
    camelCase: true,
  }),
  emailAndPassword: { enabled: true },
  plugins: [username({ immutableUsername: true })],
  trustedOrigins: [process.env.BETTER_AUTH_URL ?? 'http://localhost:3001'],
})
