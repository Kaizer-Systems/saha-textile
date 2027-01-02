import { Component, computed, inject, signal, viewChildren } from '@angular/core';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbActiveModal, NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { todayInIndia } from '@saha-textile/core-domain/days';
import { firstValueFrom } from 'rxjs';

import { BusinessesGateway } from '@core/business/businesses.gateway';
import { RupeesPipe, requestKey, rupees, shortDate } from '@core/purchasing/purchasing-format';
import { TdsDeduct, tdsWriteOf, type TdsPicked, type TdsWait } from '@features/accounts/tds-deduct';
import { FmPicker, type FmPicked } from '@features/media/file-manager/fm-picker';
import { parseRupees } from '@features/purchasing/shared/payment-popup';
import { NumberDirective } from '@shared/directives/numbers-only.directive';
import { DateBox } from '@shared/ui/date-box/date-box';

import { setOffProblem } from './business-setoff-words';
import { customerTds } from './customer-tds';

import type { Business, SetOffBillKind, SetOffChoices, SetOffWrite } from '@saha-textile/contracts';
import type { DateThing } from '@saha-textile/core-domain/date-rules';

/** A standing agreement that covers today, or null (then a one-off entry needs its own signed copy). */
export function standingAgreement(business: Business, today: string) {
	const setting = business.setOff;
	if (setting.mode !== 'agreement') return null;
	if (setting.signedOn > today || (setting.validUntil && setting.validUntil < today)) return null;
	return setting;
}

/** The two sides of a set-off: our bills from them, and their orders on our tax invoices. */
export type SetOffSideKey = 'bills' | 'orders';
const SIDES: readonly SetOffSideKey[] = ['bills', 'orders'];

/** One paper a set-off can settle, and this set-off's part of it as typed. */
export interface SetOffShareRow {
	key: string;
	id: string;
	kind: SetOffBillKind | 'order';
	number: string;
	/** Under its number: the supplier's own number of a bill, an order's tax invoices, or that it is an opening balance. */
	sub: string;
	dueOn: string | null;
	leftINR: number;
	leftBeforeGstINR: number;
	amount: string;
}

/** Rupees to the paisa, so sums of typed figures compare exactly. */
const paisa = (value: number): number => Math.round(value * 100) / 100;

const billRow = (bill: SetOffChoices['bills'][number], opening: string): SetOffShareRow => ({
	key: `${bill.kind}:${bill.id}`,
	id: bill.id,
	kind: bill.kind,
	number: bill.number,
	sub: bill.kind === 'openingBill' ? opening : bill.billNumber,
	dueOn: bill.dueOn,
	leftINR: bill.leftINR,
	leftBeforeGstINR: bill.leftBeforeGstINR,
	amount: '',
});

const orderRow = (order: SetOffChoices['orders'][number], opening: string): SetOffShareRow => ({
	key: order.orderId,
	id: order.orderId,
	kind: 'order',
	number: order.orderNumber,
	sub: order.opening ? opening : order.invoiceNumbers.join(', '),
	dueOn: order.dueOn,
	leftINR: order.leftINR,
	leftBeforeGstINR: order.leftINR,
	amount: '',
});

/** The papers come oldest first: each takes what is left of it until the set-off runs out, as the server fills them. */
export function oldestFirst(rows: readonly SetOffShareRow[], totalINR: number): SetOffShareRow[] {
	let left = Math.max(0, totalINR);
	return rows.map((row) => {
		const share = paisa(Math.min(left, row.leftINR));
		left = paisa(left - share);
		return { ...row, amount: share > 0 ? String(share) : '' };
	});
}

/**
 * Record a set-off (brief so02, so03; owner, 25 Dec 2026): at most the smaller side on the day picked, with the bills
 * and orders it settles, filled the oldest first and changed by hand when both sides agreed on particular papers, and
 * the TDS either side deducted with it: ours settles their bills beside the amount, theirs their orders. One journal entry, shown in both accounts. Under the business's standing written agreement,
 * or as a one-off with its own signed copy. Kept ready for other businesses that use this software, and off until the
 * company's switch is on. The server checks all of it again.
 */
