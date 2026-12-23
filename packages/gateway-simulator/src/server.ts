import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

import { CcavenueSimulator } from './ccavenue.ts';
import { Faults, readFault, wait } from './faults.ts';
import { GmailSimulator } from './gmail.ts';
import { type Answer, type Incoming, json, objectOf, page, text } from './http.ts';
import { choicePage, messagePage } from './pages.ts';
import { PayPalSimulator, readPending } from './paypal.ts';
import { makePayout, readPayoutRequest } from './payouts.ts';
import { DEFAULT_SETTINGS, apiSettingsFor, isLoopbackHost, preloadOption, type SimulatorSettings } from './settings.ts';
import { CCAVENUE_OUTCOMES, PAYMENT_WAYS, PAYPAL_OUTCOMES, type PaymentWay, type Plan, StateStore } from './state.ts';

const MAX_BODY = 1_000_000;

/** The control routes a test uses to steer the simulator (all under /simulator). */
export const CONTROL_ROUTES = [
	'GET  /simulator                       this list, the API gateway settings and its preload',
	'GET  /simulator/state                 everything the simulator holds',
	'POST /simulator/reset                 forget everything',
	'GET  /simulator/log                   the last calls',
	'POST /simulator/plans                 {gateway, outcome, match?, returnDelayMs?, notifyAfterMs?, paidMinor?, way?}',
	'DELETE /simulator/plans               drop every plan',
	'POST /simulator/faults                {gateway, operation, delayMs?, status?, loseAnswer?, times?, client?}',
	'DELETE /simulator/faults              drop every fault',
	'POST /simulator/settings              {latencyMs?, ccavenueRefundStatus?, rates?}',
	'POST /simulator/ccavenue/orders/:id   {status?, reveal?, notify?}: what the Status API says from now on',
	'POST /simulator/ccavenue/refunds/:ref {status}: TS-REFC, TS-REFA, TS-REFF, TS-REFD',
	'POST /simulator/ccavenue/invoices/:id/pay  {amount?, status?, at?}: refused once its own validity ended',
	'POST /simulator/paypal/captures/:id   {status, webhook?}: finish a capture held for review',
	'POST /simulator/paypal/webhooks       {eventType, orderId}: send PayPal a webhook to the API',
	'POST /simulator/paypal/disputes       {captureId, value?, reason?, chargeback?, webhook?}',
	'POST /simulator/paypal/invoices/:id/pay    {value?, status?, at?, pending?: {days, then?, listed?}}',
	'POST /simulator/paypal/invoices/:id/clear  {status?}: pending (e-cheque) payments clear now',
	'POST /simulator/payouts               {gateway: ccavenue|paypal|cod, date?, payoutReference?, keptBack?, short?, rows?, again?}',
	'GET  /simulator/payouts/:gateway.csv  ?date=&payoutReference=: the payout file itself',
];

export interface RunningSimulator {
	/** `http://127.0.0.1:4734`: the control routes, and where the test-only redirect sends the gateway hosts. */
	readonly address: string;
	readonly settings: SimulatorSettings;
	readonly store: StateStore;
	/** The Node option that loads the test-only redirect to this simulator into a local or test API. */
	readonly preload: string;
	/** The API's gateway settings beside this simulator, with the API's own (https) CCAvenue return address. */
	apiSettings(ccavenueReturnUrl: string): Record<string, string>;
	close(): Promise<void>;
}

function readPlan(input: Record<string, unknown>): Plan | string {
	const gateway = input['gateway'];
	if (gateway !== 'ccavenue' && gateway !== 'paypal') return 'gateway must be ccavenue or paypal';
	const outcomes: readonly string[] = gateway === 'ccavenue' ? CCAVENUE_OUTCOMES : PAYPAL_OUTCOMES;
	const outcome = String(input['outcome'] ?? '');
	if (!outcomes.includes(outcome)) return `outcome must be one of ${outcomes.join(', ')}`;
	const way = String(input['way'] ?? 'upi');
	if (!(PAYMENT_WAYS as readonly string[]).includes(way)) return `way must be one of ${PAYMENT_WAYS.join(', ')}`;
	const whole = (name: string): number | null => {
		const value = input[name];
		return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null;
	};
	return {
		gateway,
		outcome: outcome as Plan['outcome'],
		match: typeof input['match'] === 'string' && input['match'] ? input['match'] : null,
		returnDelayMs: whole('returnDelayMs') ?? 0,
		notifyAfterMs: whole('notifyAfterMs'),
		paidMinor: whole('paidMinor'),
		way: way as PaymentWay,
	};
}

