import { Hono, type Context } from 'hono'
import { eq } from 'drizzle-orm'
import { z } from 'zod'
import { auth } from '../auth'
import { _db } from '../db'
import { googleCalendarConnection } from '../db/schema'

type GoogleConnection = typeof googleCalendarConnection.$inferSelect
type GoogleCalendar = { id: string; summary: string; backgroundColor?: string; primary?: boolean; accessRole?: string; selected?: boolean }

export const googleCalendarApi = new Hono()

async function currentUser(c: Context) {
  return (await auth.api.getSession({ headers: c.req.raw.headers }))?.user ?? null
}

const configured = () => Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET)
const redirectUri = (c: Context) => process.env.GOOGLE_REDIRECT_URI || `${new URL(c.req.url).origin}/api/google-calendar/callback`

function cookieValue(c: Context, name: string) {
  return c.req.header('cookie')?.split(';').map(entry => entry.trim()).find(entry => entry.startsWith(`${name}=`))?.slice(name.length + 1)
}

async function encryptionKey() {
  const secret = process.env.BETTER_AUTH_SECRET
  if (!secret) throw new Error('BETTER_AUTH_SECRET is required to protect Google tokens')
  return crypto.subtle.importKey('raw', await crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret)), 'AES-GCM', false, ['encrypt', 'decrypt'])
}

async function protect(value: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const encrypted = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await encryptionKey(), new TextEncoder().encode(value)))
  return `${Buffer.from(iv).toString('base64url')}.${Buffer.from(encrypted).toString('base64url')}`
}

async function reveal(value: string) {
  const [iv, encrypted] = value.split('.')
  if (!iv || !encrypted) throw new Error('Invalid protected token')
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: Buffer.from(iv, 'base64url') }, await encryptionKey(), Buffer.from(encrypted, 'base64url'))
  return new TextDecoder().decode(plain)
}

async function connectionFor(userId: string) {
  return (await _db.select().from(googleCalendarConnection).where(eq(googleCalendarConnection.userId, userId)).limit(1))[0] ?? null
}

async function usableAccessToken(connection: GoogleConnection) {
  if (connection.accessTokenExpiresAt.getTime() > Date.now() + 60_000) return reveal(connection.accessToken)
  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: process.env.GOOGLE_CLIENT_ID!,
      client_secret: process.env.GOOGLE_CLIENT_SECRET!,
      refresh_token: await reveal(connection.refreshToken),
      grant_type: 'refresh_token',
    }),
  })
  const body = await response.json() as { access_token?: string; expires_in?: number; error_description?: string }
  if (!response.ok || !body.access_token) throw new Error(body.error_description ?? 'Google authorization needs to be renewed')
  const expiresAt = new Date(Date.now() + (body.expires_in ?? 3600) * 1000)
  await _db.update(googleCalendarConnection).set({ accessToken: await protect(body.access_token), accessTokenExpiresAt: expiresAt, updatedAt: new Date() }).where(eq(googleCalendarConnection.userId, connection.userId))
  return body.access_token
}

async function googleJson<T>(connection: GoogleConnection, url: string) {
  const response = await fetch(url, { headers: { Authorization: `Bearer ${await usableAccessToken(connection)}` } })
  const body = await response.json() as T & { error?: { message?: string } }
  if (!response.ok) throw new Error(body.error?.message ?? 'Google Calendar request failed')
  return body
}

googleCalendarApi.get('/status', async c => {
  const user = await currentUser(c)
  if (!user) return c.json({ error: 'Sign in required' }, 401)
  const connection = await connectionFor(user.id)
  return c.json({ configured: configured(), connected: Boolean(connection), email: connection?.email ?? null, selectedCalendarIds: connection ? JSON.parse(connection.selectedCalendarIds) : [] })
})

