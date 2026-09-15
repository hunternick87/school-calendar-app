import { Link, createFileRoute } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { ArrowLeft, CalendarCheck2, ShieldCheck, UsersRound } from 'lucide-react'
import { authClient } from '../auth-client'

type AdminUser = {
  id: string
  username: string
  createdAt: string
  updatedAt: string
  hasPlanner: boolean
  plannerUpdatedAt: string | null
}

async function fetchAdminUsers(): Promise<{ users: AdminUser[] }> {
  const response = await fetch('/api/admin/users', { credentials: 'include' })
  if (!response.ok) {
    const body = await response.json().catch(() => ({})) as { error?: string }
    throw new Error(body.error ?? 'Could not load admin data')
  }
  return response.json() as Promise<{ users: AdminUser[] }>
}

const formatDate = (value: string) => new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value))

export const Route = createFileRoute('/admin')({ component: AdminPage })

function AdminPage() {
  const { data: sessionData, isPending: sessionLoading } = authClient.useSession()
  const isAdmin = sessionData?.user?.username?.toLowerCase() === 'nick'
  const usersQuery = useQuery({
    queryKey: ['admin-users'],
    queryFn: fetchAdminUsers,
    enabled: Boolean(isAdmin),
  })
  const users = usersQuery.data?.users ?? []
  const planners = users.filter(user => user.hasPlanner).length

  if (sessionLoading) return <main className="admin-shell"><p className="admin-status">Checking access…</p></main>
  if (!isAdmin) return <main className="admin-shell"><section className="admin-denied"><ShieldCheck /><p>Administrator access is restricted to the <strong>nick</strong> account.</p><Link to="/">Return to planner <ArrowLeft /></Link></section></main>

  return <main className="admin-shell">
    <section className="admin-page">
      <header className="admin-header">
        <div className="admin-kicker"><ShieldCheck /> Restricted area</div>
        <div className="admin-title-row"><div><h1>Admin console</h1><p>Account activity for Coursework.</p></div><Link className="admin-back" to="/"><ArrowLeft /> Planner</Link></div>
      </header>

      {usersQuery.isError && <p className="admin-error">{usersQuery.error.message}</p>}
      {usersQuery.isLoading && <p className="admin-status">Loading accounts…</p>}
      {usersQuery.data && <>
        <div className="admin-stats">
          <article><UsersRound /><div><span>Accounts</span><strong>{users.length}</strong></div></article>
          <article><CalendarCheck2 /><div><span>Active planners</span><strong>{planners}</strong></div></article>
        </div>
        <section className="admin-table-wrap">
          <div className="admin-table-head"><div><span>Directory</span><strong>All accounts</strong></div><small>{users.length} total</small></div>
          {users.length === 0 ? <p className="admin-status">No accounts yet.</p> : <div className="admin-table-scroll"><table><thead><tr><th>Username</th><th>Planner</th><th>Joined</th><th>Last account update</th></tr></thead><tbody>{users.map(user => <tr key={user.id}><td><strong>{user.username}</strong>{user.username.toLowerCase() === 'nick' && <span className="admin-badge">Admin</span>}</td><td><span className={user.hasPlanner ? 'admin-live' : 'admin-quiet'}>{user.hasPlanner ? 'Saved planner' : 'Not started'}</span></td><td>{formatDate(user.createdAt)}</td><td>{formatDate(user.updatedAt)}</td></tr>)}</tbody></table></div>}
        </section>
      </>}
    </section>
  </main>
}