@Component({
	selector: 'app-business-setoff-popup',
	template: `
		<div class="modal-header">
			<h2 id="business_setoff_popup_title">
				{{ 'biz_record_setoff' | transloco }}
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
			<div class="row g-3 mb-3">
				<div class="col-md-6">
					<ul class="list-unstyled small mb-0">
						<li class="d-flex justify-content-between border-bottom py-1">
							<span class="text-muted">{{ 'biz_setoff_they_owe' | transloco }}</span>
							<span>{{ readINR(owesUs()) }}</span>
						</li>
						<li class="d-flex justify-content-between py-1">
							<span class="text-muted">{{ 'biz_setoff_we_owe' | transloco }}</span>
							<span>{{ readINR(weOwe()) }}</span>
						</li>
						@if (choices()?.advanceINR; as advance) {
							<li class="text-muted">
								{{ 'biz_setoff_advance' | transloco: { amount: (advance | rupees) } }}
							</li>
						}
					</ul>
				</div>
				<div class="col-md-6">
					<div
						class="alert alert-info d-flex align-items-start mb-0 gap-2"
						role="status"
					>
						<i class="ri-scales-3-line mt-1"></i>
						<div>{{ 'biz_setoff_at_most' | transloco: { amount: readINR(limit()) } }}</div>
					</div>
				</div>
			</div>
			<div class="row g-3">
				<div class="col-md-6">
					<label
						class="form-label"
						for="setoff_amount"
					>
						{{ 'ord_col_amount' | transloco }}
					</label>
					<div class="input-group">
						<span class="input-group-text">₹</span>
						<input
							numbersOnly="2"
							class="form-control"
							id="setoff_amount"
							inputmode="decimal"
							ngbAutofocus
							[value]="amount()"
							(input)="setAmount($any($event.target).value)"
						/>
					</div>
				</div>
				<div class="col-md-6">
					<label
						class="form-label"
						for="setoff_on"
					>
						{{ 'biz_col_date' | transloco }}
					</label>
					<app-date-box
						boxId="setoff_on"
						field="businessSetOff.on"
						[required]="true"
						[filled]="true"
						[value]="on()"
						(valueChange)="setDay($event)"
					/>
				</div>
				<!-- TDS they deducted, as on a receipt (business-receipt-popup): their orders are settled by the amount and this. -->
				<div class="col-md-6">
					<label
						class="form-label"
						for="setoff_their_tds"
					>
						{{ 'biz_receipt_tds' | transloco }}
						<span class="text-muted">({{ 'optional' | transloco }})</span>
					</label>
					<div class="input-group">
						<span class="input-group-text">₹</span>
						<input
							numbersOnly="2"
							class="form-control"
							id="setoff_their_tds"
							inputmode="decimal"
							[value]="theirTds()"
							(input)="setTheirTds($any($event.target).value)"
						/>
						<select
							class="form-select w-100"
							id="setoff_their_tds_section"
							[attr.aria-label]="'tds_section' | transloco"
							(change)="theirTdsUnder.pick($any($event.target).value)"
						>
							@for (section of theirTdsUnder.sections(); track section.key) {
								<option
									[value]="section.key"
									[selected]="theirTdsUnder.key() === section.key"
								>
									{{ section.code }} · {{ section.name }}
								</option>
							}
						</select>
					</div>
					@if (theirTdsValue() > 0) {
						<p class="help-text mb-0">
							{{ 'biz_setoff_their_tds_help' | transloco: { settles: readINR(totalOf('orders')) } }}
						</p>
					}
				</div>
				@if (agreement(); as standing) {
					<div class="col-12">
						<label
							class="form-label"
							for="setoff_agreement"
						>
							{{ 'biz_setoff_agreement' | transloco }}
						</label>
						<input
							class="form-control"
							id="setoff_agreement"
							readonly
							[value]="agreementLine()"
						/>
					</div>
				} @else {
					<div class="col-12">
						<label
							class="form-label"
							for="setoff_letter"
						>
							{{ 'biz_setoff_one_off' | transloco }}
						</label>
						<div class="d-flex align-items-center flex-wrap gap-2">
							@if (signedCopy(); as file) {
								<span class="fm-chip">
									<i class="ri-file-pdf-2-line"></i>
									{{ file.name }}
								</span>
							}
							<a
								class="small fw-bold"
								href="javascript:void(0)"
								(click)="pickCopy()"
							>
								{{ (signedCopy() ? 'biz_replace' : 'biz_choose_signed_copy') | transloco }}
							</a>
							<input
								class="form-control flex-grow-1"
								id="setoff_letter"
								maxlength="80"
								[placeholder]="'biz_setoff_letter_placeholder' | transloco"
								[value]="letter()"
								(input)="letter.set($any($event.target).value)"
							/>
						</div>
						<p class="help-text mb-0">{{ 'biz_setoff_one_off_help' | transloco }}</p>
					</div>
					<div class="col-md-6">
						<label
							class="form-label"
							for="setoff_signed_on"
						>
							{{ 'biz_setoff_signed_on' | transloco }}
						</label>
						<app-date-box
							boxId="setoff_signed_on"
							field="businessAgreement.signedOn"
							[precedes]="setOffDay()"
							[required]="true"
							[(value)]="signedOn"
						/>
					</div>
				}
				<div class="col-12">
					<label
						class="form-label"
						for="setoff_note"
					>
						{{ 'ord_note' | transloco }}
					</label>
					<input
						class="form-control"
						id="setoff_note"
						maxlength="500"
						[placeholder]="'biz_setoff_note_placeholder' | transloco"
						[value]="note()"
						(input)="note.set($any($event.target).value)"
					/>
				</div>
			</div>
			@if (business(); as b) {
				<app-tds-deduct
					class="d-block mt-3"
					[supplierId]="b.id"
					[day]="on()"
					[base]="tdsBase()"
					(picked)="pickTds($event)"
					(asking)="tdsAsking.set($event)"
				/>
			}
			@for (side of sides(); track side.key) {
				@if (side.rows.length) {
					<label class="form-label mt-3">{{ 'biz_setoff_settles_' + side.key | transloco }}</label>
					<div class="table-responsive datatable-wrapper border-table d-none d-md-block">
						<table class="all-package theme-table no-footer table">
							<thead>
								<tr>
									<th class="holds-text">{{ 'biz_col_document' | transloco }}</th>
									<th class="holds-date">{{ 'biz_col_due' | transloco }}</th>
									<th class="holds-money text-end">{{ 'biz_col_open' | transloco }}</th>
									<th class="holds-entry text-end">{{ 'biz_col_this_setoff' | transloco }}</th>
								</tr>
							</thead>
							<tbody>
								@for (row of side.rows; track row.key; let index = $index) {
									<tr>
										<td>
											{{ row.number }}
											<small class="d-block text-muted">{{ row.sub }}</small>
										</td>
										<td>{{ day(row.dueOn) }}</td>
										<td class="text-end text-nowrap">{{ row.leftINR | rupees }}</td>
										<td class="text-end">
											<input
												numbersOnly="2"
												class="form-control form-control-sm text-end"
												inputmode="decimal"
												[id]="'setoff_' + side.key + '_' + index"
												[attr.aria-label]="shareLabel(row)"
												[value]="row.amount"
												(input)="setShare(side.key, index, $any($event.target).value)"
											/>
										</td>
									</tr>
								}
							</tbody>
						</table>
					</div>
					<!-- Phones: each paper its own card, as the refund's payments are (refund-ways-table.html). -->
					<div class="d-md-none">
						@for (row of side.rows; track row.key; let index = $index) {
							<div class="mb-2 rounded border p-2">
								<div class="mb-2">
									<h6 class="mb-0">{{ row.number }}</h6>
									<small class="text-muted">
										{{ row.sub ? row.sub + ' · ' : ''
										}}{{
											'biz_setoff_card_open'
												| transloco: { amount: (row.leftINR | rupees), day: day(row.dueOn) }
										}}
									</small>
								</div>
								<input
									numbersOnly="2"
									class="form-control form-control-sm text-end"
									inputmode="decimal"
									[id]="'setoff_card_' + side.key + '_' + index"
									[attr.aria-label]="shareLabel(row)"
									[value]="row.amount"
									(input)="setShare(side.key, index, $any($event.target).value)"
								/>
							</div>
						}
					</div>
				}
			}
			@if (loaded()) {
				<p class="small text-muted mt-2 mb-0">{{ 'biz_setoff_settles_help' | transloco }}</p>
			}
			@for (line of leftOutLines(); track line) {
				<p class="small text-muted mb-0">{{ line }}</p>
			}
			@if (splitProblem(); as words) {
				<p class="small text-danger mb-0">{{ words }}</p>
			}
			<ul class="list-unstyled small mt-3 mb-0">
				<li class="mb-1">
					<span class="text-muted">{{ 'biz_setoff_entry' | transloco }}:</span>
					{{ 'biz_setoff_entry_line' | transloco }}
				</li>
				<li class="mb-1">
					<span class="text-muted">{{ 'biz_setoff_result' | transloco }}:</span>
					{{ 'biz_setoff_result_line' | transloco: { us: readINR(afterUs()), them: readINR(afterThem()) } }}
				</li>
				<li class="mb-1">
					<span class="text-muted">GST:</span>
					{{ 'biz_setoff_gst_note' | transloco }}
				</li>
			</ul>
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
					{{ 'biz_record_setoff_button' | transloco }}
				</button>
			</div>
		</div>
	`,
	imports: [DateBox, NumberDirective, RupeesPipe, TdsDeduct, TranslocoModule],
})
export class BusinessSetOffPopup {
	readonly modal = inject(NgbActiveModal);
	private readonly modals = inject(NgbModal);
	private readonly gateway = inject(BusinessesGateway);
	private readonly transloco = inject(TranslocoService);

