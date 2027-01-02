import { Inject, Injectable, Logger, type OnModuleInit, Optional, ServiceUnavailableException } from '@nestjs/common';
import type { EDocumentByHandReason, EInvoiceRecord, EWayBillRecord, Order, TaxInvoice } from '@saha-textile/contracts';
import {
	buildEInvoiceJson,
	eDocBuyerOf,
	type EDocParty,
	type EDocProblem,
	EDocRefusedError,
	type EDocumentOutcome,
	eInvoiceProblems,
	type EInvoicePort,
	type EInvoiceResult,
	type EWayBillPort,
	istDay,
	saleFromTaxInvoice,
	type ShippingRuleRepository,
	type TaxInvoiceRepository,
	toGovDate,
} from '@saha-textile/core-domain';

import { DocumentFormatsService } from '../documents/document-formats.service';
import { ChangeSignals, type SignalledCache, SignalledValue } from '../infra/cluster/change-signals';
import { errorText } from '../infra/cluster/cluster-config';
import { StartupTasks } from '../infra/cluster/startup-tasks';
import { SHIPPING_RULE_REPOSITORY, TAX_INVOICE_REPOSITORY } from '../infra/tokens';
import { accountsRefusal } from '../ledger/accounts-refusal';
import { shippingSettingsOf } from '../shipping/home-country';
import { EDocsService } from './edocs.service';

/** NIC's "duplicate IRN" answer: the invoice is already registered, so its IRN is fetched instead (AE7). */
const DUPLICATE_IRN = '2150';

/** The change record every copy follows for the order page's "Connected" labels (N-09). */
export const EDOCS_STATUS_TOPIC = 'edocs-status';
/** The longest a copy shows an old label, even if every change signal were lost. */
export const EDOCS_STATUS_MAX_AGE_MS = 60_000;

type EDocsStatus = { readonly eInvoice: boolean; readonly eWayBill: boolean };

/**
 * The order page's Generate e-invoice / Generate e-way bill through the chosen path (addendum 2, AE1, AE7): the
 * by-hand path, untested keys or a connection that doesn't answer all return "notConnected", so the same button
 * opens the by-hand popup; where there is a connection, the answer says why it wasn't used (AE7). An automatic e-invoice registers the order's tax invoice (D1), issued when a packed
 * order's Generate is pressed. An automatic e-way bill needs Part B from the courier booking, which isn't connected
 * yet, so it falls back to the by-hand popup and says why.
 *
 * The "Connected" labels with any number of API copies (N-09): a change in Settings › E-invoice raises the change
 * record `edocs-status`, and every copy loads its labels again at once; a copy that missed every signal loads them
 * again on the first read after `EDOCS_STATUS_MAX_AGE_MS`. The labels are read synchronously (the orders ports), so
 * each copy keeps the last loaded pair beside the signalled load.
 */
@Injectable()
export class EDocsOrderBridge implements OnModuleInit {
	private readonly logger = new Logger('EDocsOrderBridge');
	/** One load at a time, dropped by the change record, never older than its maximum age. */
	private readonly loads: SignalledCache<EDocsStatus>;
	/** The last pair loaded, for the synchronous read. */
	private status: EDocsStatus = { eInvoice: false, eWayBill: false };

	constructor(
		private readonly edocs: EDocsService,
		@Inject(TAX_INVOICE_REPOSITORY) private readonly invoices: Pick<TaxInvoiceRepository, 'listForOrder'>,
		@Inject(DocumentFormatsService) private readonly papers: Pick<DocumentFormatsService, 'detailsOf'>,
		@Optional() @Inject(StartupTasks) private readonly startup: StartupTasks | null = null,
		@Optional() @Inject(ChangeSignals) private readonly signals: ChangeSignals | null = null,
		/** Orders sent abroad: which address an invoice made before it kept its own was made out to. Not optional where wired. */
		@Inject(SHIPPING_RULE_REPOSITORY)
		private readonly shippingRules: Pick<ShippingRuleRepository, 'getSettings'> | null = null,
	) {
		const load = () => this.load();
		this.loads = signals
			? signals.cache(EDOCS_STATUS_TOPIC, load, { maxAgeMs: EDOCS_STATUS_MAX_AGE_MS })
			: new SignalledValue(load, EDOCS_STATUS_MAX_AGE_MS);
		// Another copy changed the settings: load the labels again now, not on the next read.
		signals?.onChange(EDOCS_STATUS_TOPIC, () => void this.remember());
	}

