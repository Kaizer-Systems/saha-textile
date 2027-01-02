import { Component, computed, inject, signal, type TemplateRef, viewChildren } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbModal, type NgbModalRef } from '@ng-bootstrap/ng-bootstrap';
import { injectQuery, QueryClient } from '@tanstack/angular-query-experimental';
import { Select2, Select2OptionDirective } from 'ng-select2-component';
import { firstValueFrom, map } from 'rxjs';

import { money } from '@core/orders/order-format';
import { openPdf, shortDate } from '@core/purchasing/purchasing-format';
import { TRANSFER_KEYS, TransfersGateway, transferProblem } from '@core/transfers/transfers.gateway';
import { NotificationService } from '@data-access/services/notification.service';
import { FmPicker, type FmPicked } from '@features/media/file-manager/fm-picker';
import { askReason } from '@features/purchasing/shared/popups';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { NumberDirective } from '@shared/directives/numbers-only.directive';
import { DateBox } from '@shared/ui/date-box/date-box';
import { EWayBillActionsView, ewbWhen, istInstant, istLocal } from '@shared/ui/ewb-actions/ewb-actions';
import { revealOpened } from '@shared/utils/reveal-opened';

import { ClaimPaidPopup } from './claim-paid-popup';
import { TransferBackPopup } from './transfer-back-popup';
import { ewayDatesProblem, quantityText, TRANSFER_PILL, TRANSFER_STEPS, transferStatusKey } from './transfer-format';
import { TransferUndoPopup } from './transfer-undo-popup';

import type {
	BranchInvoice,
	CarrierClaimEntry,
	StockTransfer,
	TransferLine,
	TransferView,
} from '@saha-textile/contracts';
import type { Observable } from 'rxjs';

interface Count {
	arrived: number;
	damaged: number;
	note: string;
}

/**
 * A transfer (accounts brief N4): its steps, pieces, documents and what moved. At the sender it is approved or
 * rejected, then packed on the stock-out checklist (N5: tick or scan every piece, seal number, boxes, a photo, the
 * vehicle, the e-way bill above the threshold; Dispatch stays off until all are packed). At the receiver it is counted
 * on the stock-in checklist (N6: what arrived, what is damaged; a short piece becomes a carrier claim or a loss).
 */
@Component({
	selector: 'app-transfer-page',
	imports: [
		DateBox,
		NumberDirective,
		PageWrapper,
		TranslocoModule,
		FormsModule,
		EWayBillActionsView,
		RouterLink,
		Select2,
		Select2OptionDirective,
	],
	templateUrl: './transfer-page.html',
})
export class TransferPage {
	private readonly gateway = inject(TransfersGateway);
	private readonly route = inject(ActivatedRoute);
	private readonly modals = inject(NgbModal);
	private readonly queries = inject(QueryClient);
	private readonly transloco = inject(TranslocoService);
	private readonly notifier = inject(NotificationService);
	private readonly router = inject(Router);

	readonly id = toSignal(this.route.paramMap.pipe(map((p) => p.get('id') ?? '')), { initialValue: '' });
	readonly transfer = injectQuery(() => ({
		queryKey: TRANSFER_KEYS.one(this.id()),
		queryFn: () => firstValueFrom(this.gateway.one(this.id())),
		enabled: !!this.id(),
	}));
	readonly pill = TRANSFER_PILL;
	readonly steps = TRANSFER_STEPS;
	readonly statusKey = transferStatusKey;

	readonly reason = signal('');
	/** Which reason box is open: rejecting the request or cancelling it. */
	readonly asking = signal<'reject' | 'cancel' | null>(null);
	readonly busy = signal(false);
	readonly problem = signal<{ key: string; params: Record<string, string> } | null>(null);

	/** Reject or Cancel opens the reason card: it comes into view with the cursor in the reason (ib-off). */
	ask(kind: 'reject' | 'cancel'): void {
		this.asking.set(kind);
		revealOpened(document, 'tr_reason');
	}

