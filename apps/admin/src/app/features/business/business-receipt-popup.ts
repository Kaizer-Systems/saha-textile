import { Component, computed, inject, signal, viewChild } from '@angular/core';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbActiveModal, NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { Select2, Select2OptionDirective } from 'ng-select2-component';
import { firstValueFrom } from 'rxjs';

import { BusinessesGateway } from '@core/business/businesses.gateway';
import { orderProblem } from '@core/orders/order-refusal';
import { RupeesPipe, rupees, shortDate } from '@core/purchasing/purchasing-format';
import { BookOnDeclined, sendOrBookOn } from '@features/accounts/book-on';
import { parseRupees } from '@features/purchasing/shared/payment-popup';
import { NumberDirective } from '@shared/directives/numbers-only.directive';
import { DateBox } from '@shared/ui/date-box/date-box';
import { PaymentMethodPickerComponent, type PaymentPick } from '@shared/ui/payment-method-picker/payment-method-picker';
import { PaymentPlaceComponent } from '@shared/ui/payment-method-picker/payment-place';

import type { Business, BusinessOpenOrder, BusinessReceiptWrite, PaymentMethodChoice } from '@saha-textile/contracts';

/** Revision 10, H7: the sections customers deduct TDS from us under, most common first (the 2025 Act's 393 table). */
export const CUSTOMER_TDS_SECTIONS = ['194Q', '194C', '194J', '194H', '194-O'] as const;

/** The kinds a receipt on account takes (no courier cash on delivery). */
const RECEIPT_KINDS: readonly string[] = ['bankTransfer', 'upi', 'card', 'cash'];

/** A receipt's method value for a Payment methods row: the Cheque row is a cheque, any other transfer a transfer. */
export function receiptMethodOf(
	method: Pick<PaymentMethodChoice, 'kind' | 'systemKey'>,
): BusinessReceiptWrite['method'] {
	if (method.kind === 'bankTransfer') return method.systemKey === 'cheque' ? 'cheque' : 'bankTransfer';
	return method.kind as BusinessReceiptWrite['method'];
}

/** One row of the Settles table: an open order and this receipt's share of it, as typed. */
export interface ReceiptShare {
	order: BusinessOpenOrder;
	amount: string;
}

/** The oldest open orders first, each up to what it owes, until the receipt runs out (bz06). */
export function oldestFirst(orders: readonly BusinessOpenOrder[], amountINR: number): ReceiptShare[] {
	let left = Math.max(0, amountINR);
	return [...orders]
		.sort((a, b) => a.placedAt.localeCompare(b.placedAt))
		.map((order) => {
			const share = Math.round(Math.min(left, order.dueINR) * 100) / 100;
			left = Math.round((left - share) * 100) / 100;
			return { order, amount: share > 0 ? String(share) : '' };
		});
}

/**
 * Record a receipt on account (brief bz06): method, amount, reference and date, then the orders it
 * settles: filled oldest first, and the split can be changed when they paid a specific order. The
 * server checks the split again and gives the receipt its number.
 */
