import { buildMongoConfig, SANDBOX_DATABASE_NAME } from '@saha-textile/adapters-db-mongo';

import type { AppConfig } from './app-config';
import { DeploymentConfigError } from './deployment-hardening';

const CCAVENUE_TEST_HOSTS = new Set(['test.ccavenue.com', 'apitest.ccavenue.com']);

/**
 * Keys a sandbox must never hold (sandbox brief, "Never the live data": its own secrets, test keys
 * only). Each names a service whose live account the sandbox could otherwise reach.
 */
const LIVE_ONLY_KEYS = [
	{ name: 'MSG91_AUTH_KEY', why: 'messages go to the outbox, never to MSG91' },
	{ name: 'GOOGLE_MAIL_CLIENT_SECRET', why: 'no Gmail mailbox is ever connected in the sandbox' },
	{ name: 'GOOGLE_CONTACT_MAIL_KEY', why: 'no Contact Us message leaves the sandbox' },
	{ name: 'CLOUDFLARE_PURGE_TOKEN', why: 'the sandbox never purges the shop’s CDN' },
	{ name: 'RESEND_API_KEY', why: 'mail goes to the outbox' },
] as const;

/** Raised at start when SANDBOX_MODE is on and something could reach live data or a live service. */
export class SandboxConfigError extends DeploymentConfigError {
	constructor(problems: string[]) {
		super(problems);
		this.message = `Refusing to start in sandbox mode (SANDBOX_MODE=true):\n${problems.map((problem) => `  - ${problem}`).join('\n')}`;
		this.name = 'SandboxConfigError';
	}
}

/**
 * Every reason this process must not run as the sandbox; empty when sandbox mode is off or safe.
 *
 * The database rule is the one that matters most: the sandbox empties and rewrites its database on
 * every reset, so it starts only against a database whose name ends in `_sandbox`. Its own database
 * login (which can reach no other database) is the second wall; this is the first. Messages name
 * variables, never values.
 */
export function sandboxModeProblems(config: AppConfig, env: NodeJS.ProcessEnv): string[] {
	if (!config.sandbox.enabled) return [];
	const problems: string[] = [];
	const { dbName } = buildMongoConfig(env);
	if (!SANDBOX_DATABASE_NAME.test(dbName)) {
		problems.push(`MONGODB_DB_NAME must end in _sandbox (it is ${dbName}): the sandbox resets its database.`);
	}
	if (config.deployEnv === 'production') {
		problems.push('SANDBOX_MODE is refused on a production server (DEPLOY_ENV=production).');
	}
	if (!config.sandbox.snapshotFile) {
		problems.push('SANDBOX_SNAPSHOT_FILE must name the saved demo copy that a reset puts back.');
	}
	for (const key of LIVE_ONLY_KEYS) {
		if (env[key.name]) problems.push(`${key.name} must be blank in the sandbox: ${key.why}.`);
	}
	if (config.payments.paypal.env === 'live') {
		problems.push('PAYPAL_ENV must be sandbox in the sandbox: payments run in test mode only.');
	}
	const { ccavenue } = config.payments;
	for (const [name, url] of [
		['CCAVENUE_BASE_URL', ccavenue.baseUrl],
		['CCAVENUE_API_URL', ccavenue.apiUrl],
	] as const) {
		if (!CCAVENUE_TEST_HOSTS.has(new URL(url).hostname)) {
			problems.push(`${name} must be a CCAvenue test host in the sandbox: payments run in test mode only.`);
		}
	}
	return problems;
}
