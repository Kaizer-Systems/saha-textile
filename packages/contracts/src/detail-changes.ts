import { z } from 'zod';

import { Id, IsoDate, IsoDateTime } from './common';
import { DocumentKind } from './document-formats';
import { GstStateCode } from './gst';

/**
 * Changing a detail that papers carry ("When a detail changes", approved 31 Dec 2026): what the admin's window shows
 * before the save. Whose detail it is: the company's own, or those of somebody else the shop deals with.
 */
export const DetailSubjectKind = z.enum(['company', 'registration', 'location', 'business', 'supplier', 'employee']);
export type DetailSubjectKind = z.infer<typeof DetailSubjectKind>;
export const DetailSubject = z.object({ kind: DetailSubjectKind, id: Id });
export type DetailSubject = z.infer<typeof DetailSubject>;

/** `GET /admin/detail-changes/:kind/:id`. */
export const DetailChangeQuery = z.object({
	/** The day it changed on: asks how many papers dated from that day on carry the old detail. */
	on: IsoDate.optional(),
	/** A business's new State: which of its open orders would then be charged IGST. */
	stateCode: GstStateCode.optional(),
	/** Whether it then has a GSTIN: a buyer without one is charged by where the goods go. */
	registered: z.stringbool().optional(),
});
export type DetailChangeQuery = z.infer<typeof DetailChangeQuery>;

/** An order or a paper of ours that isn't issued yet, or an order already sent to a supplier. */
export const DetailOpenWork = z.object({
	id: Id,
	kind: z.enum(['order', 'purchaseOrder', 'purchaseReturn']),
	/** A draft has none. */
	number: z.string().nullable(),
	day: IsoDate,
	amountINR: z.number(),
	/** The order's tax becomes IGST with the new State. */
	igst: z.boolean().default(false),
});
export type DetailOpenWork = z.infer<typeof DetailOpenWork>;

export const DetailChangeView = z.object({
	/** The issued papers that carry the detail. */
	issued: z.number().int().nonnegative(),
	/** Of those, the ones dated from the day asked on; 0 where no day was asked. */
	since: z.number().int().nonnegative(),
	/** What isn't issued yet. */
	open: z.number().int().nonnegative(),
	/** The open work that takes the new detail only where it is ticked; empty where the paper's own day decides. */
	work: z.array(DetailOpenWork),
	/** Orders the supplier already has with the old detail. */
	sent: z.array(DetailOpenWork),
	/** The day the present detail holds from: a change can't lie before it. Null: since ever. */
	heldSince: IsoDate.nullable(),
	/** A location that is the principal place of business: the day is the one on its GST certificate. */
	principalPlace: z.boolean(),
	/** Whether the person asking is an Administrator: only one may touch what issued papers carry. */
	administrator: z.boolean(),
	today: IsoDate,
});
export type DetailChangeView = z.infer<typeof DetailChangeView>;

/** The page a paper's number opens: its own, or that of the order, business or month of pay it belongs to. */
export const DetailPaperPage = z.enum([
	'taxInvoice',
	'creditNote',
	'refundVoucher',
	'selfInvoice',
	'paymentVoucher',
	'purchaseReturn',
	'purchaseOrder',
	'stockTransfer',
	'fixedAsset',
	'order',
	'business',
	/** Its id is `<month>:<employee>`. */
	'payslip',
]);
export type DetailPaperPage = z.infer<typeof DetailPaperPage>;

/** An issued paper that carries the mistake, and what can still be done about it. */
export const DetailPaper = z.object({
	/** `<paper>:<record>`, as `DetailChange.putRight` names it; null for a number from before records were kept. */
	key: z.string().nullable(),
	paper: DocumentKind,
	number: z.string(),
	day: IsoDate,
	/** `cancel`: its e-invoice can be cancelled until `till`. `put_right`: nobody has it yet. `stays`: as issued. */
	can: z.enum(['cancel', 'put_right', 'stays']),
	till: IsoDateTime.nullable(),
	/** Null for a number from before records were kept: nothing says whose it is. */
	opens: z.object({ page: DetailPaperPage, id: z.string().min(1) }).nullable(),
});
export type DetailPaper = z.infer<typeof DetailPaper>;

/** `GET /admin/detail-changes/:kind/:id/papers`: those that can still be put right first, then the others by day. */
export const DetailPapersQuery = z.object({ page: z.coerce.number().int().positive().default(1) });
export type DetailPapersQuery = z.infer<typeof DetailPapersQuery>;
export const DetailPapersPage = z.object({ items: z.array(DetailPaper), more: z.boolean() });
export type DetailPapersPage = z.infer<typeof DetailPapersPage>;
