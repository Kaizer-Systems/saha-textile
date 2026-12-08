import { describe, expect, it } from 'vitest';

import routes from './setting.routes';

describe('Settings routes', () => {
	// It imports every Settings page (about 0.5 s alone); a whole parallel run took it past the 5 s default (1 Dec).
	it('loads a page for every path', { timeout: 30_000 }, async () => {
		for (const route of routes)
			expect(typeof (route.loadComponent ? await route.loadComponent() : route.component)).toBe('function');
		expect(routes.some((route) => route.path === 'accounts-templates')).toBe(true);
	});
});
