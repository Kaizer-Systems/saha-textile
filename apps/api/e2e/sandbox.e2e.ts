/**
 * The API sandbox end to end (portal brief A5, sandbox brief S5), against running APIs:
 *
 *   SANDBOX_API_URL=https://127.0.0.1:4131 PLAIN_API_URL=https://127.0.0.1:4132 \
 *     NODE_OPTIONS=--use-system-ca pnpm --filter @saha-textile/api e2e:sandbox
 *
 * - `SANDBOX_API_URL`: an API started with SANDBOX_MODE=true on a `_sandbox` database.
 * - `PLAIN_API_URL` (optional): the same build started without SANDBOX_MODE.
 * - `API_ENTRY` (optional, default `dist/main.js`): the build whose start-up refusal is checked.
 *
 * It checks that sign-in as a role works and the live API's permission answers come back unchanged,
 * that the outbox fills instead of a message going out, that only the Administrator can reset and a
 * reset puts the saved copy back (sessions and the outbox gone), that a plain API has no sandbox
 * routes, and that sandbox mode refuses to start against a database whose name lacks `_sandbox`.
 */
import { spawnSync } from 'node:child_process';
import { strict as assert } from 'node:assert';

const sandbox = process.env.SANDBOX_API_URL ?? 'https://127.0.0.1:4131';
const plain = process.env.PLAIN_API_URL;
const entry = process.env.API_ENTRY ?? 'dist/main.js';

/** One browser: its cookies, and the CSRF token of the session it holds. */
class Browser {
	private readonly cookies = new Map<string, string>();
	csrf: string | null = null;

	async call(base: string, path: string, init: RequestInit = {}): Promise<Response> {
		const headers = new Headers(init.headers);
		if (this.cookies.size) headers.set('cookie', [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; '));
		if (this.csrf && init.method && init.method !== 'GET') headers.set('x-csrf-token', this.csrf);
		const response = await fetch(`${base}${path}`, { ...init, headers });
		for (const line of response.headers.getSetCookie()) {
			const [pair = ''] = line.split(';');
			const [name = '', value = ''] = pair.split('=');
			if (value) this.cookies.set(name, value);
			else this.cookies.delete(name);
		}
		return response;
	}

	async signInAs(role: string): Promise<void> {
		const { csrfToken } = (await (await this.call(sandbox, '/auth/csrf')).json()) as { csrfToken: string };
		this.csrf = csrfToken;
		const response = await this.call(sandbox, '/sandbox/sign-in-as', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ role }),
		});
		assert.equal(response.status, 200, `sign in as ${role}`);
		this.csrf = ((await response.json()) as { csrfToken: string | null }).csrfToken;
	}
}

const step = (name: string) => process.stdout.write(`✓ ${name}\n`);

async function main(): Promise<void> {
	const status = (await (await fetch(`${sandbox}/sandbox/status`)).json()) as { mode: string };
	assert.equal(status.mode, 'sandbox');
	step('the sandbox answers its status');

	const browser = new Browser();
	await browser.signInAs('signed-out');
	assert.equal((await browser.call(sandbox, '/admin/stock')).status, 401);
	step('signed out, an admin route answers 401');

	await browser.signInAs('administrator');
	assert.equal((await browser.call(sandbox, '/admin/stock?pageSize=1')).status, 200);
	step('signed in as the Administrator with one click, the stock list answers');

	await browser.signInAs('store-manager');
	assert.equal((await browser.call(sandbox, '/admin/stock?pageSize=1')).status, 200);
	assert.equal((await browser.call(sandbox, '/admin/accounts/chart')).status, 403);
	step('a Store manager reads stock and gets the live 403 on Accounts');

	await browser.signInAs('accountant');
	assert.equal((await browser.call(sandbox, '/sandbox/reset', { method: 'POST' })).status, 403);
	step('only the Administrator can reset now');

	const outbox = async () =>
		(await (await fetch(`${sandbox}/sandbox/outbox`)).json()) as {
			total: number;
			entries: Array<{ kind: string; to: string }>;
		};
	const before = (await outbox()).total;
	await fetch(`${sandbox}/auth/admin/password/forgot`, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ identifier: 'administrator@sandbox.saha-textile.test' }),
	});
	const after = await outbox();
	assert.equal(after.total, before + 1);
	assert.equal(after.entries[0]?.kind, 'email');
	assert.match(after.entries[0]?.to ?? '', /^ad•••@/);
	step('a password-reset email goes to "Would have sent", never out');

	const admin = new Browser();
	await admin.signInAs('administrator');
	const reset = await admin.call(sandbox, '/sandbox/reset', { method: 'POST' });
	assert.equal(reset.status, 200);
	assert.equal((await outbox()).total, 0);
	assert.equal((await browser.call(sandbox, '/admin/stock?pageSize=1')).status, 401);
	step('a reset puts the saved copy back: the outbox is empty and every session has ended');

	if (plain) {
		assert.equal((await fetch(`${plain}/sandbox/status`)).status, 404);
		assert.equal((await fetch(`${plain}/sandbox/sign-in-as`, { method: 'POST' })).status, 404);
		step('without SANDBOX_MODE the API has no sandbox routes at all');
	}

	const refused = spawnSync(process.execPath, [entry], {
		// The refusal comes before any port is taken or any database reached. The name is a test database's,
		// so a developer machine's test login lets the check reach the sandbox rule itself.
		env: { ...process.env, SANDBOX_MODE: 'true', MONGODB_DB_NAME: 'saha_textile_sandbox_check_e2e' },
		encoding: 'utf8',
		timeout: 60_000,
	});
	assert.equal(refused.status, 1);
	assert.match(`${refused.stdout}${refused.stderr}`, /MONGODB_DB_NAME must end in _sandbox/);
	step('sandbox mode refuses to start against a database whose name lacks _sandbox');
}

main().catch((error: unknown) => {
	process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
	process.exitCode = 1;
});
