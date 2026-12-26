import { chromium } from '@playwright/test';

/**
 * Slows the CPU of every page Chrome opens for a Playwright run, as the shared cores of a CI runner slow it:
 * `pnpm e2e:stack -- --slow-pages=4` loads this file into Playwright's own processes (the runner and each worker)
 * before anything else, and each new page gets `Emulation.setCPUThrottlingRate` through the DevTools protocol. It is
 * for hunting a case that fails only on a slow machine; a run without the flag never loads it. Test support only.
 *
 * Playwright has no setting for this, so the two calls every test's page comes from are wrapped: a browser type's
 * `launch`, and the launched browser's `newContext`. The specs stay as they are.
 */
const rate = Number(process.env.E2E_SLOW_PAGES);

if (rate > 1) {
	const browserType = Object.getPrototypeOf(chromium);
	const launch = browserType.launch;
	browserType.launch = async function launchSlowed(...launchArgs) {
		const browser = await launch.apply(this, launchArgs);
		const prototype = Object.getPrototypeOf(browser);
		if (!prototype.slowsItsPages) {
			prototype.slowsItsPages = true;
			const newContext = prototype.newContext;
			prototype.newContext = async function newContextSlowed(...contextArgs) {
				const context = await newContext.apply(this, contextArgs);
				context.on('page', (page) => {
					context
						.newCDPSession(page)
						.then((session) => session.send('Emulation.setCPUThrottlingRate', { rate }))
						// A page closed before the protocol answered has nothing left to slow.
						.catch(() => undefined);
				});
				return context;
			};
		}
		return browser;
	};
}