	readonly business = signal<Business | null>(null);
	/** What can be set off on the day picked, as the server reads it; null until it is read. */
	readonly choices = signal<SetOffChoices | null>(null);
	readonly loaded = computed(() => this.choices() !== null);
	readonly amount = signal('');
	get today(): string {
		return todayInIndia();
	}
	/** Its day; the box fills in today, and only then are the papers of that day read. */
	readonly on = signal('');
	/** A one-off agreement is signed by the day of the set-off it is for. */
	readonly setOffDay = computed((): DateThing[] => [{ event: 'set_off', on: this.on() || null }]);
	private readonly dayBoxes = viewChildren(DateBox);
	readonly letter = signal('');
	/** The day the one-off agreement was signed. */
	readonly signedOn = signal('');
	readonly note = signal('');
	readonly signedCopy = signal<{ assetId: string; name: string } | null>(null);
	readonly tds = signal<TdsPicked | null>(null);
	readonly tdsAsking = signal<TdsWait | null>(null);
	/** TDS they deducted from what they owe us, and the section their certificate will name, of those of its day. */
	readonly theirTds = signal('');
	readonly theirTdsUnder = customerTds(this.on);
	readonly theirTdsValue = computed(() => parseRupees(this.theirTds()) ?? 0);
	readonly shares = signal<Record<SetOffSideKey, SetOffShareRow[]>>({ bills: [], orders: [] });
	/** The sides whose split was changed by hand: a new amount no longer refills those. */
	readonly edited = signal<Record<SetOffSideKey, boolean>>({ bills: false, orders: false });
	/** Once an amount is typed, another day no longer puts the most back in its place. */
	private typed = false;
	readonly busy = signal(false);
	readonly error = signal<string | null>(null);
	/** One key for this form: the same set-off sent again answers the one already recorded. */
	private readonly requestKey = requestKey('setoff');

