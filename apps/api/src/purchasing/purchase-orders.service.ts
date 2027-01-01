import { randomUUID } from 'node:crypto';

import { Inject, Injectable, Optional } from '@nestjs/common';
import type {
	PurchaseOrder,
	PurchaseOrderListQuery,
	PurchaseOrderListResponse,
	PurchaseOrderSend,
	PurchaseOrderWrite,
	PurchaseReceiveDraft,
	Supplier,
} from '@saha-textile/contracts';
import { BOOKS_INR_MAX, BOOKS_PAISE_MAX, shopOnDocument } from '@saha-textile/contracts';
import {
	placeAddress,
	istDay,
	billedUnits,
	describeUnits,
	formatRupees,
	fromPaise,
	hsnRateOn,
	purchaseOrderLate,
	purchaseOrderStatusOf,
	roundPaise,
	supplierOnPaper,
	toPaise,
	addDays,
	daysBetween,
	type DocumentRendererPort,
	type MailedOrder,
	type OutboxItem,
	type PurchaseEntryRepository,
	type PurchaseOrderRepository,
	type StockReadRepository,
	type SupplierItemCodeRepository,
	type SupplierRepository,
	type TransactionContext,
} from '@saha-textile/core-domain';

import {
	DOCUMENT_RENDERER,
	PURCHASE_ENTRY_REPOSITORY,
	PURCHASE_ORDER_REPOSITORY,
	STOCK_READ_REPOSITORY,
	SUPPLIER_ITEM_CODE_REPOSITORY,
	SUPPLIER_REPOSITORY,
} from '../infra/tokens';
import { AccountsTemplatesService } from '../accounts-templates/accounts-templates.service';
import type { AuthenticatedPrincipal } from '../auth/session.guard';
import { forgetOnce } from '../common/once/adding-once';
import { checkDay, type DayChecks } from '../date-rules/check-day';
import { DateRulesService } from '../date-rules/date-rules.service';
import { DocumentFormatsService } from '../documents/document-formats.service';
import { purchaseOrderData } from '../documents/purchase-order';
import { hsnRates } from '../gst/gst-law-entries';
import { InboxService } from '../mailboxes/inbox.service';
import { DocumentNumbersService } from '../orders-setup/document-numbers.service';
import { blockedReason } from './purchase-items.service';
import { PurchaseLocations } from './purchase-locations';
import { PurchaseOrderDocument } from './purchase-order-document';
import { PurchasingSupport, missing, refuse } from './purchasing-support';

/**
 * Purchase orders (po01–po05, po04b). An order moves no stock and owes no money: the purchase
 * entry made from it does. Its status is worked out from the entries linked to it; it closes by
 * itself when everything has arrived.
 */
@Injectable()
export class PurchaseOrdersService {
	constructor(
		@Inject(PURCHASE_ORDER_REPOSITORY) private readonly orders: PurchaseOrderRepository,
		@Inject(PURCHASE_ENTRY_REPOSITORY) private readonly entries: PurchaseEntryRepository,
		@Inject(SUPPLIER_REPOSITORY) private readonly suppliers: SupplierRepository,
		@Inject(SUPPLIER_ITEM_CODE_REPOSITORY) private readonly itemCodes: SupplierItemCodeRepository,
		@Inject(STOCK_READ_REPOSITORY) private readonly stock: StockReadRepository,
		@Inject(DocumentNumbersService) private readonly numbers: Pick<DocumentNumbersService, 'issue'>,
		private readonly document: PurchaseOrderDocument,
		private readonly support: PurchasingSupport,
		/** §1 (2026-12-07): Deliver to is one of the business's locations. */
		@Inject(PurchaseLocations) private readonly places: PurchaseLocations,
		// Named token: `InboxService | null` compiles to `Object`, which Nest can't resolve (found 22 Nov 2026).
		@Optional() @Inject(InboxService) private readonly inbox: InboxService | null = null,
		@Optional() @Inject(DOCUMENT_RENDERER) private readonly renderer: DocumentRendererPort | null = null,
		@Optional() @Inject(DocumentFormatsService) private readonly formats: DocumentFormatsService | null = null,
		/** The GST rates of HSN codes, for the estimate. A service built by hand estimates without them. */
		@Inject(AccountsTemplatesService)
		private readonly templates: Pick<AccountsTemplatesService, 'ruleSetEntries'> | null = null,
		/** The date rules: the day the goods are wanted by. */
		@Inject(DateRulesService) private readonly dates: DayChecks | null = null,
	) {
		inbox?.onNotMailed((order, context) => this.notMailed(order, context));
	}

