import { createCipheriv, createDecipheriv, createHash } from 'node:crypto';

import type { Faults } from './faults.ts';
import { wait } from './faults.ts';
import type { Answer, Incoming } from './http.ts';
import { formOf, linkBases, minorOf, objectOf, page, rupeesText, text } from './http.ts';
import { choicePage, closedPage, messagePage, postBackPage } from './pages.ts';
import type { CcavenueKeys } from './settings.ts';
import type { CcavenueOrder, CcavenueOutcome, PaymentWay, Plan, StateStore } from './state.ts';

/**
 * CCAvenue (HDFC's non-seamless kit) as the API's adapter speaks to it: the billing page the browser is posted to,
 * the browser's return to `redirect_url`, the server-to-server status notice, and the merchant API (`DoWebTrans`:
 * Status, refunds, refund details, Quick Invoice). Messages use the kit's own encryption: AES-128-CBC, the key being
 * MD5 of the working key, a fixed IV, hex text.
 */

const IV = Buffer.from([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]);

export class KitCipher {
	readonly #key: Buffer;

	constructor(workingKey: string) {
		this.#key = createHash('md5').update(workingKey, 'utf8').digest();
	}

	encrypt(plain: string): string {
		const cipher = createCipheriv('aes-128-cbc', this.#key, IV);
		return Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]).toString('hex');
	}

	/** The plain text, or null when the text was not encrypted with this key. */
	decrypt(hex: string): string | null {
		try {
			const decipher = createDecipheriv('aes-128-cbc', this.#key, IV);
			return Buffer.concat([decipher.update(hex.trim(), 'hex'), decipher.final()]).toString('utf8');
		} catch {
			return null;
		}
	}
}

/** `name=value&name=value&` as CCAvenue writes it (values unescaped). */
export function pairsOf(plain: string): Record<string, string> {
	const pairs: Record<string, string> = {};
	for (const segment of plain.split('&')) {
		const at = segment.indexOf('=');
		if (at > 0) pairs[segment.slice(0, at)] = segment.slice(at + 1);
	}
	return pairs;
}

export const joinPairs = (pairs: Readonly<Record<string, string>>): string =>
	Object.entries(pairs)
		.map(([name, value]) => `${name}=${value}&`)
		.join('');

/** What each outcome leaves: the browser return's status, the Status API's, and the reasons. */
const OUTCOMES: Record<
	Exclude<CcavenueOutcome, 'abandon'>,
	{ hosted: string; api: string; hidden?: boolean; fraud?: 'High'; failure?: string; bank: string }
> = {
	success: { hosted: 'Success', api: 'Successful', bank: 'Approved' },
	failure: { hosted: 'Failure', api: 'Unsuccessful', failure: 'Declined by issuer', bank: 'Declined by issuer' },
	cancel: { hosted: 'Aborted', api: 'Aborted', failure: 'Cancelled by the shopper', bank: 'Cancelled' },
	pending: { hosted: 'Success', api: 'Awaited', bank: 'Awaited' },
	timeout: { hosted: 'Timeout', api: 'Timeout', failure: 'Session timed out', bank: 'Timeout' },
	fraud: { hosted: 'Success', api: 'Successful', fraud: 'High', bank: 'Approved' },
	noRecord: { hosted: 'Success', api: 'Successful', hidden: true, bank: 'Approved' },
};

const WAYS: Record<PaymentWay, { mode: string; option: string; card: string }> = {
	upi: { mode: 'Unified Payments', option: 'OPTUPI', card: 'UPI' },
	card: { mode: 'Credit Card', option: 'OPTCRDC', card: 'Visa' },
	netBanking: { mode: 'Net Banking', option: 'OPTNBK', card: 'HDFC Bank' },
	wallet: { mode: 'Wallet', option: 'OPTWLT', card: 'Wallet' },
};

/** What paying a payment request came to. */
export type InvoicePaid = 'paid' | 'missing' | 'expired';

const DAY_MS = 86_400_000;
const UNIT_MS: Readonly<Record<string, number>> = { minutes: 60_000, hours: 3_600_000, days: DAY_MS };