googleCalendarApi.get('/connect', async c => {
  const user = await currentUser(c)
  if (!user) return c.json({ error: 'Sign in required' }, 401)
  if (!configured()) return c.json({ error: 'Google Calendar has not been configured on this server' }, 503)
  const state = crypto.randomUUID()
  c.header('Set-Cookie', `google_calendar_state=${state}; Path=/api/google-calendar; HttpOnly; SameSite=Lax; Max-Age=600${new URL(c.req.url).protocol === 'https:' ? '; Secure' : ''}`)
  const query = new URLSearchParams({
    client_id: process.env.GOOGLE_CLIENT_ID!, redirect_uri: redirectUri(c), response_type: 'code',
    scope: 'openid email https://www.googleapis.com/auth/calendar.readonly', access_type: 'offline',
    prompt: 'consent', include_granted_scopes: 'true', state,
  })
  return c.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${query}`)
})

googleCalendarApi.get('/callback', async c => {
  const user = await currentUser(c)
  const state = c.req.query('state')
  const code = c.req.query('code')
  const base = new URL('/', c.req.url)
  if (!user || !code || !state || cookieValue(c, 'google_calendar_state') !== state) {
    base.searchParams.set('googleCalendar', 'error')
    return c.redirect(base.toString())
  }
  try {
    const response = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ code, client_id: process.env.GOOGLE_CLIENT_ID!, client_secret: process.env.GOOGLE_CLIENT_SECRET!, redirect_uri: redirectUri(c), grant_type: 'authorization_code' }),
    })
    const tokens = await response.json() as { access_token?: string; refresh_token?: string; expires_in?: number; error_description?: string }
    if (!response.ok || !tokens.access_token) throw new Error(tokens.error_description ?? 'Google did not complete authorization')
    const previous = await connectionFor(user.id)
    const refreshToken = tokens.refresh_token ?? (previous ? await reveal(previous.refreshToken) : null)
    if (!refreshToken) throw new Error('Google did not return offline access')
    const profileResponse = await fetch('https://openidconnect.googleapis.com/v1/userinfo', { headers: { Authorization: `Bearer ${tokens.access_token}` } })
    const profile = await profileResponse.json() as { email?: string }
    if (!profileResponse.ok || !profile.email) throw new Error('Could not read the connected account')
    const now = new Date()
    await _db.insert(googleCalendarConnection).values({
      userId: user.id, email: profile.email, accessToken: await protect(tokens.access_token), refreshToken: await protect(refreshToken),
      accessTokenExpiresAt: new Date(Date.now() + (tokens.expires_in ?? 3600) * 1000), selectedCalendarIds: previous?.selectedCalendarIds ?? '[]', createdAt: previous?.createdAt ?? now, updatedAt: now,
    }).onConflictDoUpdate({ target: googleCalendarConnection.userId, set: { email: profile.email, accessToken: await protect(tokens.access_token), refreshToken: await protect(refreshToken), accessTokenExpiresAt: new Date(Date.now() + (tokens.expires_in ?? 3600) * 1000), updatedAt: now } })
    base.searchParams.set('googleCalendar', 'connected')
  } catch {
    base.searchParams.set('googleCalendar', 'error')
  }
  c.header('Set-Cookie', 'google_calendar_state=; Path=/api/google-calendar; HttpOnly; SameSite=Lax; Max-Age=0')
  return c.redirect(base.toString())
})

googleCalendarApi.get('/calendars', async c => {
  const user = await currentUser(c)
  if (!user) return c.json({ error: 'Sign in required' }, 401)
  const connection = await connectionFor(user.id)
  if (!connection) return c.json({ error: 'Connect Google Calendar first' }, 404)
  try {
    const data = await googleJson<{ items?: GoogleCalendar[] }>(connection, 'https://www.googleapis.com/calendar/v3/users/me/calendarList?minAccessRole=reader&showHidden=false')
    const selected = new Set<string>(JSON.parse(connection.selectedCalendarIds))
    return c.json({ calendars: (data.items ?? []).map(calendar => ({ ...calendar, selected: selected.has(calendar.id) })) })
  } catch (error) { return c.json({ error: error instanceof Error ? error.message : 'Could not load calendars' }, 502) }
})

googleCalendarApi.put('/calendars', async c => {
  const user = await currentUser(c)
  if (!user) return c.json({ error: 'Sign in required' }, 401)
  const body = z.object({ calendarIds: z.array(z.string().min(1)).max(50) }).safeParse(await c.req.json().catch(() => null))
  if (!body.success) return c.json({ error: 'Calendar selection is invalid' }, 400)
  await _db.update(googleCalendarConnection).set({ selectedCalendarIds: JSON.stringify([...new Set(body.data.calendarIds)]), updatedAt: new Date() }).where(eq(googleCalendarConnection.userId, user.id))
  return c.json({ ok: true })
})

googleCalendarApi.get('/events', async c => {
  const user = await currentUser(c)
  if (!user) return c.json({ error: 'Sign in required' }, 401)
  const connection = await connectionFor(user.id)
  if (!connection) return c.json({ events: [], calendars: [] })
  const calendarIds = JSON.parse(connection.selectedCalendarIds) as string[]
  if (!calendarIds.length) return c.json({ events: [], calendars: [] })
  const timeMin = c.req.query('timeMin') ?? new Date(Date.now() - 370 * 86400000).toISOString()
  const timeMax = c.req.query('timeMax') ?? new Date(Date.now() + 740 * 86400000).toISOString()
  try {
    const list = await googleJson<{ items?: GoogleCalendar[] }>(connection, 'https://www.googleapis.com/calendar/v3/users/me/calendarList?minAccessRole=reader&showHidden=false')
    const calendars = (list.items ?? []).filter(calendar => calendarIds.includes(calendar.id))
    const results = await Promise.all(calendars.map(async calendar => {
      const params = new URLSearchParams({ timeMin, timeMax, singleEvents: 'true', orderBy: 'startTime', maxResults: '2500' })
      const data = await googleJson<{ items?: Array<{ id: string; status?: string; summary?: string; description?: string; location?: string; htmlLink?: string; start?: { date?: string; dateTime?: string }; end?: { date?: string; dateTime?: string } }> }>(connection, `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendar.id)}/events?${params}`)
      return (data.items ?? []).filter(event => event.status !== 'cancelled' && (event.start?.date || event.start?.dateTime)).map(event => ({ ...event, calendarId: calendar.id, calendarName: calendar.summary, color: calendar.backgroundColor ?? '#4285f4' }))
    }))
    return c.json({ calendars, events: results.flat() })
  } catch (error) { return c.json({ error: error instanceof Error ? error.message : 'Could not sync events' }, 502) }
})

googleCalendarApi.delete('/', async c => {
  const user = await currentUser(c)
  if (!user) return c.json({ error: 'Sign in required' }, 401)
  await _db.delete(googleCalendarConnection).where(eq(googleCalendarConnection.userId, user.id))
  return c.json({ ok: true })
})
