import { Inject, Injectable } from '@nestjs/common';
import type { CreditNote, EDocument, ORDER_PAPER_DATE_FIELDS, Order, TaxInvoice } from '@saha-textile/contracts';
import type {
	AdminOrderRepository,
	CreditNoteRepository,
	DateRecordFacts,
	EDocRepository,
	TaxInvoiceRepository,
} from '@saha-textile/core-domain';

import {
	ADMIN_ORDER_REPOSITORY,
	CREDIT_NOTE_REPOSITORY,
	EDOC_REPOSITORY,
	TAX_INVOICE_REPOSITORY,
} from '../infra/tokens';
import { currentInvoice } from '../invoicing/current-invoice';
import type { DateReader } from './date-records';

const MINUTE_MS = 60_000;

/** A government portal gives its number for a tax invoice, so not before the invoice's day; with none yet, the order's. */
export const portalPaperFacts = (
	order: Pick<Order, 'createdAt'>,
	invoice: Pick<TaxInvoice, 'date'> | null,
): DateRecordFacts => ({
	follows: [invoice ? { event: 'invoice', on: invoice.date } : { event: 'order', on: order.createdAt }],
});

/** A shipping bill is filed for an order's goods; its invoice may be made only as the parcel leaves, days later. */
export const shippingBillFacts = (order: Pick<Order, 'createdAt'>): DateRecordFacts => ({
	follows: [{ event: 'order', on: order.createdAt }],
});

/** The validity the portal shows after Update vehicle: an e-way bill can't have ended before it was made. */
export const partBValidityFacts = ({ generatedAt }: Pick<EDocument, 'generatedAt'>): DateRecordFacts => ({
	follows: [{ event: 'ewb_made', on: generatedAt }],
});

/** An extension ends later than the validity it extends, whose last minute counts in full: from the minute after it. */
export const extendedValidityFacts = ({ validUntil }: Pick<EDocument, 'validUntil'>): DateRecordFacts => ({
	first: validUntil
		? [
				{
					on: new Date((Math.floor(Date.parse(validUntil) / MINUTE_MS) + 1) * MINUTE_MS).toISOString(),
					why: 'before_event',
					event: 'ewb_over',
				},
			]
		: [],
});

/** Money a buyer sent back came after it was paid out. */
export const cameBackFacts = (note: Pick<CreditNote, 'refund' | 'issuedAt' | 'createdAt'>): DateRecordFacts => ({
	follows: [{ event: 'refund', on: note.refund?.paidAt ?? note.issuedAt ?? note.createdAt }],
});

/** Papers from the government's portals or for them, a refund that came back, and the counter's day. */
@Injectable()
export class OrderPaperDateRecords {
	readonly readers: Readonly<Record<(typeof ORDER_PAPER_DATE_FIELDS)[number], DateReader>>;

	constructor(
		@Inject(ADMIN_ORDER_REPOSITORY) orders: Pick<AdminOrderRepository, 'findById'>,
		@Inject(TAX_INVOICE_REPOSITORY) invoices: Pick<TaxInvoiceRepository, 'listForOrder'>,
		@Inject(EDOC_REPOSITORY) edocs: Pick<EDocRepository, 'findActive' | 'findById'>,
		@Inject(CREDIT_NOTE_REPOSITORY) notes: Pick<CreditNoteRepository, 'get'>,
	) {
		const order = async (id: string | undefined) => (id ? orders.findById(id) : null);
		/** OS-11: the invoice the next IRN is for: the first with none yet, else the one an e-way bill would cite. */
		const awaitingIrn = async (issued: readonly TaxInvoice[]) => {
			for (const invoice of issued) if (!(await edocs.findActive('eInvoice', invoice.id))) return invoice;
			return currentInvoice(issued);
		};
		const portal = { ask: ['edocs.generate'], enter: 'edocs.generate', place: 'order' } as const;
		const eWayBill: DateReader = {
			...portal,
			read: async ({ record }) => {
				const saved = await order(record);
				return saved && portalPaperFacts(saved, currentInvoice(await invoices.listForOrder(saved.id)));
			},
		};
		/** A change to an e-way bill already made, judged by the bill itself. */
		const ofBill = (facts: (bill: EDocument) => DateRecordFacts): DateReader => ({
			...portal,
			place: 'eDocument',
			read: async ({ record }) => {
				const bill = record ? await edocs.findById(record) : null;
				return bill && facts(bill);
			},
		});
		this.readers = {
			// One day for the shop's GSTIN, on a page of the whole company's.
			'edocs.eInvoiceEnabledFrom': {
				ask: ['setting.index', 'edocs.settings'],
				enter: 'edocs.settings',
				place: null,
				read: async () => ({}),
			},
			'eInvoice.ackDate': {
				...portal,
				read: async ({ record }) => {
					const saved = await order(record);
					if (!saved) return null;
					const issued = (await invoices.listForOrder(saved.id)).filter(({ status }) => status === 'issued');
					return portalPaperFacts(saved, await awaitingIrn(issued));
				},
			},
			'eWayBill.generatedOn': eWayBill,
			'eWayBill.validUntil': eWayBill,
			'eWayBill.partBValidUntil': ofBill(partBValidityFacts),
			'eWayBill.extendedUntil': ofBill(extendedValidityFacts),
			// The carrier's own paper (a rail, air or sea receipt), which may be older than the e-way bill that names it.
			'eWayBill.transportDocDate': ofBill(() => ({})),
			'shippingBill.date': {
				ask: ['order.update', 'order.ship'],
				enter: 'order.ship',
				place: 'order',
				read: async ({ record }) => {
					const saved = await order(record);
					return saved && shippingBillFacts(saved);
				},
			},
			'refundUndo.cameBackOn': {
				ask: ['refund.action'],
				enter: 'refund.action',
				place: 'creditNote',
				read: async ({ record }) => {
					const note = record ? await notes.get(record) : null;
					return note && cameBackFacts(note);
				},
			},
			'counterSummary.date': {
				ask: ['cash.count'],
				enter: 'cash.count',
				place: null,
				read: async () => ({}),
			},
			// It follows nothing: the paper was written before anything here knew of the sale.
			'paperLeaf.day': {
				ask: ['cash.count'],
				enter: 'cash.count',
				place: null,
				read: async () => ({}),
			},
		};
	}
}