/** When a Quick Invoice made at `from` stops being payable (`valid_for` in `valid_type`, days by default); null: never. */
export function validUntil(from: number, validFor: string | undefined, validType: string | undefined): string | null {
	const count = Number(validFor);
	if (!(count > 0)) return null;
	return new Date(from + count * (UNIT_MS[String(validType)] ?? DAY_MS)).toISOString();
}

/** The Status API's statuses a refund can be taken from. */
const REFUNDABLE = new Set(['Successful', 'Shipped', 'Refunded']);

/** CCAvenue's day and time, `dd/mm/yyyy hh:mm:ss`. */
function kitTime(at: Date): string {
	const two = (value: number) => String(value).padStart(2, '0');
	return `${two(at.getUTCDate())}/${two(at.getUTCMonth() + 1)}/${at.getUTCFullYear()} ${two(at.getUTCHours())}:${two(at.getUTCMinutes())}:${two(at.getUTCSeconds())}`;
}

/** A record's day and time as HDFC's document prints them: India's, `yyyy-mm-dd hh:mm:ss.SSS`, with no zone. */
function recordTime(at: Date): string {
	return new Date(at.getTime() + 330 * 60_000).toISOString().replace('T', ' ').replace('Z', '');
}

export interface CcavenueDeps {
	keys: CcavenueKeys;
	store: StateStore;
	faults: Faults;
	/** The simulator's own address, for links it hands out to a call made to it directly. */
	address: () => string;
	notifyUrl: () => string | null;
	post: (url: string, body: string, type: string) => Promise<number>;
}

export class CcavenueSimulator {
	readonly #deps: CcavenueDeps;
	readonly #cipher: KitCipher;
	readonly #timers = new Set<ReturnType<typeof setTimeout>>();

	constructor(deps: CcavenueDeps) {
		this.#deps = deps;
		this.#cipher = new KitCipher(deps.keys.workingKey);
	}