	/** The "Connected" labels are loaded into this copy's memory at start: a read, so every copy runs it. */
	onModuleInit(): void {
		this.startup?.register({
			name: 'edocs-status',
			safeTwice: 'read',
			run: async () => {
				await this.refresh();
				return `e-invoice ${this.status.eInvoice ? 'connected' : 'by hand'}, e-way bill ${this.status.eWayBill ? 'connected' : 'by hand'}`;
			},
		});
	}

	/** Whether each document has a working automatic path (the order page's "Connected" label), loaded now. */
	async refresh(): Promise<void> {
		this.loads.invalidate();
		this.status = await this.loads.get();
	}

	/** After Settings › E-invoice changed in this copy: load the labels again here and tell every other copy. */
	async changed(): Promise<void> {
		await this.refresh();
		await this.signals?.bump(EDOCS_STATUS_TOPIC);
	}

	/** The last loaded label; a label past its age (or dropped by a change) is loaded again behind this read. */
	connected(kind: 'eInvoice' | 'eWayBill'): boolean {
		void this.remember();
		return this.status[kind];
	}

	private async load(): Promise<EDocsStatus> {
		return {
			eInvoice: !!(await this.edocs.automatic('eInvoice')),
			eWayBill: !!(await this.edocs.automatic('eWayBill')),
		};
	}

	/** Takes the current labels (held while fresh, loaded otherwise); a failed load keeps the last ones. */
	private async remember(): Promise<void> {
		try {
			this.status = await this.loads.get();
		} catch (error) {
			this.logger.warn(`The e-document labels were not loaded again: ${errorText(error)}`);
		}
	}

	async raise<T>(order: Order, kind: 'eInvoice' | 'eWayBill'): Promise<EDocumentOutcome<T>> {
		const auto = await this.edocs.automatic(kind);
		await this.refresh();
		if (!auto) return { kind: 'notConnected' };
		const issued = (await this.invoices.listForOrder(order.id)).filter((i) => i.status === 'issued');
		// OS-11: an IRN goes to the order's first invoice that has none yet (an order from two places has two); an
		// e-way bill, as before, to the invoice waiting for its parcel, else the latest.
		const withoutIrn = kind === 'eInvoice' ? await this.edocs.invoicesWithoutIrn(issued) : [];
		const invoice = withoutIrn[0] ?? issued.find((i) => !i.shipmentId) ?? issued.at(-1) ?? null;
		const log = (ok: boolean, code: string | null, message: string | null, durationMs: number | null = null) =>
			this.edocs.log({
				gstin: auto.gstin,
				path: auto.path,
				action: 'generate',
				documentNumber: invoice?.number ?? order.orderNumber,
				ok,
				code,
				message,
				durationMs,
				by: 'system',
			});
		const byHand = async (why: EDocumentByHandReason, message: string, durationMs: number | null = null) => {
			await log(false, why, message, durationMs);
			return { kind: 'notConnected' as const, why };
		};
		if (!invoice)
			return byHand(
				'invoice_not_issued',
				'The tax invoice is issued when a packed order is generated; by hand until then',
			);
		if (kind === 'eWayBill' || auto.gateway.kind !== 'eInvoice')
			return byHand(
				'part_b_needed',
				'Part B comes from the courier booking, which is not connected yet; by hand',
			);
		const refused = async (problems: readonly [EDocProblem, ...EDocProblem[]]) => {
			await log(false, problems[0], problems.join(', '));
			return { kind: 'refused' as const, message: problems.join(', ') };
		};
		const parties = await this.parties(invoice, order);
		if (!parties) return refused(['billed_address_unknown']);
		const settings = await this.edocs.settingsFor(auto.gstin);
		const sale = saleFromTaxInvoice(invoice, parties);
		const duty = await this.edocs.eInvoiceDuty(invoice.date);
		const problems = eInvoiceProblems(sale, {
			lawApplies: duty.applies,
			turnoverConfirmed: duty.turnoverConfirmed,
			missingYears: duty.missingYears,
			enabledFrom: settings.eInvoiceEnabledFrom ?? null,
			reportWithinDays: duty.reportWithinDays,
			todayIst: istDay(new Date()),
		});
		const [problem, ...others] = problems;
		if (problem) return refused([problem, ...others]);
		const gateway = auto.gateway.gateway;
		const started = Date.now();
		let result: EInvoiceResult | null;
		try {
			result = await gateway.generate(auto.gstin, buildEInvoiceJson(sale));
		} catch (error) {
			if (error instanceof EDocRefusedError && error.code === DUPLICATE_IRN) {
				result = await gateway
					.byDocument(auto.gstin, 'INV', invoice.number, toGovDate(invoice.date))
					.catch(() => null);
			} else if (error instanceof EDocRefusedError) {
				await log(false, error.code, error.message, Date.now() - started);
				return { kind: 'refused', message: `${error.code}: ${error.message}` };
			} else {
				// A connection that doesn't answer: the by-hand popup, with the reason there and in the activity log (AE7).
				return byHand(
					'unreachable',
					error instanceof Error ? error.message : 'No answer',
					Date.now() - started,
				);
			}
		}
		if (!result)
			return byHand(
				'duplicate_not_found',
				'Registered before, but its IRN could not be fetched',
				Date.now() - started,
			);
		const record: Omit<EInvoiceRecord, 'by' | 'at'> = {
			irn: result.irn,
			ackNo: result.ackNo,
			ackDate: result.ackDate,
			signedQr: result.signedQr,
			source: 'api',
		};
		return { kind: 'raised', record: record as T, invoice };
	}

