import { createRouter } from '@tanstack/react-router'
import { QueryClient } from '@tanstack/react-query'
import { setupRouterSsrQueryIntegration } from '@tanstack/react-router-ssr-query'
import { routeTree } from './routeTree.gen'

export function getRouter() {
    const queryClient = new QueryClient({
        defaultOptions: {
            queries: {
                // Server data is reused briefly, then refreshed when the app
                // regains focus or connectivity. Individual live feeds can
                // opt into a faster polling interval below.
                staleTime: 60_000,
                gcTime: 10 * 60_000,
                refetchOnWindowFocus: true,
                refetchOnReconnect: true,
                retry: 2,
            },
        },
    })

    const router = createRouter({
        routeTree,
        scrollRestoration: true,
        context: { queryClient },
        defaultNotFoundComponent: () => <div>Not Found</div>,
    })

    setupRouterSsrQueryIntegration({
        router,
        queryClient,
    })

    return router
}
