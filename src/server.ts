// src/server.ts
import handler, { createServerEntry } from '@tanstack/react-start/server-entry'
import { api } from './api'
import { ensureDatabaseMigrated } from './db/migrate'
import path from 'path'

const clientDistDir = path.resolve(process.cwd(), 'dist/client')
const isProd = import.meta.env.PROD

export default createServerEntry({
    async fetch(request) {
        const url = new URL(request.url)

        // Route API requests to Hono
        if (url.pathname.startsWith('/api')) {
            await ensureDatabaseMigrated()
            return api.fetch(request)
        }

        // Serve built client assets in production (CSS/JS/fonts)
        if (isProd && (url.pathname.startsWith('/assets/') || url.pathname === '/favicon.ico')) {
            const fsPath = path.join(clientDistDir, url.pathname.slice(1))
            const file = (globalThis as any)?.Bun?.file?.(fsPath)
            if (file && (await file.exists())) {
                // Files under /assets have content hashes in their names, so they
                // are safe to retain between deployments. Keeping this policy
                // separate from the HTML prevents an old document from pointing
                // at an asset that a newer deployment no longer contains.
                return new Response(file, {
                    headers: { 'Cache-Control': 'public, max-age=31536000, immutable' },
                })
            }
            // Do not let a browser persist a missing, old hashed asset. A fresh
            // HTML response on the next request will reference the current one.
            return new Response('Not Found', {
                status: 404,
                headers: { 'Cache-Control': 'no-store' },
            })
        }

        // HTML contains the current asset-manifest hashes. It must be fetched
        // fresh after a deployment, while the referenced hashed assets remain
        // aggressively cacheable above.
        const response = await handler.fetch(request)
        response.headers.set('Cache-Control', 'no-store')
        return response
    },
})