	/** Stops the notices still waiting to be sent. */
	close(): void {
		for (const timer of this.#timers) clearTimeout(timer);
		this.#timers.clear();
	}

	/* ------------------------------------------------------------------ the billing page */

	/** The browser posts `encRequest` and `access_code` here: a planned payment ends at once, else a choice page. */
	async paymentPage(request: Incoming): Promise<Answer> {
		const fault = this.#deps.faults.take('ccavenue', 'paymentPage');
		if (fault) await wait(fault.delayMs);
		if (fault?.status) return text(fault.status, 'The payment page is not available');
		const form = { ...Object.fromEntries(request.query), ...formOf(request.body) };
		if (form['access_code'] !== this.#deps.keys.accessCode)
			return page(messagePage('Error', 'Invalid access code (10002).'));
		const plain = this.#cipher.decrypt(form['encRequest'] ?? '');
		const fields = plain === null ? null : pairsOf(plain);
		const amountMinor = minorOf(fields?.['amount'] ?? '');
		const orderId = fields?.['order_id'] ?? '';
		if (
			!fields ||
			fields['merchant_id'] !== this.#deps.keys.merchantId ||
			!/^[A-Za-z0-9-]{1,30}$/.test(orderId) ||
			fields['currency'] !== 'INR' ||
			amountMinor === null ||
			!fields['redirect_url']
		)
			return page(messagePage('Error', 'The payment request could not be read (10001).'));
		const store = this.#deps.store;
		const known = store.state.ccavenue[orderId];
		if (known && known.apiStatus !== 'Initiated')
			return page(messagePage('Error', 'This order id has been processed already (10032).'));
		const order: CcavenueOrder = known ?? {
			orderId,
			tracking: String(110_000_000_000 + store.next()),
			amountMinor,
			paidMinor: amountMinor,
			redirectUrl: fields['redirect_url'],
			cancelUrl: fields['cancel_url'] || fields['redirect_url'],
			hostedStatus: '',
			apiStatus: 'Initiated',
			hidden: false,
			fraud: 'NR',
			bankResponse: '',
			failureMessage: '',
			way: 'upi',
			createdAt: new Date().toISOString(),
			paidOutIn: null,
		};
		store.state.ccavenue[orderId] = order;
		store.log('ccavenue', 'paymentPage', `${orderId} ${rupeesText(amountMinor)}`);
		store.save();
		const plan = store.takePlan('ccavenue', orderId);
		if (plan) return this.finish(order, plan);
		return page(
			choicePage(
				'CCAvenue test payment',
				[`Order ${orderId}`, `Amount ₹${rupeesText(amountMinor)}`],
				`/simulator/ccavenue/pay/${encodeURIComponent(orderId)}`,
				[
					{ value: 'success', label: 'Pay' },
					{ value: 'failure', label: 'Fail (declined)' },
					{ value: 'cancel', label: 'Cancel' },
					{ value: 'pending', label: 'Pending (Awaited)' },
					{ value: 'noRecord', label: 'Paid, status not yet known' },
					{ value: 'timeout', label: 'Time out' },
					{ value: 'fraud', label: 'Paid, high fraud risk' },
					{ value: 'abandon', label: 'Close without returning' },
				],
			),
		);
	}

	/** A button on the choice page. */
	choose(orderId: string, request: Incoming): Answer {
		const order = this.#deps.store.state.ccavenue[orderId];
		const outcome = formOf(request.body)['outcome'] as CcavenueOutcome | undefined;
		if (!order || order.apiStatus !== 'Initiated' || !outcome || !(outcome in OUTCOMES || outcome === 'abandon'))
			return page(messagePage('Error', 'This payment is not waiting for a choice.'));
		return this.finish(order, {
			gateway: 'ccavenue',
			outcome,
			match: null,
			returnDelayMs: 0,
			notifyAfterMs: null,
			paidMinor: null,
			way: 'upi',
		});
	}

	/** Ends a payment as planned and sends the browser back (or not, for `abandon`). */
	finish(order: CcavenueOrder, plan: Plan): Answer {
		const store = this.#deps.store;
		order.way = plan.way;
		if (plan.outcome === 'abandon') {
			store.log('ccavenue', 'abandon', order.orderId);
			store.save();
			return page(closedPage());
		}
		const result = OUTCOMES[plan.outcome as Exclude<CcavenueOutcome, 'abandon'>];
		order.hostedStatus = result.hosted;
		order.apiStatus = result.api;
		order.hidden = result.hidden === true;
		order.fraud = result.fraud ?? 'NR';
		order.failureMessage = result.failure ?? '';
		order.bankResponse = result.bank;
		if (plan.paidMinor !== null) order.paidMinor = plan.paidMinor;
		store.log('ccavenue', 'paid', `${order.orderId} ${plan.outcome} ${order.tracking}`);
		store.save();
		if (plan.notifyAfterMs !== null) this.#notifyLater(order, plan.notifyAfterMs);
		const target = plan.outcome === 'cancel' ? order.cancelUrl : order.redirectUrl;
		return page(postBackPage(target, this.returnFields(order), plan.returnDelayMs));
	}

	/** What the browser (or the status notice) carries back: `encResp` and the clear order number. */
	returnFields(order: CcavenueOrder): Record<string, string> {
		const way = WAYS[order.way];
		const plain = joinPairs({
			order_id: order.orderId,
			tracking_id: order.tracking,
			bank_ref_no: `BR${order.tracking}`,
			order_status: order.hostedStatus,
			failure_message: order.failureMessage,
			payment_mode: way.mode,
			card_name: way.card,
			status_code: 'null',
			status_message: order.hostedStatus === 'Success' ? 'Y' : 'N',
			currency: 'INR',
			amount: rupeesText(order.paidMinor),
			trans_date: kitTime(new Date(order.createdAt)),
		});
		return { encResp: this.#cipher.encrypt(plain), orderNo: order.orderId };
	}

	#notifyLater(order: CcavenueOrder, delayMs: number): void {
		const timer = setTimeout(() => {
			this.#timers.delete(timer);
			void this.notify(order);
		}, delayMs);
		this.#timers.add(timer);
	}

	/** The server-to-server status notice (Dynamic Event Notification) to the notify address; its HTTP status. */
	async notify(order: CcavenueOrder): Promise<number | null> {
		const url = this.#deps.notifyUrl();
		if (!url) return null;
		const status = await this.#deps
			.post(url, new URLSearchParams(this.returnFields(order)).toString(), 'application/x-www-form-urlencoded')
			.catch(() => 0);
		this.#deps.store.log('ccavenue', 'notify', `${order.orderId} → ${status}`);
		this.#deps.store.save();
		return status;
	}

	/** A test settles what the Status API says later (a pending payment that clears, a record that appears). */
	settle(orderId: string, apiStatus: string | null, reveal: boolean): CcavenueOrder | null {
		const order = this.#deps.store.state.ccavenue[orderId];
		if (!order) return null;
		if (apiStatus) order.apiStatus = apiStatus;
		if (reveal) order.hidden = false;
		this.#deps.store.log('ccavenue', 'settle', `${orderId} ${order.apiStatus}`);
		this.#deps.store.save();
		return order;
	}

	/* ------------------------------------------------------------------ the merchant API */

	#envelope(body: Record<string, unknown>): Answer {
		return text(200, `status=0&enc_response=${this.#cipher.encrypt(JSON.stringify(body))}`);
	}

	#refused(code: string): Answer {
		return text(200, `status=1&enc_response=Failure&enc_error_code=${code}`);
	}

