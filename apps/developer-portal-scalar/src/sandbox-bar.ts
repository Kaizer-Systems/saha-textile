/**
 * NEXT-GEN-UI · Sandbox bar (portal brief A5, sandbox brief S1–S7; the approved picture is the spec)
 * What: the thin bar above Scalar: Send to, Signed in as, when the demo data resets, the
 * Administrator's Reset now with its confirm pop-up (brief 16.3), and the "Would have sent" drawer.
 * Why: Scalar has no place for a sandbox's own controls; everything else stays Scalar's.
 * How: plain DOM over the markup in index.html; it talks only to the sandbox's own routes
 * (`/sandbox/*`) and the API's identity routes, with the browser's cookies.
 * Tuning knobs: STATUS_EVERY_MS (how often the countdown and the outbox count refresh); JUST_NOW_MS
 * (how long the badge reads "Reset · just now"); EDGE_PX (how near the confirm pop-up may come to the
 * screen's left edge).
 */
import type { Audience, CsrfTokens } from './sandbox-fetch';

export type ServerChoice = 'sandbox' | 'local';
type Role = 'administrator' | 'store-manager' | 'accountant' | 'customer' | 'signed-out';

interface Status {
	lastResetAt: string | null;
	nextResetAt: string;
	outboxTotal: number;
}

interface OutboxEntry {
	kind: string;
	to: string;
	subject: string;
	details: Record<string, unknown>;
	createdAt: string;
}

const STATUS_EVERY_MS = 60_000;
const JUST_NOW_MS = 60_000;
const EDGE_PX = 12;
const SERVER_KEY = 'saha-textile-api-reference-server';

/** The demo people's addresses, so a reload shows who this browser is signed in as. */
const DEMO_EMAILS: Record<string, Role> = {
	'administrator@sandbox.saha-textile.test': 'administrator',
	'store-manager@sandbox.saha-textile.test': 'store-manager',
	'accountant@sandbox.saha-textile.test': 'accountant',
	'customer@sandbox.saha-textile.test': 'customer',
};

/** When a message was sent, in India's time wherever the reader is, as the admin and the console show it. */
const SENT_AT = { dateStyle: 'medium', timeStyle: 'medium', timeZone: 'Asia/Kolkata' } as const;

const KIND_LABELS: Record<string, string> = {
	sms: 'SMS',
	email: 'Email',
	whatsapp: 'WhatsApp',
	courier: 'Courier booking',
	eInvoice: 'E-invoice',
	eWayBill: 'E-way bill',
	mail: 'Mail',
};

/** The badge: "Reset · just now" for a minute after a reset, otherwise the time to the next one. */
export function resetText(status: Pick<Status, 'lastResetAt' | 'nextResetAt'>, now: Date): string {
	const since = status.lastResetAt ? now.getTime() - new Date(status.lastResetAt).getTime() : Infinity;
	if (since >= 0 && since < JUST_NOW_MS) return 'Reset · just now';
	return `Demo data resets in ${untilText(now, new Date(status.nextResetAt))}`;
}

/** What the badge says when Reset now is refused: the pause left, or the answer's status. */
export function resetRefusal(status: number | null, retryAfter: string | null): string {
	if (status === 429) {
		const minutes = Math.max(1, Math.ceil(Number(retryAfter ?? 60) / 60));
		return `Reset now again in ${minutes} min`;
	}
	return `Could not reset (${status ?? 'no answer'})`;
}

/** "6 h 12 min", "45 min", "less than a minute". */
export function untilText(from: Date, to: Date): string {
	const minutes = Math.max(0, Math.floor((to.getTime() - from.getTime()) / 60_000));
	if (minutes < 1) return 'less than a minute';
	const hours = Math.floor(minutes / 60);
	return hours > 0 ? `${hours} h ${minutes % 60} min` : `${minutes} min`;
}

function readStored(key: string): string | null {
	try {
		return sessionStorage.getItem(key);
	} catch {
		return null;
	}
}

function store(key: string, value: string): void {
	try {
		sessionStorage.setItem(key, value);
	} catch {
		// Private windows may refuse storage; the bar works without it.
	}
}

const one = <T extends Element>(selector: string, root: ParentNode = document) => root.querySelector<T>(selector) as T;

