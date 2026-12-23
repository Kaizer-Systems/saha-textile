/**
 * NEXT-GEN-UI · Scalar child composition
 * What: mounts the generated OpenAPI reference with Scalar's required base CSS, under the sandbox bar.
 * Why: the shared portal adapter can theme a complete Scalar UI, but cannot replace
 * Scalar's structural component stylesheet.
 * How: load vendor structure first, then shared tokens, then the local adapter. Scalar's own AI,
 * SDK, MCP, deploy and share controls and its telemetry are off (portal brief A1): in a private
 * portal they lead nowhere useful. Test Request sends through `createSandboxFetch`.
 * Tuning knobs: Scalar configuration and adapter variables; no token values live here.
 */
import '@fontsource-variable/inter';
import '@fontsource-variable/jetbrains-mono';
import '@scalar/api-reference/style.css';
import '../../developer-portal/src/css/nextgen-theme.css';
import './styles.css';

import { createApiReference } from '@scalar/api-reference';

import { mountSandboxBar, type ServerChoice } from './sandbox-bar';
import { createSandboxFetch, CsrfTokens, routeRules } from './sandbox-fetch';

/** Where Test Request can send (sandbox brief S1 and S5): the sandbox under the portal's own address, or your own API. */
const servers: Record<ServerChoice, string> = {
	sandbox: new URL('/sandbox/api', window.location.origin).href,
	local: 'https://localhost:4000',
};
const descriptions: Record<string, string> = {
	[servers.sandbox]: 'Sandbox · demo data',
	[servers.local]: 'Your computer',
};

const tokens = new CsrfTokens();
let rules: ReturnType<typeof routeRules> = [];
void fetch('/api/openapi.json')
	.then((response) => response.json())
	.then((document: Parameters<typeof routeRules>[0]) => {
		rules = routeRules(document);
	})
	.catch(() => {
		// Without the rules, a write's audience comes from its path (`/admin…` reads the admin session).
	});

const configuration = (server: string) => ({
	url: '/api/openapi.json',
	theme: 'none' as const,
	layout: 'modern' as const,
	hideTestRequestButton: false,
	persistAuth: false,
	withDefaultFonts: false,
	darkMode: true,
	// A1: Scalar's paid-service controls and its telemetry stay off in the private portal.
	agent: { disabled: true },
	mcp: { disabled: true },
	showDeveloperTools: 'never' as const,
	telemetry: false,
	// Only the server the bar chose: the portal lists the servers, nobody types one in.
	servers: [{ url: server, description: descriptions[server] }],
	customFetch: createSandboxFetch({
		tokens,
		rules: () => rules,
		servers: () => [servers.sandbox, servers.local],
		onSent: () => bar.refresh(),
	}),
});

const bar = mountSandboxBar({
	servers,
	tokens,
	// Scalar keeps its chosen server across a configuration update, so the reference is mounted again.
	onServerChange: (server) => {
		reference.destroy();
		reference = createApiReference('#app', configuration(server));
	},
});
let reference = createApiReference('#app', configuration(bar.server()));