@Component({
	selector: 'app-business-receipt-popup',
	template: `
		<div class="modal-header">
			<h2 id="business_receipt_popup_title">
				{{ 'biz_record_receipt' | transloco }}
				@if (business(); as b) {
					· {{ b.tradeName || b.legalName }}
				}
			</h2>
			<button
				type="button"
				class="btn btn-close"
				[title]="'close' | transloco"
				(click)="modal.dismiss()"
			>
				<i class="ri-close-line"></i>
			</button>
		</div>
		<div class="modal-body theme-form theme-form-2">
			<div class="row g-3">
				<!-- Revision 11 (K3): where it was taken, then the shared method cards and instrument list for that place. -->
				<app-payment-place
					idPrefix="receipt"
					[(place)]="place"
				/>
				<app-payment-method-picker
					screen="businessReceipt"
					idPrefix="receipt"
					[kinds]="receiptKinds"
					[place]="place()"
					[(methodId)]="methodId"
					[(instrumentId)]="instrumentId"
					(listed)="choices.set($event)"
					(pickChange)="onPick($event)"
				/>
				@if (fixedList()) {
					<div class="col-md-6">
						<label
							class="form-label"
							for="receipt_method"
							id="receipt_method_label"
						>
							{{ 'ord_col_method' | transloco }}
						</label>
						<select2
							class="custom-select keep-case"
							id="receipt_method"
							ariaLabelledby="receipt_method_label"
							[value]="method()"
							(update)="method.set($any($event.value))"
						>
							@for (item of methods; track item) {
								<ng-option
									[value]="item"
									[label]="'biz_receipt_' + item | transloco"
								/>
							}
						</select2>
					</div>
				}
				<div class="col-md-6">
					<label
						class="form-label"
						for="receipt_amount"
					>
						{{ 'ord_col_amount' | transloco }}
					</label>
					<div class="input-group">
						<span class="input-group-text">₹</span>
						<input
							numbersOnly="2"
							class="form-control"
							id="receipt_amount"
							inputmode="decimal"
							ngbAutofocus
							[value]="amount()"
							(input)="setAmount($any($event.target).value)"
						/>
					</div>
				</div>
				<!-- Revision 10, H7: TDS the customer deducted; the orders are settled by the amount and this. -->
				<div class="col-md-6">
					<label
						class="form-label"
						for="receipt_tds"
					>
						{{ 'biz_receipt_tds' | transloco }}
						<span class="text-muted">({{ 'optional' | transloco }})</span>
					</label>
					<div class="input-group">
						<span class="input-group-text">₹</span>
						<input
							numbersOnly="2"
							class="form-control"
							id="receipt_tds"
							inputmode="decimal"
							[value]="tdsAmount()"
							(input)="setTds($any($event.target).value)"
						/>
						<select2
							class="custom-select flex-fill keep-case"
							id="receipt_tds_section"
							[title]="'tds_section' | transloco"
							[value]="tdsSection()"
							(update)="tdsSection.set($any($event.value))"
						>
							@for (code of tdsSections; track code) {
								<ng-option
									[value]="code"
									[label]="code"
								/>
							}
						</select2>
					</div>
					@if (tdsValue() > 0) {
						<p class="help-text mb-0">
							{{ 'biz_receipt_tds_help' | transloco: { settles: rupeesOf(settlesValue()) } }}
						</p>
					}
				</div>
				<div class="col-md-6">
					<label
						class="form-label"
						for="receipt_reference"
					>
						{{ 'biz_receipt_reference_' + method() | transloco }}
					</label>
					<input
						class="form-control"
						id="receipt_reference"
						maxlength="80"
						[value]="reference()"
						(input)="reference.set($any($event.target).value)"
					/>
				</div>
				<div class="col-md-6">
					<label
						class="form-label"
						for="receipt_on"
					>
						{{ 'ord_received_on' | transloco }}
					</label>
					<app-date-box
						boxId="receipt_on"
						field="businessReceipt.receivedOn"
						[record]="business()?.id"
						[required]="true"
						[filled]="true"
						[(value)]="receivedOn"
					/>
				</div>
			</div>
			@if (shares().length) {
				<label class="form-label mt-3">{{ 'biz_settles' | transloco }}</label>
				<div class="table-responsive datatable-wrapper border-table">
					<table class="all-package theme-table no-footer table">
						<thead>
							<tr>
								<th class="holds-number">{{ 'ord_col_order' | transloco }}</th>
								<th class="holds-date">{{ 'biz_col_due' | transloco }}</th>
								<th class="holds-money text-end">{{ 'biz_col_open' | transloco }}</th>
								<th class="holds-entry text-end">{{ 'biz_col_this_receipt' | transloco }}</th>
							</tr>
						</thead>
						<tbody>
							@for (share of shares(); track share.order.orderId; let index = $index) {
								<tr>
									<td>{{ share.order.orderNumber }}</td>
									<td>{{ day(share.order.dueOn) }}</td>
									<td class="text-end text-nowrap">{{ share.order.dueINR | rupees }}</td>
									<td class="text-end">
										<input
											numbersOnly="2"
											class="form-control form-control-sm text-end"
											inputmode="decimal"
											[attr.aria-label]="'biz_col_this_receipt' | transloco"
											[value]="share.amount"
											(input)="setShare(index, $any($event.target).value)"
										/>
									</td>
								</tr>
							}
						</tbody>
					</table>
				</div>
				<p class="small text-muted mb-0">{{ 'biz_settles_help' | transloco }}</p>
			} @else if (loaded()) {
				<p class="small text-muted mt-3 mb-0">{{ 'biz_settles_none' | transloco }}</p>
			}
			@if (error(); as problem) {
				<div
					class="alert alert-warning d-flex align-items-start mt-3 mb-0 gap-2"
					role="alert"
				>
					<i class="ri-error-warning-line mt-1"></i>
					<div>{{ problem }}</div>
				</div>
			}
		</div>
		<div class="modal-footer">
			<div class="left-part"></div>
			<div class="right-part d-flex gap-2">
				<button
					type="button"
					class="btn btn-outline"
					(click)="modal.dismiss()"
				>
					{{ 'cancel' | transloco }}
				</button>
				<button
					type="button"
					class="btn btn-theme"
					[disabled]="!canSave()"
					(click)="save()"
				>
					{{ 'ord_record_amount' | transloco: { amount: amountWords() } }}
				</button>
			</div>
		</div>
	`,
	imports: [
		DateBox,
		NumberDirective,
		PaymentMethodPickerComponent,
		PaymentPlaceComponent,
		RupeesPipe,
		Select2,
		Select2OptionDirective,
		TranslocoModule,
	],
})
export class BusinessReceiptPopup {
	readonly modal = inject(NgbActiveModal);
	private readonly modals = inject(NgbModal);
	private readonly gateway = inject(BusinessesGateway);
	private readonly transloco = inject(TranslocoService);

