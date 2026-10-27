// src/api/index.ts
import { Hono, type Context } from 'hono'
import { z } from 'zod'
import { and, desc, eq, inArray } from 'drizzle-orm'
import { auth } from '../auth'
import { _db } from '../db'
import { classScheduleShare, plannerState, user } from '../db/schema'
import { googleCalendarApi } from './google-calendar'

export const api = new Hono().basePath('/api')

// Better Auth owns all /api/auth endpoints (sign-up, sign-in, session, etc.).
api.all('/auth/*', (c) => auth.handler(c.req.raw))
api.route('/google-calendar', googleCalendarApi)

api.get('/health', (c) => c.json({ ok: true, timestamp: Date.now() }))

async function requireUser(c: Context) {
  const session = await auth.api.getSession({ headers: c.req.raw.headers })
  return session?.user ?? null
}

// Keep the authorization decision on the server. Hiding the page in the UI is
// only a convenience; it must never be the thing that protects admin data.
const ADMIN_USERNAME = 'nick'

function isAdmin(currentUser: Awaited<ReturnType<typeof requireUser>>) {
  return currentUser?.username?.toLowerCase() === ADMIN_USERNAME
}

api.get('/admin/users', async (c) => {
  const currentUser = await requireUser(c)
  if (!currentUser) return c.json({ error: 'Sign in required' }, 401)
  if (!isAdmin(currentUser)) return c.json({ error: 'Administrator access required' }, 403)

  const accounts = await _db.select({
    id: user.id,
    username: user.username,
    displayUsername: user.displayUsername,
    name: user.name,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
  }).from(user).orderBy(desc(user.createdAt))
  const accountIds = accounts.map(account => account.id)
  const plannerRows = accountIds.length
    ? await _db.select({ userId: plannerState.userId, updatedAt: plannerState.updatedAt }).from(plannerState).where(inArray(plannerState.userId, accountIds))
    : []
  const plannerByUserId = new Map(plannerRows.map(row => [row.userId, row]))

  return c.json({
    users: accounts.map(account => {
      const planner = plannerByUserId.get(account.id)
      return {
        id: account.id,
        username: account.displayUsername ?? account.username ?? account.name,
        createdAt: account.createdAt.toISOString(),
        updatedAt: account.updatedAt.toISOString(),
        hasPlanner: Boolean(planner),
        plannerUpdatedAt: planner?.updatedAt.toISOString() ?? null,
      }
    }),
  })
})

api.get('/planner', async (c) => {
  const currentUser = await requireUser(c)
  if (!currentUser) return c.json({ error: 'Sign in required' }, 401)

  const [saved] = await _db.select().from(plannerState).where(eq(plannerState.userId, currentUser.id)).limit(1)
  return c.json({ data: saved ? JSON.parse(saved.data) : null, updatedAt: saved?.updatedAt?.toISOString() ?? null })
})

api.put('/planner', async (c) => {
  const currentUser = await requireUser(c)
  if (!currentUser) return c.json({ error: 'Sign in required' }, 401)

  const body = z.object({ data: z.record(z.string(), z.unknown()) }).safeParse(await c.req.json().catch(() => null))
  if (!body.success) return c.json({ error: 'Planner data is invalid' }, 400)

  const now = new Date()
  await _db.insert(plannerState).values({ userId: currentUser.id, data: JSON.stringify(body.data.data), updatedAt: now }).onConflictDoUpdate({
    target: plannerState.userId,
    set: { data: JSON.stringify(body.data.data), updatedAt: now },
  })
  return c.json({ ok: true, updatedAt: now.toISOString() })
})

// Only class meetings and semester dates are shared; coursework stays private.
function classScheduleFrom(data: string | null | undefined) {
  try {
    const parsed = JSON.parse(data ?? '{}') as { courses?: unknown; prefs?: { semesters?: unknown; weekStart?: unknown } }
    return {
      courses: Array.isArray(parsed.courses) ? parsed.courses : [],
      semesters: Array.isArray(parsed.prefs?.semesters) ? parsed.prefs.semesters : [],
      weekStart: typeof parsed.prefs?.weekStart === 'number' ? parsed.prefs.weekStart : 0,
    }
  } catch {
    return { courses: [], semesters: [], weekStart: 0 }
  }
}