	private withLate(order: PurchaseOrder, today: string): PurchaseOrder {
		return { ...order, late: purchaseOrderLate({ status: order.status, expectedBy: order.expectedBy, today }) };
	}

	/**
	 * A-51: an order that a draft or checked entry still names is not cancelled or closed short: the goods on that
	 * entry would then be posted against an order that no longer waits for them. Refused in words, naming the bills.
	 */
	private async refuseWhileEntriesWait(order: PurchaseOrder, action: 'cancel' | 'close'): Promise<void> {
		const waiting = await this.entries.waitingOnOrder(order.id);
		if (!waiting.length) return;
		const bills = waiting.map((entry) => entry.billNumber).join(', ');
		throw refuse(
			'order_has_waiting_entries',
			`A purchase entry still waits on ${order.number} (bill ${bills}). Post it or delete it before you ${
				action === 'cancel' ? 'cancel' : 'close'
			} the order.`,
			null,
			// What the screen names it by; the filter keeps a value of at most 120 characters.
			{ number: order.number, bills: bills.length > 120 ? `${bills.slice(0, 119)}…` : bills },
		);
	}

	private async load(id: string): Promise<PurchaseOrder> {
		const order = await this.orders.findById(id);
		if (!order) throw missing('Purchase order');
		return order;
	}

	/** `reach`: the locations the reader works for, null for every location (V-19). */
	async list(
		query: PurchaseOrderListQuery,
		reach: readonly string[] | null = null,
	): Promise<PurchaseOrderListResponse> {
		const today = this.support.today();
		const page = await this.orders.list({ ...query, today, reach });
		return { ...page, items: page.items.map((order) => this.withLate(order, today)) };
	}

	async get(id: string): Promise<PurchaseOrder> {
		return this.withLate(await this.load(id), this.support.today());
	}

	/**
	 * §1 Deliver to: the location (active, holding stock, in the person's reach) and the address printed for it, its
	 * name over its address.
	 */
	private async deliverTo(
		id: string,
		principal: AuthenticatedPrincipal | null,
	): Promise<Pick<PurchaseOrder, 'deliverTo' | 'deliverToLocationId'>> {
		const location = await this.places.place(id, principal, 'deliverToLocationId');
		return {
			deliverToLocationId: location.id,
			deliverTo: [location.name, placeAddress(location)].filter(Boolean).join('\n'),
		};
	}

	/** Lines from what the form sends: item facts, the last price paid, the supplier's own code. */
	private async lines(supplierId: string, write: PurchaseOrderWrite, existing: PurchaseOrder | null) {
		const ids = [...new Set(write.lines.map((line) => line.variantId))];
		const [facts, last, codes, rates] = await Promise.all([
			this.stock.items(ids),
			this.entries.lastPurchases(ids, null),
			this.itemCodes.codesFor(supplierId, ids),
			this.templates ? hsnRates(this.templates) : [],
		]);
		const today = this.support.today();
		return write.lines.map((line, index) => {
			const fact = facts.get(line.variantId);
			if (!fact)
				throw refuse('line_item_gone', `Line ${index + 1}: this item no longer exists.`, String(index), {
					line: index + 1,
				});
			const blocked = blockedReason(fact);
			if (blocked) {
				throw refuse(
					blocked === 'bundle' ? 'item_is_bundle' : 'item_discontinued',
					`${fact.sku} ${blocked === 'bundle' ? 'is a bundle and has no stock of its own' : 'is discontinued'}.`,
					String(index),
					{ sku: fact.sku },
				);
			}
			const before = existing?.lines.find((old) => old.lineId === line.lineId);
			return {
				lineId: before?.lineId ?? `pol_${randomUUID()}`,
				productId: fact.productId,
				variantId: fact.variantId,
				sku: fact.sku,
				title: fact.title['en'] ?? fact.sku,
				optionsLabel: fact.optionsLabel,
				soldBy: fact.soldBy,
				supplierItemCode: line.supplierItemCode ?? codes.get(fact.variantId) ?? null,
				quantity: line.quantity,
				agreedPriceINR: line.agreedPriceINR,
				// The rate the item's own HSN has today at the price agreed; none while either is missing.
				gstRatePct:
					line.gstRatePct ??
					(line.agreedPriceINR === null ? null : hsnRateOn(rates, fact.hsnCode, line.agreedPriceINR, today)),
				productHsn: fact.hsnCode,
				lastCostINR: last.get(fact.variantId)?.unitPriceExGstINR ?? null,
				receivedQuantity: before?.receivedQuantity ?? 0,
				receivedOn: before?.receivedOn ?? [],
				backorderLineIds: line.backorderLineIds ?? before?.backorderLineIds ?? [],
			};
		});
	}