	readonly methods: ReadonlyArray<BusinessReceiptWrite['method']> = ['bankTransfer', 'upi', 'cheque', 'cash'];
	readonly receiptKinds = RECEIPT_KINDS;
	/**
	 * Brief 26 revision 9 (F4), revision 11 (K3): the shared picker lists the methods taken on receipts where the receipt
	 * was taken; null while they couldn't be read (the fixed list stays), undefined while loading.
	 */
	readonly choices = signal<PaymentMethodChoice[] | null | undefined>(undefined);
	readonly fromMethods = computed(() => !!this.choices()?.length);
	readonly fixedList = computed(() => this.choices() !== undefined && !this.fromMethods());
	readonly place = signal<string | null | undefined>(undefined);
	readonly methodId = signal('');
	readonly instrumentId = signal('');
	readonly chosen = signal<PaymentPick | null>(null);

	/** The picker's choice: the receipt's method follows its kind (the Cheque row is a cheque). */
	onPick(pick: PaymentPick): void {
		this.chosen.set(pick);
		if (pick.method) this.method.set(receiptMethodOf(pick.method));
	}

	private methodReady(): boolean {
		return !this.fromMethods() || !!this.chosen()?.ready;
	}
	readonly business = signal<Business | null>(null);
	readonly method = signal<BusinessReceiptWrite['method']>('bankTransfer');
	readonly amount = signal('');
	readonly reference = signal('');
	readonly receivedOn = signal('');
	/** A day that can't be used keeps the receipt from being sent. */
	private readonly dayBox = viewChild(DateBox);
	readonly openOrders = signal<BusinessOpenOrder[]>([]);
	readonly shares = signal<ReceiptShare[]>([]);
	/** Once staff change a share by hand, a new amount no longer refills the split. */
	readonly splitEdited = signal(false);
	readonly loaded = signal(false);
	readonly busy = signal(false);
	readonly error = signal<string | null>(null);
	readonly amountValue = computed(() => parseRupees(this.amount()));
	readonly amountWords = computed(() => rupees(this.amountValue() ?? 0));
	/** The split as numbers; a share that isn't a number makes the receipt unsaveable. */
	readonly allocations = computed(() =>
		this.shares().map((share) => ({
			orderId: share.order.orderId,
			value: share.amount.trim() ? parseRupees(share.amount) : 0,
			due: share.order.dueINR,
		})),
	);
	/** H7: TDS the customer deducted, and what the receipt then settles (the amount and the TDS). */
	readonly tdsSections = CUSTOMER_TDS_SECTIONS;
	readonly tdsAmount = signal('');
	readonly tdsSection = signal<string>(CUSTOMER_TDS_SECTIONS[0]);
	readonly tdsValue = computed(() => parseRupees(this.tdsAmount()) ?? 0);
	readonly settlesValue = computed(() => Math.round(((this.amountValue() ?? 0) + this.tdsValue()) * 100) / 100);
	readonly rupeesOf = rupees;