/** Mounts the bar over index.html's markup and returns the server Scalar should send to. */
export function mountSandboxBar(options: {
	servers: Record<ServerChoice, string>;
	tokens: CsrfTokens;
	onServerChange: (server: string) => void;
}): { server: () => string; refresh: () => void } {
	const { servers, tokens } = options;
	const bar = one<HTMLElement>('[data-sbx-bar]');
	const resetBadge = one<HTMLElement>('[data-sbx-reset]');
	const resetNowWrap = one<HTMLElement>('[data-sbx-reset-now-wrap]');
	const resetNowButton = one<HTMLButtonElement>('[data-sbx-reset-now]');
	const confirm = one<HTMLElement>('[data-sbx-confirm]');
	const outboxButton = one<HTMLButtonElement>('[data-sbx-outbox]');
	const outboxCount = one<HTMLElement>('[data-sbx-outbox-count]');
	const drawer = one<HTMLElement>('[data-sbx-drawer]');
	const list = one<HTMLElement>('[data-sbx-outbox-list]');
	let choice: ServerChoice = readStored(SERVER_KEY) === 'local' ? 'local' : 'sandbox';
	let status: Status | null = null;
	let refreshQueued = false;

	const sandbox = (path: string, init: RequestInit = {}) =>
		fetch(`${servers.sandbox}${path}`, { ...init, credentials: 'include' });

	const press = (group: string, value: string) => {
		for (const button of bar.querySelectorAll<HTMLButtonElement>(`[data-sbx-${group}]`)) {
			button.setAttribute(
				'aria-pressed',
				String(button.dataset[`sbx${group[0]?.toUpperCase()}${group.slice(1)}`] === value),
			);
		}
	};

	const showChoice = () => {
		press('server', choice);
		bar.classList.toggle('sbx-bar--local', choice === 'local');
		drawer.hidden = drawer.hidden || choice === 'local';
	};

	const showStatus = () => {
		if (!status) {
			resetBadge.textContent = 'The sandbox is not answering';
			return;
		}
		resetBadge.textContent = resetText(status, new Date());
		outboxCount.textContent = String(status.outboxTotal);
	};

	/** Reset now is the Administrator demo role's alone; the server checks the role again. */
	const showRole = (role: Role) => {
		press('role', role);
		resetNowWrap.hidden = role !== 'administrator';
		if (resetNowWrap.hidden) closeConfirm();
	};

	const closeConfirm = () => {
		confirm.hidden = true;
		resetNowButton.setAttribute('aria-expanded', 'false');
	};

	/**
	 * Right-aligned under the button, as drawn. Where the bar has wrapped the button towards the left, the pop-up
	 * moves right so it stays on the screen, no nearer than EDGE_PX to its left edge (the approved picture's rule).
	 */
	const openConfirm = () => {
		confirm.hidden = false;
		confirm.style.right = '';
		const left = confirm.getBoundingClientRect().left;
		if (left < EDGE_PX) confirm.style.right = `${left - EDGE_PX}px`;
		resetNowButton.setAttribute('aria-expanded', 'true');
		one<HTMLButtonElement>('[data-sbx-confirm-cancel]', confirm).focus();
	};

	/** Puts the demo data back; every session ends, so the bar shows Signed out afterwards. */
	const resetNow = async () => {
		closeConfirm();
		const token = await tokens.get(servers.sandbox, 'admin', true);
		const response = await sandbox('/sandbox/reset', {
			method: 'POST',
			headers: token ? { 'x-csrf-token': token } : {},
		}).catch(() => null);
		if (!response?.ok) {
			resetBadge.textContent = resetRefusal(
				response?.status ?? null,
				response?.headers.get('retry-after') ?? null,
			);
			return;
		}
		tokens.clear();
		showRole('signed-out');
		await loadStatus();
	};

	const loadStatus = async () => {
		try {
			const response = await sandbox('/sandbox/status');
			status = response.ok ? ((await response.json()) as Status) : null;
		} catch {
			status = null;
		}
		showStatus();
	};

	/** Who this browser is signed in as on the sandbox, from the API's own identity routes. */
	const loadIdentity = async () => {
		let role: Role = 'signed-out';
		try {
			const admin = await sandbox('/auth/admin/me');
			if (admin.ok) {
				const body = (await admin.json()) as { user?: { email?: string | null } };
				role = DEMO_EMAILS[body.user?.email ?? ''] ?? role;
			} else {
				const shop = await sandbox('/auth/storefront/me');
				const body = shop.ok ? ((await shop.json()) as { user?: { email?: string | null } | null }) : null;
				role = DEMO_EMAILS[body?.user?.email ?? ''] ?? role;
			}
		} catch {
			// Not answering: shown by the status line.
		}
		showRole(role);
	};

	const signInAs = async (role: Role) => {
		const token = await tokens.get(servers.sandbox, 'storefront', true);
		const response = await sandbox('/sandbox/sign-in-as', {
			method: 'POST',
			headers: { 'content-type': 'application/json', ...(token ? { 'x-csrf-token': token } : {}) },
			body: JSON.stringify({ role }),
		}).catch(() => null);
		if (!response?.ok) {
			resetBadge.textContent = `Could not sign in (${response ? response.status : 'no answer'})`;
			return;
		}
		const body = (await response.json()) as { audience: Audience | null; csrfToken: string | null };
		tokens.clear();
		if (body.audience) tokens.set(servers.sandbox, body.audience, body.csrfToken);
		showRole(role);
		showStatus();
	};

	const drawOutbox = async () => {
		list.replaceChildren();
		const response = await sandbox('/sandbox/outbox').catch(() => null);
		const entries = response?.ok ? ((await response.json()) as { entries: OutboxEntry[] }).entries : [];
		for (const entry of entries) {
			const row = document.createElement('div');
			row.className = 'sbx-row';
			const what = document.createElement('b');
			what.textContent = `${KIND_LABELS[entry.kind] ?? entry.kind} · ${entry.subject}`;
			const who = document.createElement('span');
			who.className = 'sbx-row__who';
			who.textContent = `${entry.to} · ${new Date(entry.createdAt).toLocaleString('en-GB', SENT_AT)}`;
			const said = document.createElement('span');
			said.className = 'sbx-row__said';
			said.textContent = Object.entries(entry.details)
				.map(([key, value]) => `${key}: ${typeof value === 'string' ? value : JSON.stringify(value)}`)
				.join(' · ');
			row.append(what, who, said);
			list.append(row);
		}
		if (entries.length === 0) {
			const empty = document.createElement('span');
			empty.className = 'sbx-row__who';
			empty.textContent = 'Nothing yet.';
			list.append(empty);
		}
	};

	bar.addEventListener('click', (event) => {
		const button = (event.target as Element).closest<HTMLButtonElement>('button');
		if (!button) return;
		if (button.dataset.sbxServer) {
			choice = button.dataset.sbxServer === 'local' ? 'local' : 'sandbox';
			store(SERVER_KEY, choice);
			showChoice();
			options.onServerChange(servers[choice]);
		} else if (button.dataset.sbxRole) {
			void signInAs(button.dataset.sbxRole as Role);
		} else if (button === outboxButton) {
			drawer.hidden = false;
			void drawOutbox();
		} else if (button === resetNowButton) {
			if (confirm.hidden) openConfirm();
			else closeConfirm();
		} else if ('sbxConfirmCancel' in button.dataset) {
			closeConfirm();
			resetNowButton.focus();
		} else if ('sbxConfirmReset' in button.dataset) {
			void resetNow();
		}
	});
	confirm.addEventListener('keydown', (event) => {
		if (event.key !== 'Escape') return;
		closeConfirm();
		resetNowButton.focus();
	});
	one<HTMLButtonElement>('[data-sbx-drawer-close]').addEventListener('click', () => {
		drawer.hidden = true;
	});

	showChoice();
	void loadStatus();
	void loadIdentity();
	setInterval(() => void loadStatus(), STATUS_EVERY_MS);

	return {
		server: () => servers[choice],
		/** After each Test Request: the outbox count may have grown (one refresh per burst). */
		refresh: () => {
			if (refreshQueued || choice !== 'sandbox') return;
			refreshQueued = true;
			setTimeout(() => {
				refreshQueued = false;
				void loadStatus();
				if (!drawer.hidden) void drawOutbox();
			}, 400);
		},
	};
}