	/**
	 * The estimate: lines before GST, and GST at each line's rate (none for composition). A line with no price agreed
	 * yet, or no rate known, adds nothing.
	 */
	private estimate(lines: PurchaseOrder['lines'], taxed: boolean) {
		const values = lines.map((line) => ({
			paise: roundPaise(billedUnits(line.quantity, line.soldBy) * toPaise(line.agreedPriceINR ?? 0)),
			gstRatePct: line.gstRatePct ?? 0,
		}));
		const gst = taxed
			? values.reduce((sum, value) => sum + roundPaise((value.paise * value.gstRatePct) / 100), 0)
			: 0;
		const ordered = values.reduce((sum, value) => sum + value.paise, 0);
		// B-06: an order whose value the books could not hold on the entry made from it is refused at Save. Each line's
		// quantity and price are bounded by the write's own contract, so the sum is exact when it is read.
		if (ordered + gst > BOOKS_PAISE_MAX)
			throw refuse(
				'order_too_large',
				`This order comes to more than the books hold on one entry (${formatRupees(BOOKS_INR_MAX)}). Check its quantities and prices.`,
				'lines',
				{ limitINR: BOOKS_INR_MAX },
			);
		return {
			orderedValueINR: fromPaise(ordered),
			estimatedGstINR: fromPaise(gst),
		};
	}

	/** `principal`: the person who chose the Deliver to, checked against their reach; none for a step the system takes. */
	async create(
		write: PurchaseOrderWrite,
		actor: string | null,
		principal: AuthenticatedPrincipal | null = null,
	): Promise<PurchaseOrder> {
		return this.support.adding('purchaseOrder', await this.checked(write, actor, principal), (order) => order);
	}

	/** A new draft order, checked and worked out: what its step saves. */
	private async checked(
		write: PurchaseOrderWrite,
		actor: string | null,
		principal: AuthenticatedPrincipal | null,
	): Promise<(context: TransactionContext) => Promise<PurchaseOrder>> {
		const supplier = await this.suppliers.findById(write.supplierId);
		if (!supplier) throw missing('Supplier');
		if (!supplier.active)
			throw refuse('supplier_inactive', `${supplier.legalName} is inactive.`, 'supplierId', {
				supplier: supplier.legalName,
			});
		const today = this.support.today();
		await checkDay(this.dates, 'purchaseOrder.expectedBy', write.expectedBy, principal ?? undefined, {
			path: 'expectedBy',
		});
		const place = await this.deliverTo(write.deliverToLocationId, principal);
		const lines = await this.lines(supplier.id, write, null);
		const now = new Date().toISOString();
		const id = `po_${randomUUID()}`;
		const by = await this.support.nameOf(actor);
		// P7: an order gets its number when it is made, so it can be quoted from the first call. The number is taken in
		// the same transaction as the order's save (numbering review, 23 Dec 2026): an order that fails to save uses none.
		return async (context) => {
			const number = await this.numbers.issue(
				'purchaseOrder',
				{ date: today, holder: { kind: 'purchaseOrder', id }, by: actor },
				context,
			);
			const made = this.newOrder(id, number, write, supplier, place, lines, actor, now);
			await this.orders.save(made, null, context);
			await this.support.record(
				{
					actor,
					action: 'purchase.order.create',
					entityType: 'purchase_order',
					entityId: id,
					text: `${by} made purchase order ${number} for ${supplier.legalName}: ${describeUnits(lines.map((line) => ({ units: line.quantity, soldBy: line.soldBy })))}, ${formatRupees(made.orderedValueINR)} before GST, needed by ${write.expectedBy}.`,
				},
				context,
			);
			return made;
		};
	}