	readonly owesUs = computed(() => this.choices()?.owesUsINR ?? 0);
	readonly weOwe = computed(() => this.choices()?.weOweINR ?? 0);
	readonly tdsValue = computed(() => this.tds()?.amountINR ?? 0);
	/** The smaller side; the TDS a side is settled by beside the set-off takes from what that side owes first. */
	readonly limit = computed(() =>
		Math.max(0, Math.min(paisa(this.owesUs() - this.theirTdsValue()), paisa(this.weOwe() - this.tdsValue()))),
	);
	readonly agreement = computed(() => {
		const business = this.business();
		return business ? standingAgreement(business, this.on() || this.today) : null;
	});
	readonly agreementLine = computed(() => {
		const standing = this.agreement();
		if (!standing) return '';
		return standing.validUntil
			? this.transloco.translate('biz_setoff_agreement_line', {
					reference: standing.reference,
					until: shortDate(standing.validUntil),
				})
			: standing.reference;
	});
	readonly amountValue = computed(() => parseRupees(this.amount()));
	readonly afterUs = computed(() => Math.max(0, paisa(this.owesUs() - this.totalOf('orders'))));
	readonly afterThem = computed(() => Math.max(0, paisa(this.weOwe() - this.totalOf('bills'))));
	readonly sides = computed(() => SIDES.map((key) => ({ key, rows: this.shares()[key] })));
	/** What TDS is worked on: the part before GST of the bills the amount settles. */
	readonly tdsBase = computed(() =>
		paisa(
			oldestFirst(this.shares().bills, this.totalOf('bills')).reduce(
				(sum, row) => sum + (Number(row.amount) * row.leftBeforeGstINR) / row.leftINR,
				0,
			),
		),
	);
	readonly leftOutLines = computed(() =>
		(['currency', 'after_day'] as const).flatMap((why) => {
			const papers = (this.choices()?.leftOut ?? []).filter((paper) => paper.why === why);
			return papers.length
				? [
						this.transloco.translate(`biz_setoff_left_out_${why}`, {
							papers: papers.map((paper) => paper.number).join(', '),
						}),
					]
				: [];
		}),
	);
	/** Why the split can't be saved, in words; null while it adds up. */
	readonly splitProblem = computed(() => {
		if (!this.loaded() || !this.amountValue() || (this.amountValue() as number) > this.limit()) return null;
		for (const key of SIDES) {
			const values = this.shares()[key].map((row) => ({
				value: row.amount.trim() ? parseRupees(row.amount) : 0,
				left: row.leftINR,
			}));
			if (values.some(({ value, left }) => value === null || value > left))
				return this.transloco.translate('biz_setoff_split_over');
			const put = paisa(values.reduce((sum, { value }) => sum + (value as number), 0));
			if (put !== this.totalOf(key))
				return this.transloco.translate(`biz_setoff_split_${this.wordsOf(key)}`, {
					put: rupees(put),
					total: rupees(this.totalOf(key)),
				});
		}
		return null;
	});