api.get('/class-schedules', async (c) => {
  const currentUser = await requireUser(c)
  if (!currentUser) return c.json({ error: 'Sign in required' }, 401)

  const [incomingRows, outgoingRows] = await Promise.all([
    _db.select().from(classScheduleShare).where(eq(classScheduleShare.viewerId, currentUser.id)),
    _db.select().from(classScheduleShare).where(eq(classScheduleShare.ownerId, currentUser.id)),
  ])
  const personIds = [...new Set([...incomingRows.map(row => row.ownerId), ...outgoingRows.map(row => row.viewerId)])]
  const people = personIds.length ? await _db.select().from(user).where(inArray(user.id, personIds)) : []
  const planners = incomingRows.length ? await _db.select().from(plannerState).where(inArray(plannerState.userId, incomingRows.map(row => row.ownerId))) : []
  const peopleById = new Map(people.map(person => [person.id, person]))
  const plannerByUserId = new Map(planners.map(planner => [planner.userId, planner]))
  const nameOf = (id: string) => {
    const person = peopleById.get(id)
    return person?.displayUsername ?? person?.username ?? person?.name ?? 'Student'
  }

  return c.json({
    incoming: incomingRows.map(row => ({ userId: row.ownerId, name: nameOf(row.ownerId), ...classScheduleFrom(plannerByUserId.get(row.ownerId)?.data) })),
    outgoing: outgoingRows.map(row => ({ userId: row.viewerId, name: nameOf(row.viewerId) })),
  })
})

api.post('/class-schedules/shares', async (c) => {
  const currentUser = await requireUser(c)
  if (!currentUser) return c.json({ error: 'Sign in required' }, 401)
  const body = z.object({ username: z.string().trim().min(3).max(30) }).safeParse(await c.req.json().catch(() => null))
  if (!body.success) return c.json({ error: 'Enter a valid username' }, 400)

  const normalized = body.data.username.toLowerCase()
  const [recipient] = await _db.select().from(user).where(eq(user.username, normalized)).limit(1)
  if (!recipient) return c.json({ error: 'No account uses that username' }, 404)
  if (recipient.id === currentUser.id) return c.json({ error: 'You cannot share a schedule with yourself' }, 400)

  await _db.insert(classScheduleShare).values({ ownerId: currentUser.id, viewerId: recipient.id, createdAt: new Date() }).onConflictDoNothing()
  return c.json({ ok: true, user: { userId: recipient.id, name: recipient.displayUsername ?? recipient.username ?? recipient.name } })
})

api.delete('/class-schedules/shares/:userId', async (c) => {
  const currentUser = await requireUser(c)
  if (!currentUser) return c.json({ error: 'Sign in required' }, 401)
  await _db.delete(classScheduleShare).where(and(eq(classScheduleShare.ownerId, currentUser.id), eq(classScheduleShare.viewerId, c.req.param('userId'))))
  return c.json({ ok: true })
})

api.get('/count', async (c) => {
    const fs = await import('node:fs')
    const filePath = './private/count.txt'
    const count = parseInt(await fs.promises.readFile(filePath, 'utf-8').catch(() => '0'))
    return c.json({ count })
})

api.post('/count', async (c) => {
    const fs = await import('node:fs')
    const filePath = './private/count.txt'
    const body = z.object({ incrementBy: z.number().int().min(-100).max(100) }).safeParse(await c.req.json().catch(() => null))
    if (!body.success) return c.json({ error: 'incrementBy must be an integer between -100 and 100' }, 400)
    const currentCount = parseInt(await fs.promises.readFile(filePath, 'utf-8').catch(() => '0'))
    const newCount = currentCount + body.data.incrementBy
    await fs.promises.writeFile(filePath, `${newCount}`)
    return c.json({ count: newCount })
})

export default api
