import { createHash } from 'node:crypto';

import {
	PaymentGatewayError,
	type CreatedPaymentRequest,
	type CreatePaymentRequestInput,
	type FoundPaymentRequest,
	type PaymentRequestReach,
	type PaymentRequestStatusReport,
} from '@saha-textile/core-domain';

import { paymentTime } from '../payment-time';

import { parseAmount } from './ccavenue-wire';

import type { CcavenueMerchantApi } from './ccavenue-merchant-api';

/**
 * CCAvenue Quick Invoice (HDFC API document § 13 and § 15; orders brief "payment requests", owner
 * 2026-11-20): CCAvenue emails and texts the customer its own request and gives back a short link
 * (payit.cc/…) and an invoice id we check the status with. HDFC's document prints no call to cancel
 * a quick invoice, so a request we cancel simply stops being forwarded to and runs out by its
 * validity.
 */

/**
 * Our reference as CCAvenue takes it: letters, digits, hyphen and underscore, 25 at most. A longer one keeps its first 16
 * characters and adds 8 from a hash of the whole reference, so two long references that start alike never clash.
 */
export function ccavenueMerchantReference(reference: string): string {
	const clean = reference.replace(/[^A-Za-z0-9_-]/g, '-');
	if (clean.length <= 25) return clean;
	// base64url uses only letters, digits, hyphen and underscore: what CCAvenue takes.
	const tail = createHash('sha256').update(reference).digest('base64url').slice(0, 8);
	return `${clean.slice(0, 16)}-${tail}`;
}

/** A paid record's amount in paise, read without float arithmetic; one we cannot read is refused, never taken as 0. */
function paidMinor(value: unknown): number {
	const minor = parseAmount(String(value ?? ''));
	if (minor === null) throw new PaymentGatewayError('unreadable', 'CCAvenue sent a paid amount we cannot read');
	return minor;
}

/** Two decimals, from minor units. */
const amountText = (minor: number): string => (minor / 100).toFixed(2);

/** CCAvenue's own SMS wording placeholders are its own; ours fills only what is ours. */
const clip = (text: string, max: number): string => (text.length > max ? text.slice(0, max) : text);

/**
 * The ten digits CCAvenue texts: `customer_mobile_no` is Numeric (10) (HDFC merchant API, Generate Invoice), so only an
 * Indian mobile. Any other number gets CCAvenue's email alone.
 */
function indianMobileOf(mobile: CreatePaymentRequestInput['customer']['mobile']): string | null {
	return mobile && mobile.countryCallingCode === '91' && /^[6-9]\d{9}$/.test(mobile.number) ? mobile.number : null;
}

/** Where CCAvenue's own quick invoice reaches this contact: by email, by SMS to an Indian mobile, or neither. */
export function quickInvoiceReach(
	customer: Pick<CreatePaymentRequestInput['customer'], 'email' | 'mobile'>,
): PaymentRequestReach {
	return { email: !!customer.email, sms: indianMobileOf(customer.mobile) !== null, needs: 'emailOrIndianMobile' };
}