	/** What one side's papers must add up to: the bills are settled by our TDS too, their orders by theirs. */
	totalOf(key: SetOffSideKey): number {
		return paisa((this.amountValue() ?? 0) + (key === 'bills' ? this.tdsValue() : this.theirTdsValue()));
	}

	private wordsOf(key: SetOffSideKey): string {
		return key === 'orders' && this.theirTdsValue() > 0 ? 'orders_tds' : key;
	}

	async start(business: Business): Promise<void> {
		this.business.set(business);
		await this.read();
	}

	/** Reads what can be set off on the day picked: papers of a later day are left out, those of before are in. */
	private async read(): Promise<void> {
		const business = this.business();
		const on = this.on();
		if (!business || !on) return;
		this.error.set(null);
		try {
			const choices = await firstValueFrom(this.gateway.setOffChoices(business.id, on));
			// Another day was picked while this one was read: that day's answer is the one to show.
			if (this.on() !== on) return;
			this.choices.set(choices);
			const opening = this.transloco.translate('biz_opening_balance');
			this.shares.set({
				bills: choices.bills.map((bill) => billRow(bill, opening)),
				orders: choices.orders.map((order) => orderRow(order, opening)),
			});
			this.edited.set({ bills: false, orders: false });
			if (!this.typed) this.amount.set(String(this.limit()));
			this.refill();
		} catch (error) {
			this.choices.set(null);
			this.shares.set({ bills: [], orders: [] });
			this.error.set(setOffProblem(this.transloco, error));
		}
	}

	/** Puts each side's share on its papers again, the oldest first, where nobody changed the split by hand. */
	private refill(): void {
		this.shares.update((all) => ({
			bills: this.edited().bills ? all.bills : oldestFirst(all.bills, this.totalOf('bills')),
			orders: this.edited().orders ? all.orders : oldestFirst(all.orders, this.totalOf('orders')),
		}));
	}

	setAmount(value: string): void {
		this.typed = true;
		this.amount.set(value);
		this.refill();
	}

	/** Another day: its papers are read, and the TDS box works the TDS out again for that day; saving waits for both. */
	setDay(value: string): void {
		this.on.set(value);
		this.choices.set(null);
		void this.read();
	}

	/** TDS deducted settles the bills beside the amount; one that no longer fits under the most lowers the amount. */
	pickTds(picked: TdsPicked | null): void {
		this.tds.set(picked);
		this.fitUnderTheMost();
	}