async function readBody(request: IncomingMessage): Promise<string | null> {
	const chunks: Buffer[] = [];
	let size = 0;
	for await (const chunk of request) {
		size += (chunk as Buffer).length;
		if (size > MAX_BODY) return null;
		chunks.push(chunk as Buffer);
	}
	return Buffer.concat(chunks).toString('utf8');
}

/** Posts to the API (notices, webhooks); answers its HTTP status. */
async function postTo(url: string, body: string, type: string, headers: Record<string, string> = {}): Promise<number> {
	const response = await fetch(url, {
		method: 'POST',
		headers: { 'content-type': type, ...headers },
		body,
		redirect: 'manual',
		signal: AbortSignal.timeout(10_000),
	});
	return response.status;
}

export async function startGatewaySimulator(given: Partial<SimulatorSettings> = {}): Promise<RunningSimulator> {
	const settings: SimulatorSettings = { ...DEFAULT_SETTINGS, ...given };
	if (!isLoopbackHost(settings.host))
		throw new Error(
			`The gateway simulator listens on this computer only (127.0.0.1, ::1 or localhost), not ${settings.host}`,
		);
	const store = new StateStore(settings.stateFile);
	const faults = new Faults();
	let address = '';
	const ccavenue = new CcavenueSimulator({
		keys: settings.ccavenue,
		store,
		faults,
		address: () => address,
		notifyUrl: () => settings.ccavenueNotifyUrl,
		post: (url, body, type) => postTo(url, body, type),
	});
	const paypal = new PayPalSimulator({
		keys: settings.paypal,
		store,
		faults,
		address: () => address,
		rates: () => settings.rates,
		fee: () => ({ percent: settings.charges.paypalPercent, fixed: settings.charges.paypalFixed }),
		webhookUrl: () => settings.paypalWebhookUrl,
		post: postTo,
	});

	const gmail = new GmailSimulator({ store, faults });

	const control = async (request: Incoming): Promise<Answer> => {
		const { method, path } = request;
		const body = objectOf(request.body);
		const bad = (message: string) => json(400, { error: message });
		if (body === null) return bad('The body must be a JSON object');
		let match: RegExpExecArray | null;
		if (method === 'GET' && path === '/simulator')
			return json(200, {
				routes: CONTROL_ROUTES,
				apiSettings: apiSettingsFor(settings, 'https://<API>/payments/ccavenue/return'),
				preload: preloadOption(address),
			});
		if (method === 'GET' && path === '/simulator/state')
			return json(200, { ...store.state, faults: faults.list() });
		if (method === 'GET' && path === '/simulator/log') return json(200, store.state.log);
		if (method === 'POST' && path === '/simulator/reset') {
			store.reset();
			faults.clear();
			return json(200, { reset: true });
		}
		if (path === '/simulator/plans') {
			if (method === 'DELETE') {
				store.state.plans = [];
				store.save();
				return json(200, { plans: [] });
			}
			const plan = readPlan(body);
			if (typeof plan === 'string') return bad(plan);
			store.state.plans.push(plan);
			store.save();
			return json(201, plan);
		}
		if (path === '/simulator/faults') {
			if (method === 'DELETE') {
				faults.clear();
				return json(200, { faults: [] });
			}
			const fault = readFault(body);
			if (typeof fault === 'string') return bad(fault);
			faults.add(fault);
			return json(201, fault);
		}
		if (method === 'POST' && path === '/simulator/settings') {
			if (typeof body['latencyMs'] === 'number' && body['latencyMs'] >= 0) settings.latencyMs = body['latencyMs'];
			if (typeof body['ccavenueRefundStatus'] === 'string')
				store.state.ccavenueRefundStatus = body['ccavenueRefundStatus'];
			if (typeof body['rates'] === 'object' && body['rates'])
				settings.rates = { ...settings.rates, ...(body['rates'] as Record<string, number>) };
			store.save();
			return json(200, {
				latencyMs: settings.latencyMs,
				ccavenueRefundStatus: store.state.ccavenueRefundStatus,
				rates: settings.rates,
			});
		}
		if ((match = /^\/simulator\/ccavenue\/orders\/([^/]+)$/.exec(path))) {
			const order = ccavenue.settle(
				decodeURIComponent(match[1] as string),
				typeof body['status'] === 'string' ? body['status'] : null,
				body['reveal'] === true,
			);
			if (!order) return json(404, { error: 'No such CCAvenue order' });
			const notified = body['notify'] === true ? await ccavenue.notify(order) : null;
			return json(200, { order, notified });
		}
		if ((match = /^\/simulator\/ccavenue\/refunds\/([^/]+)$/.exec(path))) {
			const reference = decodeURIComponent(match[1] as string);
			const refund = store.state.refunds.find(
				(entry) => entry.gateway === 'ccavenue' && entry.reference === reference,
			);
			if (!refund) return json(404, { error: 'No such CCAvenue refund' });
			refund.status = String(body['status'] ?? refund.status);
			store.save();
			return json(200, refund);
		}
		if ((match = /^\/simulator\/(ccavenue|paypal)\/invoices\/([^/]+)\/pay$/.exec(path))) {
			const invoiceId = decodeURIComponent(match[2] as string);
			const amount = typeof body['amount'] === 'string' ? body['amount'] : null;
			const value = typeof body['value'] === 'string' ? body['value'] : amount;
			const status = typeof body['status'] === 'string' ? body['status'] : null;
			const pending = readPending(body['pending']);
			if (typeof pending === 'string') return bad(pending);
			const at = typeof body['at'] === 'string' ? Date.parse(body['at']) : Date.now();
			if (Number.isNaN(at)) return bad('at must be a date and time');
			const paid =
				match[1] === 'ccavenue'
					? ccavenue.payInvoice(invoiceId, amount, status, at)
					: paypal.payInvoice(invoiceId, value, status, pending, at);
			if (paid === 'missing') return json(404, { error: 'No such invoice' });
			if (paid === 'expired')
				return json(410, {
					error: 'The link has run out (CCAvenue’s own validity ended), so CCAvenue refuses it',
				});
			if (paid === 'wholeOnly')
				return json(409, {
					error: 'PayPal takes the whole amount on this invoice (no part payments). To record a part payment made by hand in PayPal, send status MARKED_AS_PARTIALLY_PAID.',
				});
			return json(200, store.state.invoices[invoiceId]);
		}
		if (method === 'POST' && (match = /^\/simulator\/paypal\/invoices\/([^/]+)\/clear$/.exec(path))) {
			const status = body['status'] === 'COMPLETED' || body['status'] === 'FAILED' ? body['status'] : null;
			const invoice = paypal.clearInvoice(decodeURIComponent(match[1] as string), status);
			return invoice ? json(200, invoice) : json(404, { error: 'No such invoice' });
		}
		if ((match = /^\/simulator\/paypal\/captures\/([^/]+)$/.exec(path))) {
			const order = paypal.settleCapture(
				decodeURIComponent(match[1] as string),
				String(body['status'] ?? 'COMPLETED'),
			);
			if (!order) return json(404, { error: 'No such PayPal capture' });
			const eventType =
				order.captureStatus === 'COMPLETED' ? 'PAYMENT.CAPTURE.COMPLETED' : 'PAYMENT.CAPTURE.DENIED';
			const webhook =
				body['webhook'] === true
					? await paypal.sendWebhook(eventType, paypal.resourceOf(eventType, order))
					: null;
			return json(200, { order, webhook });
		}
		if (method === 'POST' && path === '/simulator/paypal/webhooks') {
			const eventType = String(body['eventType'] ?? '');
			const resource = paypal.paymentResource(eventType, String(body['orderId'] ?? ''));
			if (!eventType || !resource) return bad('eventType and the orderId of a PayPal order are needed');
			return json(200, await paypal.sendWebhook(eventType, resource));
		}
		if (method === 'POST' && path === '/simulator/paypal/disputes') {
			const chargeback = body['chargeback'] === true;
			const resource = paypal.openDispute(
				String(body['captureId'] ?? ''),
				typeof body['value'] === 'string' ? body['value'] : null,
				String(body['reason'] ?? 'MERCHANDISE_OR_SERVICE_NOT_RECEIVED'),
				chargeback,
			);
			if (!resource) return json(404, { error: 'No such PayPal capture' });
			const webhook =
				body['webhook'] === true ? await paypal.sendWebhook('CUSTOMER.DISPUTE.CREATED', resource) : null;
			return json(201, { dispute: resource, webhook });
		}
		if (method === 'POST' && path === '/simulator/payouts') {
			const payout = readPayoutRequest(body);
			if (typeof payout === 'string') return bad(payout);
			return json(201, makePayout(store, payout, settings.charges, settings.rates));
		}
		if (method === 'GET' && (match = /^\/simulator\/payouts\/(ccavenue|paypal)\.csv$/.exec(path))) {
			const payout = readPayoutRequest({ ...Object.fromEntries(request.query), gateway: match[1] });
			if (typeof payout === 'string') return bad(payout);
			return text(
				200,
				makePayout(store, payout, settings.charges, settings.rates).csv,
				'text/csv; charset=utf-8',
			);
		}
		return json(404, { error: 'No such simulator route', routes: CONTROL_ROUTES });
	};

	const route = async (request: Incoming): Promise<Answer> => {
		const { method, path } = request;
		// The shopper's pages (buttons post here as forms).
		let match: RegExpExecArray | null;
		if (method === 'POST' && (match = /^\/simulator\/ccavenue\/pay\/([^/]+)$/.exec(path)))
			return ccavenue.choose(decodeURIComponent(match[1] as string), request);
		if (method === 'POST' && (match = /^\/simulator\/paypal\/approve\/([^/]+)$/.exec(path)))
			return paypal.choose(decodeURIComponent(match[1] as string), request);
		if (method === 'GET' && (match = /^\/simulator\/(ccavenue|paypal)\/invoices\/([^/]+)$/.exec(path))) {
			const invoice = store.state.invoices[decodeURIComponent(match[2] as string)];
			if (!invoice) return page(messagePage('Error', 'No such payment request.'));
			return page(
				choicePage(
					'Payment request',
					[
						`Reference ${invoice.number}`,
						`Amount ${invoice.currency} ${invoice.amount}`,
						`Status ${invoice.status}`,
					],
					`/simulator/${match[1]}/invoices/${encodeURIComponent(invoice.id)}/paid`,
					[{ value: 'pay', label: 'Pay' }],
				),
			);
		}
		if (method === 'POST' && (match = /^\/simulator\/(ccavenue|paypal)\/invoices\/([^/]+)\/paid$/.exec(path))) {
			const invoiceId = decodeURIComponent(match[2] as string);
			const paid =
				match[1] === 'ccavenue'
					? ccavenue.payInvoice(invoiceId, null, null)
					: paypal.payInvoice(invoiceId, null, null);
			const words = {
				paid: 'The payment request is paid.',
				missing: 'No such payment request.',
				expired: 'This payment request has expired.',
				wholeOnly: 'This payment request takes the whole amount.',
			};
			return page(messagePage(paid === 'paid' ? 'Paid' : 'Error', words[paid]));
		}
		if (path.startsWith('/simulator')) return control(request);
		// What the API's adapters and the shopper's browser call, as the gateways would answer.
		await wait(settings.latencyMs);
		if (path === '/transaction/transaction.do') return ccavenue.paymentPage(request);
		if (method === 'POST' && path === '/apis/servlet/DoWebTrans') return ccavenue.merchantApi(request);
		if (method === 'GET' && path === '/checkoutnow') return paypal.approvalPage(request);
		const mailAnswer = await gmail.handle(request);
		if (mailAnswer) return mailAnswer;
		const answer = await paypal.handle(request);
		if (answer) return answer;
		store.log('simulator', 'unknown', `${method} ${path}`);
		return json(404, { name: 'NOT_FOUND', message: `The simulator does not play ${method} ${path}` });
	};

	const server: Server = createServer((request: IncomingMessage, response: ServerResponse) => {
		void (async () => {
			const body = await readBody(request);
			// A server's request always has its method and URL; Node gives header names in lower case.
			const url = new URL(request.url as string, 'http://simulator.invalid');
			const answer =
				body === null
					? text(413, 'Too large')
					: await route({
							method: request.method as string,
							path: url.pathname,
							query: url.searchParams,
							headers: Object.fromEntries(
								Object.entries(request.headersDistinct).map(([name, values]) => [
									name,
									(values as string[])[0],
								]),
							),
							body,
						}).catch((error: unknown) => json(500, { error: String(error) }));
			response.writeHead(answer.status, { 'content-type': answer.type, ...answer.headers });
			response.end(answer.body);
		})();
	});

	await new Promise<void>((resolve, reject) => {
		server.once('error', reject);
		server.listen(settings.port, settings.host, () => resolve());
	});
	const { port } = server.address() as AddressInfo;
	const host = settings.host === '::1' ? '[::1]' : settings.host;
	address = `http://${host}:${port}`;
	store.log('simulator', 'start', address);

	return {
		address,
		settings,
		store,
		preload: preloadOption(address),
		apiSettings: (ccavenueReturnUrl: string) => apiSettingsFor(settings, ccavenueReturnUrl),
		close: () =>
			new Promise<void>((resolve) => {
				ccavenue.close();
				server.closeAllConnections();
				server.close(() => resolve());
			}),
	};
}