	/** The checklists hold only what was changed here; the rest is what was saved. */
	readonly packedEdits = signal<Record<string, number>>({});
	readonly scanCode = signal('');
	readonly sealEdit = signal<string | null>(null);
	readonly boxesEdit = signal<number | null | undefined>(undefined);
	readonly photos = signal<FmPicked[]>([]);
	readonly vehicleEdit = signal<string | null>(null);
	readonly ewayEdit = signal<string | null>(null);
	/** EW6B: the portal's two dates as picked (India time), and its PDF; undefined = as saved. */
	readonly madeEdit = signal<string | null>(null);
	readonly validEdit = signal<string | null>(null);
	readonly pdfEdit = signal<{ assetId: string; name: string | null } | null | undefined>(undefined);
	/** The e-way bill's two dates, at packing or in the pop-up: one that can't be used keeps them from being sent. */
	private readonly dates = viewChildren(DateBox);
	readonly datesRefused = computed(() => this.dates().some((box) => box.invalid()));
	readonly saved = istLocal;
	readonly countEdits = signal<Record<string, Count>>({});
	readonly short = signal<'carrier_claim' | 'transit_loss'>('carrier_claim');

	packedOf(line: TransferLine): number {
		return this.packedEdits()[line.lineId] ?? line.packed;
	}

	sealOf(t: TransferView): string {
		return this.sealEdit() ?? t.sealNumber;
	}

	vehicleOf(t: TransferView): string {
		return this.vehicleEdit() ?? t.vehicle;
	}

	ewayOf(t: TransferView): string {
		return this.ewayEdit() ?? t.ewayBillNumber ?? '';
	}

	madeOf(t: TransferView): string {
		return this.madeEdit() ?? istLocal(t.ewayBillMadeAt);
	}

	validOf(t: TransferView): string {
		return this.validEdit() ?? istLocal(t.ewayBillValidUntil);
	}

	/** A PDF saved earlier has no file name here, so it is named for what it is. */
	pdfOf(t: TransferView): { assetId: string; name: string | null } | null {
		const edit = this.pdfEdit();
		if (edit !== undefined) return edit;
		return t.ewayBillPdfId ? { assetId: t.ewayBillPdfId, name: null } : null;
	}

	boxesOf(t: TransferView): number | null {
		const edit = this.boxesEdit();
		return edit === undefined ? t.boxes : edit;
	}

	/** N6: what arrived starts as everything sent, none of it damaged. */
	countOf(line: TransferLine): Count {
		return this.countEdits()[line.lineId] ?? { arrived: line.quantity, damaged: 0, note: '' };
	}

	/** N5's checks, each met or not. */
	readonly checks = computed(() => {
		const t = this.transfer.data();
		if (!t) return [];
		const done = t.lines.reduce((sum, l) => sum + this.packedOf(l), 0);
		const needed = t.lines.reduce((sum, l) => sum + l.quantity, 0);
		// Judged as Dispatch judges it: a branch invoice with its tax (browser check, 1 Dec).
		// Rule 138's limit as the API reads it from RS-GST (owner lock); none in force: no e-way bill.
		const ewayNeeded = t.ewayBillFromINR !== null && (t.ewayValueINR ?? t.estimatedValueINR) >= t.ewayBillFromINR;
		const number = this.ewayOf(t).trim();
		const validUntil = istInstant(this.validOf(t));
		// EW6B: a number, needed or typed anyway, is kept only with the portal's two dates (EB-D6).
		const dates = this.datesRefused()
			? 'dates_wrong'
			: ewayDatesProblem(number, istInstant(this.madeOf(t)), validUntil, t.asOf);
		const params = { from: this.rupees(t.ewayBillFromINR ?? 0), until: ewbWhen(validUntil) };
		const eway =
			dates === 'ended' || dates === 'dates_wrong'
				? { key: `tr_check_eway_${dates}`, ok: false, params }
				: {
						key: ewayNeeded || number ? 'tr_check_eway' : 'tr_check_eway_not_needed',
						ok: (!ewayNeeded && !number) || (/^(\d{12}|\d{14})$/.test(number) && !dates),
						params,
					};
		return [
			{ key: 'tr_check_packed', ok: done === needed, params: { done: String(done), of: String(needed) } },
			{ key: 'tr_check_seal', ok: !!this.sealOf(t).trim(), params: {} },
			eway,
		];
	});
	readonly canDispatch = computed(() => !this.busy() && !!this.checks().length && this.checks().every((c) => c.ok));
	/** N6: what is short and what is damaged, each needing its reason before it can be received. */
	readonly shortPieces = computed(() =>
		(this.transfer.data()?.lines ?? []).reduce((sum, l) => sum + l.quantity - this.countOf(l).arrived, 0),
	);
	readonly damagedPieces = computed(() =>
		(this.transfer.data()?.lines ?? []).reduce((sum, l) => sum + this.countOf(l).damaged, 0),
	);