export async function generateQuickInvoice(
	api: CcavenueMerchantApi,
	input: CreatePaymentRequestInput,
): Promise<CreatedPaymentRequest> {
	if (input.currency !== 'INR')
		throw new PaymentGatewayError('invalid-request', 'CCAvenue quick invoices are sent in rupees here');
	const indianMobile = indianMobileOf(input.customer.mobile);
	const email = input.customer.email;
	if (!email && !indianMobile)
		throw new PaymentGatewayError('invalid-request', 'CCAvenue needs an email or an Indian mobile number');
	const delivery = email && indianMobile ? 'BOTH' : email ? 'EMAIL' : 'SMS';
	const reference = ccavenueMerchantReference(input.reference);
	const request: Record<string, string> = {
		customer_name: clip(input.customer.name, 60),
		customer_email_id: email ?? '',
		customer_email_subject: clip(input.emailSubject, 100),
		customer_mobile_no: indianMobile ?? '',
		valid_for: String(input.validDays),
		valid_type: 'days',
		currency: 'INR',
		amount: amountText(input.amountMinor),
		invoice_description: clip(`Order ${input.orderNumber}`, 500),
		merchant_reference_no: reference,
		bill_delivery_type: delivery,
	};
	if (input.smsText && delivery !== 'EMAIL') request.sms_content = clip(input.smsText, 300);
	const result = await api.call('generateQuickInvoice', request);
	if (result.kind === 'no-record')
		throw new PaymentGatewayError('rejected', 'CCAvenue refused the quick invoice', result.code);
	const body = result.body as Record<string, unknown>;
	const invoiceId = String(body.invoice_id ?? '').trim();
	const url = String(body.tiny_url ?? '').trim();
	if (!invoiceId || !url || String(body.invoice_status ?? '0') !== '0') {
		throw new PaymentGatewayError(
			'rejected',
			'CCAvenue did not create the quick invoice',
			String(body.error_code ?? '') || null,
		);
	}
	return {
		gatewayRequestId: invoiceId,
		url: url.replace(/^http:\/\//, 'https://'),
		auditRecord: { invoice_id: invoiceId, merchant_reference_no: reference, bill_delivery_type: delivery },
	};
}

/** Order statuses that mean the money arrived, from the invoice's order records. */
const PAID_STATUSES = new Set(['Shipped', 'Successful', 'Success', 'Delivered']);

export async function quickInvoiceStatus(
	api: CcavenueMerchantApi,
	invoiceId: string,
): Promise<PaymentRequestStatusReport> {
	if (!/^\d{1,25}$/.test(invoiceId))
		throw new PaymentGatewayError('invalid-request', 'CCAvenue invoice id is not numeric');
	const records = await invoiceRecords(api, { invoice_id: invoiceId });
	if (!records)
		return { gatewayRequestId: invoiceId, state: 'unknown', payments: [], auditRecord: { invoice_id: invoiceId } };
	return reportOf(invoiceId, records);
}

/**
 * A quick invoice looked up by our own number (`invoice_no`, "Reference number generated from the merchant end"), for one
 * whose answer never came. HDFC's document prints the order records of an invoice's payments and no invoice id among
 * them, so a paid one is found with its payments, and its id only when CCAvenue names it; null when there is no record.
 */
export async function findQuickInvoice(
	api: CcavenueMerchantApi,
	reference: string,
): Promise<FoundPaymentRequest | null> {
	const records = await invoiceRecords(api, { invoice_no: ccavenueMerchantReference(reference) });
	if (!records) return null;
	const invoiceId = records.map((record) => String(record.invoice_id ?? '').trim()).find(Boolean) ?? null;
	return { gatewayRequestId: invoiceId, url: null, report: reportOf(invoiceId ?? '', records) };
}

/** One lookup of CCAvenue's quick invoices; null when it answers that it holds no such record. */
async function invoiceRecords(
	api: CcavenueMerchantApi,
	by: Record<string, string>,
): Promise<Array<Record<string, unknown>> | null> {
	const result = await api.call('invoiceList', { ...by, invoice_type: 'quick', page_no: '1' });
	if (result.kind === 'no-record') return null;
	const body = result.body as Record<string, unknown>;
	return (
		Array.isArray(body.invoice_List)
			? body.invoice_List
			: Array.isArray(body.order_Status_List)
				? body.order_Status_List
				: []
	) as Array<Record<string, unknown>>;
}

function reportOf(invoiceId: string, records: Array<Record<string, unknown>>): PaymentRequestStatusReport {
	const readAt = new Date();
	// Rows without a payment reference are left out before their amounts are read: only real payments must be readable.
	const payments = records
		.filter((record) => PAID_STATUSES.has(String(record.order_status ?? '')) && String(record.reference_no ?? ''))
		.map((record) => ({
			gatewayReference: String(record.reference_no),
			amountMinor: paidMinor(record.order_amt),
			currency: String(record.order_currncy ?? record.order_curr ?? 'INR'),
			at: paymentTime(record.order_date_time, readAt),
			method: record.order_option_type ? String(record.order_option_type) : null,
		}));
	return {
		gatewayRequestId: invoiceId,
		state: payments.length ? 'paid' : 'open',
		payments,
		auditRecord: { invoice_id: invoiceId, records: String(records.length) },
	};
}
