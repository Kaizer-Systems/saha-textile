import { Component, computed, inject, input, output } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbDropdownModule } from '@ng-bootstrap/ng-bootstrap';
import { Select2, type Select2Option } from 'ng-select2-component';

import {
	COMMISSION_BAND_FIELDS,
	COMMISSION_BAND_UNITS,
	COMMISSION_NODE_MENU,
	PAY_DAY_CHOICES,
	commissionFieldGroup,
	commissionFieldKey,
	newBand,
	newCondition,
	newGroup,
	newNode,
	newResult,
	type CommissionNodeKind,
	type CommissionResultKind,
} from '@core/commission/blocks';
import { NumberDirective } from '@shared/directives/numbers-only.directive';

import { CrbGroup, NO_CRB_LISTS, type CrbLists } from './crb-group';

import type {
	CommissionBand,
	CommissionBandsNode,
	CommissionIfNode,
	CommissionNode,
	CommissionPayWhen,
	CommissionResult,
	CommissionResultNode,
} from '@saha-textile/contracts';

/** "Any other number of days" in the Paid list. */
const OTHER_DAYS = 'days';

/**
 * One block of the commission rule builder and everything inside it (picture c1): an empty slot with "Add a block
 * inside", an "If … otherwise" decision, "Choose by value" bands (the slabs), or a result: a percentage of the line's
 * taxable value, a rupee amount per line or per piece, or nothing; a result that earns says when it is paid (in the
 * month of the sale, or after 30, 60, 90 or any number of days). The blocks are the shared rule builder's (decision
 * S1) and wear its `srb-` classes. Edits are emitted upward as a new block; nothing here keeps state.
 */
@Component({
	selector: 'app-crb-node',
	templateUrl: './crb-node.html',
	imports: [FormsModule, NgbDropdownModule, NumberDirective, Select2, TranslocoModule, CrbGroup],
})
export class CrbNode {
	private readonly transloco = inject(TranslocoService);

	readonly node = input.required<CommissionNode | null>();
	readonly readOnly = input(false);
	readonly errorIds = input<ReadonlySet<string>>(new Set());
	readonly lists = input<CrbLists>(NO_CRB_LISTS);
	/** The id the checks use for this slot when it is empty (an If's id, a band's id, a step's id). */
	readonly slotId = input('');
	readonly nodeChange = output<CommissionNode | null>();

	/** The language's words, so the lists read again when the language changes. */
	private readonly words = toSignal(this.transloco.selectTranslation(), { initialValue: {} });
	readonly menu = COMMISSION_NODE_MENU;
	readonly kindOptions = computed<Select2Option[]>(() => {
		this.words();
		return (['percent', 'amount', 'nothing'] as const).map((kind) => ({
			value: kind,
			label: this.transloco.translate(`scm_result_${kind}`),
		}));
	});
	readonly perOptions = computed<Select2Option[]>(() => {
		this.words();
		return (['line', 'piece'] as const).map((per) => ({
			value: per,
			label: this.transloco.translate(`scm_per_${per}`),
		}));
	});
	readonly bandFieldOptions = computed<Select2Option[]>(() => {
		this.words();
		return COMMISSION_BAND_FIELDS.map((field) => ({
			value: field,
			label: `${this.transloco.translate(`scm_fg_${commissionFieldGroup(field)}`)} › ${this.transloco.translate(commissionFieldKey(field))} (${COMMISSION_BAND_UNITS[field]})`,
		}));
	});
	readonly joinOptions = computed<Select2Option[]>(() => {
		this.words();
		return [
			{ value: 'all', label: this.transloco.translate('ship_join_all') },
			{ value: 'any', label: this.transloco.translate('ship_join_any') },
		];
	});
	/** The Paid list as a band's row shows it ("after 60 days") and as a result's line does ("paid 60 days after the sale"). */
	readonly payShort = computed(() => this.payOptions(true));
	readonly payLong = computed(() => this.payOptions(false));

	/** The Paid list: in the sale's month, after 30, 60 or 90 days, or after a number of days that is typed. */
	private payOptions(short: boolean): Select2Option[] {
		this.words();
		const t = (key: string, params?: Record<string, string>) => this.transloco.translate(key, params);
		return [
			{ value: 'saleMonth', label: t(short ? 'scm_pay_sale_month_short' : 'scm_pay_sale_month') },
			...PAY_DAY_CHOICES.map((days) => ({
				value: String(days),
				label: t(short ? 'scm_pay_after_days_short' : 'scm_pay_after_days', { days: String(days) }),
			})),
			{ value: OTHER_DAYS, label: t('scm_pay_after_other') },
		];
	}