	rupees(amount: number): string {
		return money(amount, 'INR');
	}

	date(value: string | null): string {
		return shortDate(value);
	}

	text(quantity: number | null, soldBy: 'piece' | 'metre'): string {
		return quantity === null
			? '—'
			: quantityText(quantity, soldBy, (key, params) => this.transloco.translate(key, params));
	}

	/** Revision 6, C1: the first step of a transfer the sender started reads "Sent", not "Requested". */
	stepKey(t: TransferView, status: string): string {
		return status === 'requested' && t.startedBy === 'sender' ? 'tr_step_sent' : `tr_step_${status}`;
	}

	/** The branch invoice's tax rows: IGST to another State, CGST and SGST at half the rate within one. */
	taxHeads(invoice: BranchInvoice): { key: string; amount: number; rate: string }[] {
		const rate = (share: number) => (invoice.ratePercent === null ? '' : ` ${invoice.ratePercent * share}%`);
		// Two GSTINs in one State share their first two digits, the State code.
		return invoice.fromGstin.slice(0, 2) !== invoice.toGstin.slice(0, 2)
			? [{ key: 'tr_igst', amount: invoice.igstINR, rate: rate(1) }]
			: [
					{ key: 'tr_cgst', amount: invoice.cgstINR, rate: rate(0.5) },
					{ key: 'tr_sgst', amount: invoice.sgstINR, rate: rate(0.5) },
				];
	}

	/** What never arrived, line by line in its own unit. */
	lostText(t: TransferView): string {
		return t.lines
			.filter((l) => Number(l.arrived) < l.quantity)
			.map((l) => `${this.text(l.quantity - Number(l.arrived), l.soldBy)} ${l.title}`)
			.join(', ');
	}

	/** A step's date and who, once it happened; a transfer received short has its Received step too. */
	stepAt(t: TransferView, status: string): string | null {
		const step = t.timeline.find(
			(s) => s.status === status || (status === 'received' && s.status === 'received_short'),
		);
		return step ? shortDate(step.at) : null;
	}

	private async act(work: () => Promise<unknown>, done: string): Promise<void> {
		this.busy.set(true);
		this.problem.set(null);
		try {
			await work();
			this.asking.set(null);
			this.reason.set('');
			this.notifier.showSuccess(this.transloco.translate(done));
			await this.queries.invalidateQueries({ queryKey: TRANSFER_KEYS.all });
		} catch (error) {
			this.problem.set(transferProblem(error, this.transloco));
		} finally {
			this.busy.set(false);
		}
	}

	approve(t: TransferView): Promise<void> {
		return this.act(
			() => firstValueFrom(this.gateway.decide(t.id, { approve: true, reason: '', version: t.version })),
			'tr_done_approved',
		);
	}

	reject(t: TransferView): Promise<void> {
		return this.act(
			() =>
				firstValueFrom(
					this.gateway.decide(t.id, { approve: false, reason: this.reason().trim(), version: t.version }),
				),
			'tr_done_rejected',
		);
	}

	cancel(t: TransferView): Promise<void> {
		return this.act(
			() => firstValueFrom(this.gateway.cancel(t.id, { reason: this.reason().trim(), version: t.version })),
			'tr_done_cancelled',
		);
	}

	setPacked(lineId: string, value: number, most: number): void {
		const n = Math.max(0, Math.min(most, Math.floor(Number(value) || 0)));
		this.packedEdits.update((all) => ({ ...all, [lineId]: n }));
	}