	/**
	 * Seller as the printed invoice names it: the details of the invoice's own day, never today's, so the portal and the
	 * paper say the same. The buyer at the address the invoice is made out to, and the parcel's own address as "Ship to"
	 * when it is another one in India (core `eDocBuyerOf`). Null when the buyer's address isn't known.
	 */
	private async parties(
		invoice: TaxInvoice,
		order: Order,
	): Promise<{ seller: EDocParty; buyer: EDocParty; shipTo: EDocParty | null } | null> {
		const named = eDocBuyerOf(invoice, order, await shippingSettingsOf(this.shippingRules));
		if (!named) return null;
		const { issuer, whole } = await this.papers.detailsOf({
			doc: 'taxInvoice',
			id: invoice.id,
			locationId: invoice.locationId,
			registrationId: invoice.gstRegistrationId,
			issuedAt: invoice.createdAt,
			day: invoice.date,
		});
		// What goes to the portal can't be amended there: with a record that could not be read, nothing is sent.
		if (!whole) throw new ServiceUnavailableException(accountsRefusal('documents_unavailable'));
		return {
			...named,
			seller: {
				gstin: invoice.gstin,
				legalName: issuer.legalName,
				tradeName: issuer.tradeName,
				line1: (issuer.addressLines.join(', ') || invoice.seller.address).slice(0, 100),
				city: issuer.city || 'NA',
				pin: issuer.pin,
				stateCode: invoice.seller.stateCode,
				phone: issuer.phone || null,
				email: issuer.email || null,
			},
		};
	}
}

/** The two ports the orders service already uses, both answered by the bridge. */
export const eInvoicePortFrom = (bridge: EDocsOrderBridge): EInvoicePort => ({
	get connected() {
		return bridge.connected('eInvoice');
	},
	raise: (order) => bridge.raise<Omit<EInvoiceRecord, 'by' | 'at'>>(order, 'eInvoice'),
});
export const eWayBillPortFrom = (bridge: EDocsOrderBridge): EWayBillPort => ({
	get connected() {
		return bridge.connected('eWayBill');
	},
	raise: (order) => bridge.raise<Omit<EWayBillRecord, 'by' | 'at'>>(order, 'eWayBill'),
});