	/** A new draft order as it is first saved. */
	private newOrder(
		id: string,
		number: string,
		write: PurchaseOrderWrite,
		supplier: Supplier,
		place: Pick<PurchaseOrder, 'deliverTo' | 'deliverToLocationId'>,
		lines: PurchaseOrder['lines'],
		actor: string | null,
		now: string,
	): PurchaseOrder {
		return {
			id,
			number,
			status: 'draft',
			supplierId: supplier.id,
			supplierName: supplier.legalName,
			expectedBy: write.expectedBy,
			...place,
			noteToSupplier: write.noteToSupplier,
			internalNote: write.internalNote,
			lines,
			...this.estimate(lines, supplier.taxType !== 'none'),
			sentAt: null,
			sentVia: null,
			sentBy: null,
			shopSnapshot: null,
			closedAt: null,
			closedReason: null,
			linkedEntryIds: [],
			late: false,
			createdBy: actor,
			createdAt: now,
			updatedAt: now,
			updatedBy: actor,
			version: 1,
		};
	}

	async update(
		id: string,
		write: PurchaseOrderWrite,
		actor: string | null,
		principal: AuthenticatedPrincipal | null = null,
	): Promise<PurchaseOrder> {
		const order = await this.load(id);
		if (order.status !== 'draft')
			throw refuse(
				'order_change_draft_only',
				'Only a draft order can change. A sent order is closed short or cancelled instead.',
			);
		if (write.supplierId !== order.supplierId)
			throw refuse(
				'supplier_fixed',
				'An order keeps its supplier: copy it as a new draft instead.',
				'supplierId',
			);
		await checkDay(this.dates, 'purchaseOrder.expectedBy', write.expectedBy, principal ?? undefined, {
			saved: order.expectedBy,
			path: 'expectedBy',
		});
		const supplier = await this.suppliers.findById(order.supplierId);
		const place = await this.deliverTo(write.deliverToLocationId, principal);
		const lines = await this.lines(order.supplierId, write, order);
		const next: PurchaseOrder = {
			...order,
			expectedBy: write.expectedBy,
			...place,
			noteToSupplier: write.noteToSupplier,
			internalNote: write.internalNote,
			lines,
			...this.estimate(lines, supplier?.taxType !== 'none'),
			updatedAt: new Date().toISOString(),
			updatedBy: actor,
		};
		const version = await this.support.guardStale(() => this.orders.save(next, write.version ?? order.version));
		return { ...next, version };
	}

	async remove(id: string, actor: string | null): Promise<void> {
		const order = await this.load(id);
		if (order.status !== 'draft') throw refuse('order_delete_draft_only', 'Only a draft order can be deleted.');
		const text = `${await this.support.nameOf(actor)} deleted draft order ${order.number} for ${order.supplierName}.`;
		await this.support.inTransaction(async (context) => {
			await this.orders.remove(id, context);
			await this.support.record(
				{ actor, action: 'purchase.order.delete', entityType: 'purchase_order', entityId: id, text },
				context,
			);
		});
	}

	/** po01 "Copy as new draft": the same supplier and lines, a new number and date. */
	async copy(id: string, actor: string | null): Promise<PurchaseOrder> {
		const order = await this.load(id);
		const today = this.support.today();
		const expected = addDays(today, Math.max(1, daysBetween(istDay(order.createdAt), order.expectedBy)));
		return this.create(
			{
				supplierId: order.supplierId,
				expectedBy: expected,
				// An order made before §1 goes where its stock is counted: the default stock location.
				deliverToLocationId: order.deliverToLocationId ?? (await this.defaultPlace()),
				noteToSupplier: order.noteToSupplier,
				internalNote: order.internalNote,
				lines: order.lines.map((line) => ({
					variantId: line.variantId,
					quantity: line.quantity,
					agreedPriceINR: line.agreedPriceINR,
					// The copy is a new order: its estimate reads the rates of the day it is made.
					gstRatePct: null,
					supplierItemCode: line.supplierItemCode,
					// A copy is a new order: backorders stay with the order that covers them.
					backorderLineIds: [],
				})),
			},
			actor,
		);
	}

