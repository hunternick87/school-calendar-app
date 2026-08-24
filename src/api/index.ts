// src/api/index.ts
import { Hono, type Context } from 'hono'
import { z } from 'zod'
import { eq } from 'drizzle-orm'
import { auth } from '../auth'
import { _db } from '../db'
import { plannerState } from '../db/schema'

export const api = new Hono().basePath('/api')

// Better Auth owns all /api/auth endpoints (sign-up, sign-in, session, etc.).
api.all('/auth/*', (c) => auth.handler(c.req.raw))

api.get('/health', (c) => c.json({ ok: true, timestamp: Date.now() }))

async function requireUser(c: Context) {
  const session = await auth.api.getSession({ headers: c.req.raw.headers })
  return session?.user ?? null
}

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