	/** A scanned SKU ticks one more piece (or metre) of its line. */
	scan(t: TransferView): void {
		const code = this.scanCode().trim().toUpperCase();
		const line = t.lines.find((l) => l.sku.toUpperCase() === code);
		this.scanCode.set('');
		if (!line) {
			this.problem.set({ key: 'counter_problem_counter_code_unknown', params: {} });
			return;
		}
		this.problem.set(null);
		this.setPacked(line.lineId, this.packedOf(line) + (line.soldBy === 'metre' ? 10 : 1), line.quantity);
	}

	async addPhoto(): Promise<void> {
		const popup = this.modals.open(FmPicker, {
			size: 'xl',
			windowClass: 'theme-modal media-modal fm-picker',
			scrollable: true,
		});
		(popup.componentInstance as FmPicker).start({
			title: 'tr_photo',
			accept: 'image',
			max: 10,
			already: this.photos().length,
			profile: null,
		});
		const picked = (await popup.result.catch(() => null)) as FmPicked[] | null;
		if (picked?.length)
			this.photos.update((list) => [
				...list,
				...picked.filter((p) => !list.some((a) => a.assetId === p.assetId)),
			]);
	}

	/** EW6B (EB-D7): the portal's PDF from the file manager, for Print e-way bill once the goods leave. */
	async attachPdf(): Promise<void> {
		const picked = await this.pickPdf();
		if (picked) this.pdfEdit.set(picked);
	}

	/** The portal's PDF from the file manager, for packing and for a new bill on the way (EW6B, EW6C). */
	private async pickPdf(): Promise<{ assetId: string; name: string } | null> {
		const popup = this.modals.open(FmPicker, {
			size: 'xl',
			windowClass: 'theme-modal media-modal fm-picker',
			scrollable: true,
		});
		(popup.componentInstance as FmPicker).start({
			title: 'ewb_pdf_file',
			accept: 'any',
			max: 1,
			already: 0,
			profile: null,
		});
		const picked = (await popup.result.catch(() => null)) as FmPicked[] | null;
		return picked?.[0] ? { assetId: picked[0].assetId, name: picked[0].name } : null;
	}

	/** After Dispatch: whether the consignment needs a bill, as Dispatch judged it (a branch invoice with its tax). */
	ewayNeededNow(t: TransferView): boolean {
		return t.ewayBillFromINR !== null && (t.branchInvoice?.totalINR ?? t.valueINR) >= t.ewayBillFromINR;
	}

	/** EW6C (EB-D8, EB-D9): the pop-up for a new bill on goods already on their way with none. */
	readonly entryFor = signal<TransferView | null>(null);
	readonly entry = signal({ number: '', made: '', valid: '', vehicle: '' });
	readonly entryPdf = signal<{ assetId: string; name: string } | null>(null);
	readonly entryBusy = signal(false);
	readonly entryProblem = signal<{ key: string; params: Record<string, string> } | null>(null);
	private entryRef: NgbModalRef | null = null;

	openEntry(t: TransferView, template: TemplateRef<unknown>): void {
		this.entryFor.set(t);
		this.entry.set({ number: '', made: '', valid: '', vehicle: t.vehicle });
		this.entryPdf.set(null);
		this.entryProblem.set(null);
		this.entryRef = this.modals.open(template, { size: 'lg', centered: true, windowClass: 'theme-modal' });
	}

	setEntry(field: 'number' | 'made' | 'valid' | 'vehicle', value: string): void {
		this.entry.update((entry) => ({ ...entry, [field]: value }));
	}

	closeEntry(): void {
		this.entryRef?.dismiss();
	}

	async attachEntryPdf(): Promise<void> {
		const picked = await this.pickPdf();
		if (picked) this.entryPdf.set(picked);
	}

