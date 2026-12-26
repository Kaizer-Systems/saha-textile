/**
 * A route that reads a whole file as text names its own request limit: `@RouteConfig({ bodyLimit: <bytes> })` on the
 * handler. Nest's Fastify adapter passes a route's config through but not Fastify's own `bodyLimit` option, so this
 * `onRoute` hook copies it across as each route is declared. Every other route keeps the server's ordinary limit.
 */
export function bodyLimitFromRouteConfig(route: { config?: unknown; bodyLimit?: number }): void {
	const limit = (route.config as { bodyLimit?: unknown } | undefined)?.bodyLimit;
	if (typeof limit === 'number' && limit > 0) route.bodyLimit = limit;
}