	/** po04 "Receive goods": a purchase entry filled with what is still to come (po04b). */
	async receiveDraft(id: string): Promise<PurchaseReceiveDraft> {
		const order = await this.load(id);
		if (order.status !== 'sent' && order.status !== 'part_received') {
			throw refuse('order_not_open', `${order.number} is not waiting for goods.`, null, {
				number: order.number,
			});
		}
		const today = this.support.today();
		return {
			supplierId: order.supplierId,
			purchaseOrderId: order.id,
			billNumber: '',
			billDate: today,
			goodsReceivedOn: today,
			// §1: Received at starts from the order's Deliver to.
			locationId: order.deliverToLocationId ?? null,
			pricesIncludeGst: false,
			freightINR: 0,
			freightGstRatePct: 0,
			roundOffINR: 0,
			printedTotalINR: null,
			billAttachmentAssetId: null,
			lines: order.lines
				.filter((line) => line.quantity > line.receivedQuantity)
				.map((line) => ({
					variantId: line.variantId,
					quantity: line.quantity - line.receivedQuantity,
					unitPriceINR: line.agreedPriceINR,
					freeOnBill: false,
					hsnOnBill: null,
					gstRatePct: line.gstRatePct,
					supplierItemCode: line.supplierItemCode,
					purchaseOrderLineId: line.lineId,
					// Brief 26 B12: the bill's own wording and any reason are typed on the entry.
					descriptionOnBill: null,
					differReason: null,
				})),
		};
	}

	/** po04: the supplier cannot send the rest; the order ends with what arrived. */
	async closeShort(id: string, reason: string, actor: string | null): Promise<PurchaseOrder> {
		const order = await this.load(id);
		if (order.status !== 'sent' && order.status !== 'part_received') {
			throw refuse('order_short_open_only', 'Only an order waiting for goods can be closed short.');
		}
		await this.refuseWhileEntriesWait(order, 'close');
		const short = order.lines.reduce((sum, line) => sum + Math.max(0, line.quantity - line.receivedQuantity), 0);
		const now = new Date().toISOString();
		const next: PurchaseOrder = {
			...order,
			status: 'closed_short',
			closedAt: now,
			closedReason: reason,
			updatedAt: now,
			updatedBy: actor,
		};
		const version = await this.support.guardStale(() => this.orders.save(next, order.version));
		await this.support.record({
			actor,
			action: 'purchase.order.close_short',
			entityType: 'purchase_order',
			entityId: id,
			text: `${await this.support.nameOf(actor)} closed ${order.number} with ${short} short: "${reason}"`,
		});
		return { ...next, version };
	}

	/** Cancel works only before anything is received; after that, close short (edge cases list). */
	async cancel(id: string, reason: string, actor: string | null): Promise<PurchaseOrder> {
		const order = await this.load(id);
		if (order.lines.some((line) => line.receivedQuantity > 0) || order.linkedEntryIds.length) {
			throw refuse(
				'order_part_received',
				'Goods have arrived against this order: close it with what is short instead.',
			);
		}
		if (order.status === 'cancelled' || order.status === 'closed_short' || order.status === 'received') {
			throw refuse('order_already_closed', 'This order is already closed.');
		}
		await this.refuseWhileEntriesWait(order, 'cancel');
		const now = new Date().toISOString();
		const next: PurchaseOrder = {
			...order,
			status: 'cancelled',
			closedAt: now,
			closedReason: reason,
			updatedAt: now,
			updatedBy: actor,
		};
		const version = await this.support.guardStale(() => this.orders.save(next, order.version));
		await this.support.record({
			actor,
			action: 'purchase.order.cancel',
			entityType: 'purchase_order',
			entityId: id,
			text: `${await this.support.nameOf(actor)} cancelled ${order.number}: "${reason}"`,
		});
		return { ...next, version };
	}