	async merchantApi(request: Incoming): Promise<Answer> {
		const form = formOf(request.body);
		const command = form['command'] ?? '';
		const fault = this.#deps.faults.take('ccavenue', command);
		if (fault) await wait(fault.delayMs);
		if (fault?.status) return text(fault.status, 'Service unavailable');
		if (form['access_code'] !== this.#deps.keys.accessCode) return this.#refused('51407');
		const plain = this.#cipher.decrypt(form['enc_request'] ?? '');
		const body = plain ? (objectOf(plain) as Record<string, string> | null) : null;
		if (!body) return this.#refused('51419');
		this.#deps.store.log('ccavenue', command, JSON.stringify(body));
		const answer = this.#command(command, body, request);
		this.#deps.store.save();
		return fault?.loseAnswer ? text(502, 'Bad gateway') : answer;
	}

	#command(command: string, body: Record<string, string>, request: Incoming): Answer {
		switch (command) {
			case 'orderStatusTracker':
				return this.#status(body);
			case 'refundOrder':
				return this.#refund(body);
			case 'getRefundDetails':
				return this.#refundDetails(body);
			case 'generateQuickInvoice':
				return this.#quickInvoice(body, request);
			case 'invoiceList':
				return this.#invoiceList(body);
			default:
				return this.#refused('51001');
		}
	}

