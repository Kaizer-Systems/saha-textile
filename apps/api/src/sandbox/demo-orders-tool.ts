import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { SANDBOX_DATABASE_NAME } from '@saha-textile/adapters-db-mongo';
import type { PaymentRequestPort } from '@saha-textile/core-domain';

import { PaymentRequestSweep } from '../admin-orders/payment-request-sweep';
import type { AppConfig } from '../config/app-config';
import { DisputeCheck } from '../disputes/dispute-check';
import { EventClock } from '../events/event-clock';
import { payPalConfigOf } from '../infra/payment-gateway-factory';
import { PAYMENT_REQUEST_PORTS } from '../infra/tokens';
import { ShopPaymentSweep } from '../shop-checkout/shop-payment-sweep';
import { DEMO_ORDERS_WINDOW, planDemoOrders } from './demo-orders-plan';
import { type DemoApi, DemoOrdersRun, type DemoRunResult } from './demo-orders-run';
import type { DemoTypedStock } from './demo-typed-stock';
import { PayPalTestRequests } from './paypal-test-requests';
import type { ReplayClock } from './replay-clock';
import { SandboxService } from './sandbox.service';

export interface DemoOrdersOptions {
	orders: number;
	seed: number;
	/**
	 * The order globe's postal places (`postal-places.ndjson.gz`), loaded before the Insights rebuild: only the countries
	 * the demo orders go to, so the saved copy (and every reset) stays small.
	 */
	postalPlaces: string | null;
	/** Where to write the saved demo copy the nightly reset puts back. */
	snapshot: string | null;
	today: Date;
}

export interface DemoOrdersDeps {
	config: AppConfig;
	databaseName: string;
	clock: ReplayClock;
	/** The demo catalogue's typed stock, loaded as opening stock on the books' first day. */
	typedStock: DemoTypedStock;
	createApp(config: AppConfig): Promise<NestFastifyApplication>;
	loadPostalPlaces(file: string, countries: readonly string[]): Promise<string>;
	writeSnapshot(file: string): Promise<string>;
	say(line: string): void;
}

/** What `app.inject` gives back, as far as the tool reads it. */
interface Injected {
	statusCode: number;
	body: string;
	cookies: Array<{ name: string; value: string }>;
}
type Injector = { inject(options: Record<string, unknown>): Promise<Injected> };

/** An answer's body as JSON, its words when it is not JSON, or null when it is empty. */
function readBody(body: string): unknown {
	if (!body) return null;
	try {
		return JSON.parse(body);
	} catch {
		return body;
	}
}

/** A route that has not answered by then is given up on: its order stops there and the others carry on. */
export const ANSWER_WITHIN_MS = 60_000;

/**
 * The admin API inside this process, through Fastify's `inject`: the same routes, guards and checks as over the
 * network, with the demo Administrator's cookies and CSRF token kept between calls.
 */
export function injectApi(app: Injector, answerWithinMs = ANSWER_WITHIN_MS): DemoApi {
	const jar = new Map<string, string>();
	let csrf: string | null = null;
	const call: DemoApi['call'] = async (method, url, body) => {
		const headers: Record<string, string> = {};
		if (jar.size) headers['cookie'] = [...jar].map(([name, value]) => `${name}=${value}`).join('; ');
		if (csrf && method !== 'GET') headers['x-csrf-token'] = csrf;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const response = await Promise.race([
			app.inject({ method, url, headers, ...(body === undefined ? {} : { payload: body }) }),
			new Promise<never>((_, reject) => {
				timer = setTimeout(
					() => reject(new Error(`${method} ${url} gave no answer in ${answerWithinMs / 1000} s`)),
					answerWithinMs,
				);
			}),
		]).finally(() => clearTimeout(timer));
		for (const cookie of response.cookies) {
			if (cookie.value) jar.set(cookie.name, cookie.value);
			else jar.delete(cookie.name);
		}
		return { status: response.statusCode, json: readBody(response.body) };
	};
	return {
		call,
		signIn: async () => {
			const answer = await call('POST', '/sandbox/sign-in-as', { role: 'administrator' });
			if (answer.status !== 200)
				throw new Error(`Could not sign in as the demo Administrator (${answer.status}).`);
			csrf = (answer.json as { csrfToken: string | null }).csrfToken;
		},
	};
}

