/* ============================================================================
 * The portal's session, on every page of it (the pages of Storybook, TypeDoc,
 * the API reference and the database catalogue too).
 * ----------------------------------------------------------------------------
 * The first script of each page: scripts/portal/sign-in-files.mjs puts it in
 * when the site is built. It is not the lock: the server refuses every page
 * and file without a session. It turns an open page to the sign-in when the
 * session has ended, and says when the person is using the page:
 *
 *  - scrolling, typing, clicking or moving over the page tells the program so,
 *    at most once a minute (POST /__portal/alive);
 *  - after 15 minutes without any of that here it asks whether another tab was
 *    in use (GET /__portal/who), and otherwise goes to the PIN, which brings
 *    back this page;
 *  - the owner and the CA see one page only: their links to the others stay
 *    shut, and custom.css hides the menu and the search ([data-portal-view]).
 * ========================================================================== */

(() => {
	'use strict';

	const idleMilliseconds = 15 * 60_000;
	const beatMilliseconds = 60_000;
	const guest = /(?:^|;\s*)st_portal_view=guest(?:;|$)/.test(document.cookie);
	if (guest) document.documentElement.dataset.portalView = 'guest';

	let idleTimer = 0;
	let leaving = false;
	let lastBeat = Date.now();

	/** The sign-in, in the whole window; the PIN opens the page left here. */
	function leave() {
		if (leaving) return;
		leaving = true;
		const { pathname, search, hash } = window.top.location;
		// The questionnaire keeps what is not saved yet (CaQuestionnaire/index.tsx).
		window.top.dispatchEvent(new Event('portal:leaving'));
		window.top.location.replace(`/__portal/login?next=${pathname}${search}${hash}`);
	}

	/** Null when nothing answered: the network is still waking up, or the program is down. */
	async function ask(path, options) {
		try {
			const response = await fetch(`/__portal/${path}`, { cache: 'no-store', ...options });
			return { status: response.status, body: await response.json() };
		} catch {
			return null;
		}
	}

	function watchFor(milliseconds) {
		window.clearTimeout(idleTimer);
		idleTimer = window.setTimeout(() => void look(), milliseconds);
	}

	/** Is the session still open? Asked after 15 idle minutes, and when a tab comes back to the front. */
	async function look(triesLeft = 3) {
		const who = await ask('who');
		if (who?.status === 200 && who.body.state === 'open') return watchFor(who.body.idleLeft + 1_000);
		if (who === null && triesLeft > 0) {
			window.setTimeout(() => void look(triesLeft - 1), 3_000);
			return undefined;
		}
		return leave();
	}

	async function beat() {
		const now = Date.now();
		if (now - lastBeat < beatMilliseconds) return;
		lastBeat = now;
		if (window.top === window) watchFor(idleMilliseconds);
		const answer = await ask('alive', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json', 'X-Portal-Request': 'identity-loom' },
			body: '{}',
		});
		if (answer?.status === 401) leave();
	}

	for (const name of ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart', 'scroll']) {
		window.addEventListener(name, () => void beat(), { capture: true, passive: true });
	}

	if (window.top === window) {
		watchFor(idleMilliseconds);
		document.addEventListener('visibilitychange', () => {
			if (!document.hidden) void look();
		});
	}

	if (guest) {
		const page = window.location.pathname;
		window.addEventListener(
			'click',
			(event) => {
				const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
				if (!link) return;
				const url = new URL(link.href, window.location.href);
				if (url.origin !== window.location.origin || url.pathname === page) return;
				if (url.pathname.startsWith('/live/')) return;
				event.preventDefault();
				event.stopImmediatePropagation();
			},
			{ capture: true },
		);
	}
})();