	#status(body: Record<string, string>): Answer {
		const order = this.#deps.store.state.ccavenue[body['order_no'] ?? ''];
		if (!order || order.hidden || (body['reference_no'] && body['reference_no'] !== order.tracking))
			return this.#refused('51419');
		const way = WAYS[order.way];
		const paid = rupeesText(order.paidMinor);
		return this.#envelope({
			reference_no: order.tracking,
			order_no: order.orderId,
			order_status: order.apiStatus,
			order_amt: paid,
			order_gross_amt: paid,
			order_capt_amt: paid,
			order_currncy: 'INR',
			order_option_type: way.option,
			order_card_name: way.card,
			order_bank_ref_no: `BR${order.tracking}`,
			order_bank_response: order.bankResponse,
			order_fraud_status: order.fraud,
			order_status_date_time: recordTime(new Date()),
			error_code: '',
			status: '0',
		});
	}

	#refund(body: Record<string, string>): Answer {
		const store = this.#deps.store;
		const order = Object.values(store.state.ccavenue).find((entry) => entry.tracking === body['reference_no']);
		const reference = body['refund_ref_no'] ?? '';
		const amountMinor = minorOf(body['refund_amount'] ?? '');
		const refusal = (code: string, reason: string) =>
			this.#envelope({ refund_status: '1', reason, error_code: code });
		if (!order) return refusal('51310', 'Invalid reference number');
		if (store.state.refunds.some((refund) => refund.gateway === 'ccavenue' && refund.reference === reference))
			return refusal('51309', 'Duplicate refund reference number');
		if (!REFUNDABLE.has(order.apiStatus)) return refusal('51328', 'Order is not in a refundable state');
		const left = order.paidMinor - store.refundedOn('ccavenue', order.tracking);
		if (amountMinor === null || amountMinor <= 0 || amountMinor > left)
			return refusal('51329', 'Refund amount is more than the amount left to refund');
		store.state.refunds.push({
			gateway: 'ccavenue',
			id: `RF${store.next()}`,
			reference,
			paymentReference: order.tracking,
			amountMinor,
			status: store.state.ccavenueRefundStatus,
			at: new Date().toISOString(),
		});
		if (amountMinor === left) order.apiStatus = 'Refunded';
		return this.#envelope({ refund_status: '0', reason: '', error_code: '' });
	}

	#refundDetails(body: Record<string, string>): Answer {
		const reference = body['reference_no'] ?? '';
		const store = this.#deps.store;
		if (!Object.values(store.state.ccavenue).some((order) => order.tracking === reference))
			return this.#refused('51419');
		return this.#envelope({
			reference_no: reference,
			refund_list: store.state.refunds
				.filter((refund) => refund.gateway === 'ccavenue' && refund.paymentReference === reference)
				.map((refund) => ({
					refund_amt: rupeesText(refund.amountMinor),
					refund_status: refund.status,
					refund_mer_ref_no: refund.reference,
					refund_bank_ref_no: refund.id,
					refund_issue_date: kitTime(new Date(refund.at)),
				})),
			error_code: '',
			status: '0',
		});
	}

	/** A payment request, its link on CCAvenue's payment host when reached through the redirect. */
	#quickInvoice(body: Record<string, string>, request: Incoming): Answer {
		const store = this.#deps.store;
		const id = String(9_100_000_000 + store.next());
		const now = Date.now();
		store.state.invoices[id] = {
			gateway: 'ccavenue',
			id,
			number: body['merchant_reference_no'] ?? '',
			currency: 'INR',
			amount: body['amount'] ?? '0.00',
			status: 'open',
			payments: [],
			createdAt: new Date(now).toISOString(),
			validUntil: validUntil(now, body['valid_for'], body['valid_type']),
		};
		return this.#envelope({
			invoice_id: id,
			tiny_url: `${linkBases(request, this.#deps.address()).browser}/simulator/ccavenue/invoices/${id}`,
			invoice_status: '0',
			error_code: '',
			status: '0',
		});
	}

	#invoiceList(body: Record<string, string>): Answer {
		// By CCAvenue's own id, or by the merchant's number (`invoice_no`) given when it was made.
		const { invoices } = this.#deps.store.state;
		const number = body['invoice_no'];
		const invoice = number
			? Object.values(invoices).findLast((row) => row.gateway === 'ccavenue' && row.number === number)
			: invoices[body['invoice_id'] ?? ''];
		if (!invoice || invoice.gateway !== 'ccavenue') return this.#refused('51419');
		return this.#envelope({
			invoice_List: invoice.payments.map((payment) => ({
				reference_no: payment.reference,
				order_no: invoice.number,
				order_status: payment.status,
				order_amt: payment.amount,
				order_currncy: 'INR',
				order_date_time: recordTime(new Date(payment.at)),
				order_option_type: 'OPTUPI',
			})),
			error_code: '',
			status: '0',
		});
	}

	/**
	 * The shopper pays a Quick Invoice (its page's button, or a test), now or at `at`. CCAvenue has no call to cancel one,
	 * so it is payable until its own validity ends, even after the shop cancelled or ended its request (audit card A-41);
	 * after that CCAvenue refuses it.
	 */
	payInvoice(id: string, amount: string | null, status: string | null, at: number = Date.now()): InvoicePaid {
		const store = this.#deps.store;
		const invoice = store.state.invoices[id];
		if (!invoice || invoice.gateway !== 'ccavenue') return 'missing';
		if (invoice.validUntil && at > Date.parse(invoice.validUntil)) return 'expired';
		invoice.payments.push({
			reference: String(110_000_000_000 + store.next()),
			amount: amount ?? invoice.amount,
			status: status ?? 'Successful',
			at: new Date(at).toISOString(),
		});
		invoice.status = 'paid';
		store.log('ccavenue', 'invoicePaid', id);
		store.save();
		return 'paid';
	}
}