	/** What the Paid list shows for a result's pay rule: one of its fixed choices, or "after … days" with a box. */
	payChoice(pay: CommissionPayWhen): string {
		if (pay.after === 'saleMonth') return 'saleMonth';
		return pay.days !== null && PAY_DAY_CHOICES.includes(pay.days) ? String(pay.days) : OTHER_DAYS;
	}

	payOf(choice: string, current: CommissionPayWhen): CommissionPayWhen {
		if (choice === 'saleMonth') return { after: 'saleMonth' };
		if (choice === OTHER_DAYS)
			return {
				after: 'days',
				days: current.after === 'days' && !PAY_DAY_CHOICES.includes(current.days ?? 0) ? current.days : null,
			};
		return { after: 'days', days: Number(choice) };
	}

	add(kind: CommissionNodeKind): void {
		this.nodeChange.emit(newNode(kind));
	}

	remove(): void {
		this.nodeChange.emit(null);
	}

	asIf(node: CommissionNode): CommissionIfNode {
		return node as CommissionIfNode;
	}

	asBands(node: CommissionNode): CommissionBandsNode {
		return node as CommissionBandsNode;
	}

	asResult(node: CommissionNode): CommissionResultNode {
		return node as CommissionResultNode;
	}

	patchIf(node: CommissionIfNode, change: Partial<CommissionIfNode>): void {
		this.nodeChange.emit({ ...node, ...change });
	}

	addCondition(node: CommissionIfNode): void {
		this.patchIf(node, { when: { ...node.when, items: [...node.when.items, newCondition()] } });
	}

	addGroup(node: CommissionIfNode): void {
		const join = node.when.join === 'all' ? 'any' : 'all';
		this.patchIf(node, { when: { ...node.when, items: [...node.when.items, newGroup(join)] } });
	}

	setJoin(node: CommissionIfNode, join: 'all' | 'any'): void {
		this.patchIf(node, { when: { ...node.when, join } });
	}

	patchBands(node: CommissionBandsNode, change: Partial<CommissionBandsNode>): void {
		this.nodeChange.emit({ ...node, ...change });
	}

	patchBand(node: CommissionBandsNode, index: number, change: Partial<CommissionBand>): void {
		this.patchBands(node, { bands: node.bands.map((band, i) => (i === index ? { ...band, ...change } : band)) });
	}

	/** A new band starts where the last one ends. */
	addBand(node: CommissionBandsNode): void {
		const last = node.bands[node.bands.length - 1];
		this.patchBands(node, { bands: [...node.bands, newBand(last?.to ?? null)] });
	}

	removeBand(node: CommissionBandsNode, index: number): void {
		this.patchBands(node, { bands: node.bands.filter((_, i) => i !== index) });
	}

	bandUnit(node: CommissionBandsNode): string {
		return node.field ? COMMISSION_BAND_UNITS[node.field] : '#';
	}

	/** A band whose result is a plain percentage shows just its rate and when it is paid in its row (picture c1). */
	rateOf(node: CommissionNode | null): Extract<CommissionResult, { kind: 'percent' }> | null {
		return node?.kind === 'result' && node.result.kind === 'percent' ? node.result : null;
	}

	setBandRate(
		node: CommissionBandsNode,
		index: number,
		change: Partial<Extract<CommissionResult, { kind: 'percent' }>>,
	): void {
		const band = node.bands[index];
		const rate = this.rateOf(band?.then ?? null);
		if (!band || band.then?.kind !== 'result' || !rate) return;
		this.patchBand(node, index, { then: { ...band.then, result: { ...rate, ...change } } });
	}

	numberOrNull(value: unknown): number | null {
		const n = Number(value);
		return value === '' || value === null || !Number.isFinite(n) ? null : n;
	}

	/** Whole days only, 1 or more. */
	daysOrNull(value: unknown): number | null {
		const n = this.numberOrNull(value);
		return n === null || n < 1 ? null : Math.floor(n);
	}

	setKind(node: CommissionResultNode, kind: CommissionResultKind): void {
		if (kind === node.result.kind) return;
		// A result keeps when it is paid as its kind changes between a percentage and an amount.
		const next = newResult(kind);
		const pay = 'pay' in node.result ? node.result.pay : null;
		this.nodeChange.emit({ ...node, result: pay && 'pay' in next ? { ...next, pay } : next });
	}

	patchResult(node: CommissionResultNode, change: Record<string, unknown>): void {
		this.nodeChange.emit({ ...node, result: { ...node.result, ...change } as CommissionResult });
	}

	payOfResult(result: CommissionResult): CommissionPayWhen | null {
		return 'pay' in result ? result.pay : null;
	}

	asAny(value: unknown): Record<string, unknown> {
		return value as Record<string, unknown>;
	}
}