	/**
	 * po05: the order as a PDF, on the purchase order's active document format (bundle builder brief F-BUY); the
	 * vendor invoice template stays only for a server without document formats.
	 */
	async pdf(id: string): Promise<{ fileName: string; data: Uint8Array }> {
		if (!this.renderer) throw refuse('pdf_unavailable', 'PDFs cannot be made on this server yet.');
		const order = await this.load(id);
		const supplier = await this.suppliers.findById(order.supplierId);
		const fileName = `${order.number.replace(/\//g, '-')}.pdf`;
		if (this.formats) {
			// Locations brief §9b: our side is the Deliver-to location; a sent order keeps the details it was first printed
			// with, a draft prints today's. A sent order from before §9b without a location keeps its shop details (R3-1).
			const shop = order.deliverToLocationId ? null : order.shopSnapshot;
			const seller = order.deliverToLocationId
				? await this.formats.sellerOf({
						doc: 'purchaseOrder',
						id: order.sentAt ? order.id : null,
						locationId: order.deliverToLocationId,
						issuedAt: order.sentAt,
					})
				: shop
					? {
							name: shop.legalName,
							lines: [
								...(shop.tradeName ? [shop.tradeName] : []),
								...shop.addressLines,
								...(shop.gstin ? [`GSTIN ${shop.gstin}`] : []),
								[shop.phone, shop.email].filter(Boolean).join(' · '),
							].filter(Boolean),
						}
					: await this.formats.seller({ name: (await this.document.brandFacts()).shopName, lines: [] });
			const data = await this.formats.renderActive('purchaseOrder', purchaseOrderData(order, supplier, seller));
			return { fileName, data };
		}
		const request = await this.document.render(order, supplier, await this.support.shopDetails());
		return { fileName, data: await this.renderer.renderPdf(request) };
	}

	/**
	 * po03: email with the PDF through a connected mailbox (replies land in Inbox), or only mark
	 * it sent when staff download the PDF and send it another way. Either way it is Sent. The mail is made ready first,
	 * kept in the step that saves the order, and goes only after it: once for one press.
	 */
	async send(id: string, body: PurchaseOrderSend, actor: string | null): Promise<PurchaseOrder> {
		const order = await this.load(id);
		if (order.status !== 'draft' && order.status !== 'sent') {
			throw refuse('order_resend_closed', 'Goods have arrived or the order is closed: it cannot be sent again.');
		}
		if (order.lines.length === 0) throw refuse('order_no_lines', 'Add at least one line before sending.');
		// An order goes out with every price agreed; one made from the re-order list may still wait for some.
		const unpriced = order.lines.find((line) => line.agreedPriceINR === null);
		if (unpriced)
			throw refuse(
				'agreed_price_missing',
				`${unpriced.sku} has no agreed price yet. Type it, then send.`,
				'lines',
				{ sku: unpriced.sku },
			);
		// The shop details this order goes out with: its PDF prints them from now on (R3-1).
		// A re-send keeps the first copy, so the supplier never gets two different letterheads.
		if (!order.shopSnapshot) {
			const brand = await this.document.brandFacts();
			order.shopSnapshot = shopOnDocument(await this.support.shopDetails(), brand.shopName);
		}
		// C-04: the supplier as the order goes to them, kept the same way: a re-send and every later print show it.
		// Copied value: kept as issued on purpose (never refreshed from the supplier record).
		if (!order.supplierOnPaper) {
			const supplier = await this.suppliers.findById(order.supplierId);
			if (supplier) order.supplierOnPaper = supplierOnPaper(supplier, 'atIssue');
		}
		const mail = body.via === 'email' ? await this.readyMail(order, body, actor) : null;
		const now = new Date().toISOString();
		const next: PurchaseOrder = {
			...order,
			status: purchaseOrderStatusOf({
				current: order.status === 'draft' ? 'sent' : order.status,
				lines: order.lines,
			}),
			sentAt: now,
			sentVia: body.via,
			sentBy: actor,
			updatedAt: now,
			updatedBy: actor,
		};
		const text = mail
			? `${await this.support.nameOf(actor)} emailed ${order.number} to ${order.supplierName} (${body.to.join(', ')}) from ${body.from} with the PDF.`
			: `${await this.support.nameOf(actor)} marked ${order.number} sent to ${order.supplierName} (PDF downloaded to send another way).`;
		const { sentAt, sentVia, sentBy } = order;
		const before = order.status === 'draft' ? null : { sentAt, sentVia, sentBy };
		const saving = this.support.guardStale(() =>
			this.support.adding(
				'purchaseOrderMail',
				async (context) => {
					const version = await this.orders.save(next, order.version, context);
					await this.support.record(
						{ actor, action: 'purchase.order.send', entityType: 'purchase_order', entityId: id, text },
						context,
					);
					return { version, kept: mail && (await mail.keep({ id, version, before }, context)) };
				},
				({ kept }) => ({ id: kept?.id ?? id }),
			),
		);
		const { version, kept } = await saving.catch(async (error: unknown) => {
			await mail?.drop();
			throw error;
		});
		if (kept) await mail?.send(kept);
		return { ...next, version };
	}