	/** The packing check on what the pop-up holds: met, or which words say what is wrong. */
	readonly entryCheck = computed(() => {
		const entry = this.entry();
		const number = entry.number.trim();
		const validUntil = istInstant(entry.valid);
		const dates = this.datesRefused()
			? 'dates_wrong'
			: ewayDatesProblem(number, istInstant(entry.made), validUntil, this.entryFor()?.asOf ?? '');
		const key = dates === 'ended' || dates === 'dates_wrong' ? `tr_check_eway_${dates}` : 'tr_check_eway_entry';
		return { key, ok: /^(\d{12}|\d{14})$/.test(number) && !dates, params: { until: ewbWhen(validUntil) } };
	});

	async saveEntry(t: TransferView): Promise<void> {
		const entry = this.entry();
		this.entryBusy.set(true);
		this.entryProblem.set(null);
		try {
			await firstValueFrom(
				this.gateway.eWayBill(t.id, {
					ewayBillNumber: entry.number.trim(),
					ewayBillMadeAt: istInstant(entry.made) as string,
					ewayBillValidUntil: istInstant(entry.valid) as string,
					ewayBillPdfId: this.entryPdf()?.assetId ?? null,
					vehicle: entry.vehicle.trim(),
					version: t.version,
				}),
			);
			this.entryRef?.close();
			this.notifier.showSuccess(this.transloco.translate('tr_ewb_entered'));
			await this.queries.invalidateQueries({ queryKey: TRANSFER_KEYS.all });
		} catch (error) {
			const problem = transferProblem(error, this.transloco);
			this.entryProblem.set({
				...problem,
				params: { ...problem.params, until: ewbWhen(istInstant(entry.valid)) },
			});
		} finally {
			this.entryBusy.set(false);
		}
	}

	/** Save the checklist as it is, or dispatch it. */
	pack(t: TransferView, dispatch: boolean): Promise<void> {
		return this.act(
			() =>
				firstValueFrom(
					this.gateway.pack(t.id, {
						lines: t.lines.map((l) => ({ lineId: l.lineId, packed: this.packedOf(l) })),
						sealNumber: this.sealOf(t).trim(),
						boxes: this.boxesOf(t),
						photoAssetIds: [...t.photoAssetIds, ...this.photos().map((p) => p.assetId)],
						vehicle: this.vehicleOf(t).trim(),
						ewayBillNumber: this.ewayOf(t).trim(),
						ewayBillMadeAt: istInstant(this.madeOf(t)) ?? null,
						ewayBillValidUntil: istInstant(this.validOf(t)) ?? null,
						ewayBillPdfId: this.pdfOf(t)?.assetId ?? null,
						version: t.version,
						dispatch,
					}),
				),
			dispatch ? 'tr_done_dispatched' : 'tr_done_saved',
		);
	}

	setCount(line: TransferLine, field: 'arrived' | 'damaged', value: number): void {
		const current = this.countOf(line);
		const most = field === 'arrived' ? line.quantity : current.arrived;
		const n = Math.max(0, Math.min(most, Math.floor(Number(value) || 0)));
		const next = { ...current, [field]: n };
		next.damaged = Math.min(next.damaged, next.arrived);
		this.countEdits.update((all) => ({ ...all, [line.lineId]: next }));
	}

	setNote(line: TransferLine, note: string): void {
		this.countEdits.update((all) => ({ ...all, [line.lineId]: { ...this.countOf(line), note } }));
	}

	receive(t: TransferView): Promise<void> {
		return this.act(
			() =>
				firstValueFrom(
					this.gateway.receive(t.id, {
						lines: t.lines.map((l) => ({ lineId: l.lineId, ...this.countOf(l) })),
						short: this.short(),
						version: t.version,
					}),
				),
			'tr_done_received',
		);
	}

	/**
	 * B7-ED5: Cancel the transfer while it is in transit opens the pop-up that checks it and asks what happened; once
	 * done the page reads as a cancelled transfer, with what moved back.
	 */
	async openUndo(t: TransferView): Promise<void> {
		const popup = this.modals.open(TransferUndoPopup, { centered: true, size: 'lg' });
		await (popup.componentInstance as TransferUndoPopup).start(t);
		const saved = (await popup.result.catch(() => null)) as StockTransfer | null;
		if (!saved) return;
		this.notifier.showSuccess(
			this.transloco.translate(saved.undo?.how === 'returned' ? 'tr_done_returned' : 'tr_done_undone', {
				from: t.fromName,
			}),
		);
		await this.queries.invalidateQueries({ queryKey: TRANSFER_KEYS.all });
	}