	setTds(value: string): void {
		this.tdsAmount.set(value);
		if (!this.splitEdited()) this.shares.set(oldestFirst(this.openOrders(), this.settlesValue()));
	}

	readonly splitProblem = computed(() => {
		const total = this.settlesValue();
		const rows = this.allocations();
		if (rows.some((row) => row.value === null || row.value > row.due + 0.005)) return true;
		// Every share is a number here: a share that isn't returned above.
		return rows.reduce((sum, row) => sum + (row.value as number), 0) > total + 0.005;
	});

	async start(business: Business): Promise<void> {
		this.business.set(business);
		try {
			this.openOrders.set(await firstValueFrom(this.gateway.openOrders(business.id)));
			this.shares.set(oldestFirst(this.openOrders(), this.amountValue() ?? 0));
		} catch (error) {
			this.error.set(orderProblem(error, this.transloco));
		} finally {
			this.loaded.set(true);
		}
	}

	setAmount(value: string): void {
		this.amount.set(value);
		if (!this.splitEdited()) this.shares.set(oldestFirst(this.openOrders(), this.settlesValue()));
	}

	setShare(index: number, value: string): void {
		this.splitEdited.set(true);
		this.shares.update((rows) => rows.map((row, at) => (at === index ? { ...row, amount: value } : row)));
	}

	day(value: string | null): string {
		return value ? shortDate(value) : '—';
	}

	canSave(): boolean {
		const value = this.amountValue();
		return (
			!this.busy() &&
			value !== null &&
			value > 0 &&
			!!this.reference().trim() &&
			!!this.receivedOn() &&
			!this.dayBox()?.invalid() &&
			!this.splitProblem() &&
			(!this.tdsAmount().trim() || parseRupees(this.tdsAmount()) !== null) &&
			this.methodReady()
		);
	}

	async save(): Promise<void> {
		const business = this.business();
		const value = this.amountValue();
		if (!business || value === null || !this.canSave()) return;
		this.busy.set(true);
		this.error.set(null);
		try {
			// A-21: a receipt whose day lies in a shut month is offered the first open day; it keeps its own day.
			const saved = await sendOrBookOn(this.modals, (bookOn) =>
				firstValueFrom(
					this.gateway.recordReceipt(business.id, {
						method: this.method(),
						amountINR: value,
						reference: this.reference().trim(),
						receivedOn: this.receivedOn(),
						bookOn,
						note: null,
						...this.pick(),
						...(this.tdsValue() > 0
							? { tdsDeducted: { amountINR: this.tdsValue(), section: this.tdsSection() } }
							: {}),
						allocations: this.allocations()
							// canSave() holds, so every share is a number.
							.filter((row) => (row.value as number) > 0)
							.map((row) => ({ orderId: row.orderId, amountINR: row.value as number })),
					}),
				),
			);
			this.modal.close(saved ?? true);
		} catch (error) {
			this.error.set(
				error instanceof BookOnDeclined
					? this.transloco.translate(error.message)
					: // A receipt the books or the limit on cash refused, or a split that doesn't fit, says why in words.
						orderProblem(error, this.transloco),
			);
		} finally {
			this.busy.set(false);
		}
	}

	/** F4, revision 11: the method row, instrument and place the receipt keeps; no row from the fixed list. */
	private pick(): { methodId?: string; instrumentId?: string | null; placeLocationId?: string | null } {
		const place = this.place();
		const where = place === undefined ? {} : { placeLocationId: place };
		const chosen = this.chosen();
		if (!this.fromMethods() || !chosen?.methodId) return where;
		return { methodId: chosen.methodId, instrumentId: chosen.instrumentId, ...where };
	}
}