/** Every reason this run must not start; empty when it may. Never on anything but a sandbox. */
export function demoOrdersProblems(options: DemoOrdersOptions, deps: Pick<DemoOrdersDeps, 'config' | 'databaseName'>) {
	const problems: string[] = [];
	if (!deps.config.sandbox.enabled) problems.push('Run it with the sandbox’s settings: SANDBOX_MODE=true.');
	if (!SANDBOX_DATABASE_NAME.test(deps.databaseName)) {
		problems.push(`Refused: ${deps.databaseName} is not a sandbox database (its name must end in _sandbox).`);
	}
	if (options.today.toISOString().slice(0, 10) <= DEMO_ORDERS_WINDOW.to) {
		problems.push(`The demo orders run to ${DEMO_ORDERS_WINDOW.to}; run this after that day.`);
	}
	if (!payPalConfigOf(deps.config).configured) {
		problems.push(
			'PayPal’s test keys must be set (PAYPAL_ENV=sandbox): foreign demo orders are paid in its test mode.',
		);
	}
	if (!Number.isInteger(options.orders) || options.orders < 1) problems.push('--orders must be 1 or more.');
	return problems;
}

/** Background jobs that read the clock: while fourteen months are replayed, none of them may act on its own. */
const QUIET_WHILE_REPLAYING = [SandboxService, PaymentRequestSweep, ShopPaymentSweep, DisputeCheck, EventClock];

/**
 * The sandbox's demo orders (brief 16.5): sets the demo shop up, replays the planned orders through the admin's
 * routes, loads the globe's postal places, rebuilds the Insights summaries and saves the demo copy.
 */
export async function runDemoOrders(options: DemoOrdersOptions, deps: DemoOrdersDeps): Promise<DemoRunResult> {
	const problems = demoOrdersProblems(options, deps);
	if (problems.length) throw new Error(problems.join('\n'));
	const app = await deps.createApp({ ...deps.config, rateLimitMax: 1_000_000 });
	try {
		await app.init();
		for (const job of QUIET_WHILE_REPLAYING) app.get(job, { strict: false }).onApplicationShutdown();
		// PayPal's test mode for the replay: each foreign order's payment request is paid when it is checked.
		(app.get(PAYMENT_REQUEST_PORTS) as Map<string, PaymentRequestPort>).set('paypal', new PayPalTestRequests());
		const api = injectApi(app as unknown as Injector);
		const run = new DemoOrdersRun(api, deps.clock, options.seed, deps.say, deps.typedStock);
		await run.setUp();
		await run.load();
		const plans = planDemoOrders(options.orders, options.seed);
		const result = await run.run(plans);
		deps.clock.real();
		deps.say(
			`Placed ${result.placed} orders: ${JSON.stringify(result.outcomes)}; ${result.failures.length} stopped.`,
		);
		for (const failure of result.failures.slice(0, 20)) {
			deps.say(`  order ${failure.n}, ${failure.step}: ${failure.message}`);
		}
		if (options.postalPlaces) {
			const countries = [...new Set(plans.map((plan) => plan.countryCode))].sort();
			deps.say(await deps.loadPostalPlaces(options.postalPlaces, countries));
		}
		await api.signIn();
		const rebuilt = await api.call('POST', '/admin/insights/rebuild');
		deps.say(`Insights rebuilt (${rebuilt.status}): ${JSON.stringify(rebuilt.json)}`);
		if (options.snapshot) deps.say(await deps.writeSnapshot(options.snapshot));
		return result;
	} finally {
		deps.clock.real();
		await app.close();
	}
}