	/** The order's email, finished and waiting in the mailbox: what can be wrong with it is said before the order is saved. */
	private async readyMail(order: PurchaseOrder, body: PurchaseOrderSend, actor: string | null) {
		const { inbox } = this;
		if (!inbox) throw refuse('mailbox_unavailable', 'Mailboxes are not set up on this server.');
		if (!body.mailboxId || !body.from)
			throw refuse('mailbox_required', 'Pick the mailbox to send from.', 'mailboxId');
		if (body.to.length === 0) throw refuse('recipient_required', "Add the supplier's email address.", 'to');
		if (!actor) throw refuse('mail_needs_sign_in', 'Sign in again to send mail.');
		const file = await this.pdf(order.id);
		const { item, drop } = await inbox.readyMail(actor, body.mailboxId, {
			from: body.from,
			to: body.to,
			cc: [],
			bcc: [],
			sendAnyway: false,
			keepDraftAttachments: false,
			subject: body.subject || `Purchase order ${order.number}`,
			body: body.message,
			attachments: [
				{
					filename: file.fileName,
					mimeType: 'application/pdf',
					data: Buffer.from(file.data).toString('base64'),
				},
			],
		});
		return {
			drop,
			keep: (sent: MailedOrder, context: TransactionContext) => inbox.keepMail(item, sent, context),
			send: (kept: OutboxItem) => inbox.sendKept(kept, drop),
		};
	}

	/**
	 * The mail of an order that says it was sent can't go after all, now or when another copy tried it. The order says again
	 * what it said before: one sent for the first time is a draft. One changed meanwhile stays as it is. The history says it
	 * either way.
	 */
	private async notMailed({ id, version, before }: MailedOrder, context: TransactionContext): Promise<void> {
		await forgetOnce('purchaseOrderMail', context);
		const order = await this.orders.findById(id, context);
		if (!order) return;
		const updatedAt = new Date().toISOString();
		const unsent = {
			status: 'draft',
			sentAt: null,
			sentVia: null,
			sentBy: null,
			shopSnapshot: null,
			supplierOnPaper: null,
		} as const;
		const unchanged = order.version === version;
		if (unchanged) await this.orders.save({ ...order, ...(before ?? unsent), updatedAt }, version, context);
		const again = unchanged && !before ? ' The order is a draft again.' : '';
		const text = `The email with ${order.number} for ${order.supplierName} could not be sent.${again}`;
		await this.support.record(
			{
				actor: order.sentBy,
				action: 'purchase.order.send_refused',
				entityType: 'purchase_order',
				entityId: id,
				text,
			},
			context,
		);
	}

	async activity(id: string) {
		await this.load(id);
		return this.support.activity('purchase_order', [id]);
	}

	/** Where goods go when nothing else is set: the default stock location (§1, as orders' text said before). */
	private async defaultPlace(): Promise<string> {
		const id = await this.places.defaultId();
		if (!id) throw refuse('deliver_to_required', 'Add a location that holds stock (Settings › Locations) first.');
		return id;
	}

	/** Draft orders from the reorder list, one per supplier (i07). */
	async draftsFromReorder(
		groups: ReadonlyArray<{ supplierId: string; lines: PurchaseOrderWrite['lines'] }>,
		actor: string | null,
	): Promise<PurchaseOrder[]> {
		const settings = await this.support.settings();
		const today = this.support.today();
		const expected = addDays(today, 14);
		const drafts: Array<(context: TransactionContext) => Promise<PurchaseOrder>> = [];
		for (const group of groups) {
			drafts.push(
				await this.checked(
					{
						supplierId: group.supplierId,
						expectedBy: expected,
						// §1: the default deliver-to location, else the default stock location.
						deliverToLocationId: settings.defaultDeliverToLocationId ?? (await this.defaultPlace()),
						noteToSupplier: null,
						internalNote: 'Made from the reorder list.',
						lines: group.lines,
					},
					actor,
					null,
				),
			);
		}
		// All of them or none: a list of which one order could not be made is sent again as it is.
		return this.support.adding(
			'purchaseOrder',
			async (context) => {
				const made: PurchaseOrder[] = [];
				for (const save of drafts) made.push(await save(context));
				return made;
			},
			(orders) => orders,
		);
	}
}