	/** The TDS they deducted settles their orders beside the amount, the same way. */
	setTheirTds(value: string): void {
		this.theirTds.set(value);
		this.fitUnderTheMost();
	}

	private fitUnderTheMost(): void {
		if (!this.typed || (this.amountValue() ?? 0) > this.limit()) this.amount.set(String(this.limit()));
		this.refill();
	}

	setShare(key: SetOffSideKey, index: number, value: string): void {
		this.edited.update((all) => ({ ...all, [key]: true }));
		this.shares.update((all) => ({
			...all,
			[key]: all[key].map((row, at) => (at === index ? { ...row, amount: value } : row)),
		}));
	}

	/** A figure of the two accounts; a dash until they are read, never a nought that isn't so. */
	readINR(value: number): string {
		return this.loaded() ? rupees(value) : '—';
	}

	shareLabel(row: SetOffShareRow): string {
		return `${this.transloco.translate('biz_col_this_setoff')} ${row.number}`;
	}

	day(value: string | null): string {
		return value ? shortDate(value) : '—';
	}

	canSave(): boolean {
		const value = this.amountValue();
		if (this.busy() || this.tdsAsking() || !this.loaded() || value === null || value <= 0 || value > this.limit())
			return false;
		if (this.theirTds().trim() && parseRupees(this.theirTds()) === null) return false;
		if (this.theirTdsValue() && !this.theirTdsUnder.saved()) return false;
		if (this.note().trim().length < 3 || this.splitProblem()) return false;
		if (this.dayBoxes().some((box) => box.invalid())) return false;
		return !!this.agreement() || (!!this.signedCopy() && !!this.letter().trim() && !!this.signedOn());
	}

	/** The signed copy for a one-off entry, from Media (the file manager's own picker). */
	async pickCopy(): Promise<void> {
		const popup = this.modals.open(FmPicker, {
			size: 'xl',
			windowClass: 'theme-modal media-modal fm-picker',
			scrollable: true,
		});
		(popup.componentInstance as FmPicker).start({
			title: 'biz_choose_signed_copy',
			accept: 'any',
			max: 1,
			already: 0,
			profile: null,
		});
		const picked = (await popup.result.catch(() => null)) as FmPicked[] | null;
		if (picked?.[0]) this.signedCopy.set({ assetId: picked[0].assetId, name: picked[0].name });
	}

	async save(): Promise<void> {
		const business = this.business();
		const value = this.amountValue();
		if (!business || value === null || !this.canSave()) return;
		const copy = this.signedCopy();
		const theirs = this.theirTdsUnder.saved();
		const basis: SetOffWrite['basis'] = this.agreement()
			? { kind: 'standingAgreement' }
			: // canSave() holds: without an agreement, a one-off has its signed copy.
				{
					kind: 'oneOff',
					reference: this.letter().trim(),
					signedOn: this.signedOn(),
					mediaId: (copy as { assetId: string }).assetId,
				};
		// A split nobody changed is left to the server: it fills the oldest first by what is owed when it saves.
		const picked = (key: SetOffSideKey) =>
			this.edited()[key]
				? this.shares()
						[key].map((row) => ({ row, amountINR: parseRupees(row.amount) ?? 0 }))
						.filter(({ amountINR }) => amountINR > 0)
				: [];
		this.busy.set(true);
		this.error.set(null);
		try {
			await firstValueFrom(
				this.gateway.recordSetOff(business.id, {
					requestKey: this.requestKey,
					amountINR: value,
					basis,
					note: this.note().trim(),
					on: this.on(),
					bills: picked('bills').map(({ row, amountINR }) => ({
						kind: row.kind as SetOffBillKind,
						id: row.id,
						amountINR,
					})),
					orders: picked('orders').map(({ row, amountINR }) => ({ orderId: row.id, amountINR })),
					tds: tdsWriteOf(this.tds()),
					tdsDeducted: this.theirTdsValue() && theirs ? { amountINR: this.theirTdsValue(), ...theirs } : null,
				}),
			);
			this.modal.close(true);
		} catch (error) {
			this.error.set(setOffProblem(this.transloco, error));
		} finally {
			this.busy.set(false);
		}
	}
}