	/** "Carrier paid": part or all of the claim still open, into the bank or cash it landed in. */
	async openClaimPaid(t: TransferView): Promise<void> {
		const popup = this.modals.open(ClaimPaidPopup, { centered: true, windowClass: 'theme-modal' });
		void (popup.componentInstance as ClaimPaidPopup).start(t);
		await this.claimMoved(await popup.result.catch(() => null), 'tr_claim_done_paid');
	}

	/** "Write off the rest": what the carrier will not pay goes to Transit loss, today, with why. */
	async writeOffClaim(t: TransferView, openINR: number): Promise<void> {
		const done = await askReason(this.modals, {
			title: 'tr_claim_write_off',
			body: t.crossGstin ? 'tr_claim_write_off_body_branch' : 'tr_claim_write_off_body',
			params: { open: this.rupees(openINR) },
			label: 'cn_why_logged',
			confirm: 'tr_claim_write_off',
			confirmClass: 'btn-danger',
			act: (reason) => this.inWords(this.gateway.claimWriteOff(t.id, { reason, version: t.version })),
		});
		await this.claimMoved(done, 'tr_claim_done_written_off');
	}

	/** Undoes one step on the claim: its entry is turned round today and its amount is open again. */
	async undoClaim(t: TransferView, entry: CarrierClaimEntry): Promise<void> {
		const done = await askReason(this.modals, {
			title: `tr_claim_undo_${entry.kind}`,
			body: 'tr_claim_undo_body',
			params: { entry: entry.voucherNumber, amount: this.rupees(entry.amountINR) },
			label: 'cn_why_logged',
			confirm: 'undo_this',
			act: (reason) => this.inWords(this.gateway.claimUndo(t.id, entry.id, { reason, version: t.version })),
		});
		await this.claimMoved(done, 'tr_claim_done_undone');
	}

	/** A refusal in the transfer screens' own words, as the reason pop-up shows it. */
	private inWords(answer: Observable<StockTransfer>): Promise<StockTransfer> {
		return firstValueFrom(answer).catch((error: unknown) => {
			const problem = transferProblem(error, this.transloco);
			throw { error: { message: this.transloco.translate(problem.key, problem.params) } };
		});
	}

	private async claimMoved(done: unknown, words: string): Promise<void> {
		if (!done) return;
		this.notifier.showSuccess(this.transloco.translate(words));
		await this.queries.invalidateQueries({ queryKey: TRANSFER_KEYS.all });
	}

	/** B7-ED5 Transfer back: a new transfer the other way, opened at its stock-out checklist as Send stock does. */
	async openBack(t: TransferView): Promise<void> {
		const popup = this.modals.open(TransferBackPopup, { centered: true, size: 'lg' });
		(popup.componentInstance as TransferBackPopup).start(t);
		const sent = (await popup.result.catch(() => null)) as StockTransfer | null;
		if (!sent) return;
		await this.queries.invalidateQueries({ queryKey: TRANSFER_KEYS.all });
		await this.router.navigate(['/transfers', sent.id]);
	}

	/** B7-ED5: what moved for a transfer turned round: left and came back the same day, or on a later one. */
	undoneStock(
		t: TransferView,
		undo: NonNullable<TransferView['undo']>,
	): { key: string; params: Record<string, string | number> } {
		const left = t.timeline.find((s) => s.status === 'in_transit')?.at ?? t.updatedAt;
		const on = undo.on;
		const same = shortDate(left) === shortDate(on);
		return {
			key: same ? 'tr_effect_stock_undone_same' : 'tr_effect_stock_undone',
			params: { from: t.fromName, left: shortDate(left), on: shortDate(on), pieces: t.pieces },
		};
	}

	async print(t: TransferView): Promise<void> {
		try {
			openPdf(await firstValueFrom(this.gateway.print(t.id)));
		} catch (error) {
			this.problem.set(transferProblem(error, this.transloco));
		}
	}
}
