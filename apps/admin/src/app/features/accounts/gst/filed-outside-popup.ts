import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbActiveModal, type NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import { GST_KEYS, GstReturnsGateway } from '@core/accounts/gst-returns.gateway';
import { NotificationService } from '@data-access/services/notification.service';

import { gstProblemWords } from './gst-returns-page';
import { signedPaise } from './typed-amount';

import type { GstFiledFigures, GstReturnDraft, GstTaxHeads } from '@saha-textile/contracts';

type Head = keyof GstTaxHeads;
type Filed<T extends GstFiledFigures['returnType']> = Extract<GstFiledFigures, { returnType: T }>;

/** A figure of the filed return typed by head: its key, its words, and the heads it can have. */
interface FiledRow {
	key: string;
	words: string;
	heads: readonly Head[];
}
const HEADS: readonly Head[] = ['igst', 'cgst', 'sgst'];
const row = (key: string, words: string, heads = HEADS): FiledRow => ({ key, words, heads });

/** What each return's form holds: its value (turnover or taxable value) and its tax by head, in the return's own order. */
const FORMS: Record<GstFiledFigures['returnType'], { value: string; rows: readonly FiledRow[] }> = {
	'GSTR-1': { value: 'gst_outside_value_gstr1', rows: [row('tax', 'gst_outside_tax')] },
	'GSTR-3B': {
		value: 'gst_outside_value_3b',
		rows: [
			row('outputTax', 'gst_outside_output'),
			row('reverseCharge', 'gstr3b_table_31d'),
			row('credit', 'gst_outside_credit'),
			row('reversedForGood', 'gstr3b_table_4B1'),
			row('reversedMayReturn', 'gstr3b_table_4B2'),
			row('reclaimed', 'gstr3b_table_4D1'),
			row('interest', 'gstr3b_table_51'),
			row('cash', 'gst_outside_cash'),
			row('carried', 'gst_outside_carried'),
		],
	},
	'CMP-08': {
		value: 'gst_outside_value_cmp',
		rows: [
			row('tax', 'gst_outside_cmp_tax', ['cgst', 'sgst']),
			row('reverseCharge', 'gst_outside_cmp_reverse_charge'),
		],
	},
};

/** The pop-up, large enough for a tax row's three heads side by side. */
export function openFiledOutside(modals: NgbModal, draft: GstReturnDraft, monthName: string): void {
	const popup = modals.open(FiledOutsidePopup, { centered: true, size: 'lg', scrollable: true });
	(popup.componentInstance as FiledOutsidePopup).start(draft, monthName);
}

const typed = (paise: number): string => (paise ? `${paise / 100}` : '');

/**
 * A return filed outside the app (on the portal's own forms, by another program): its figures as filed, typed from it,
 * so the next return starts from the credit it left. The server checks that they add up, and keeps them as the period's
 * approved return, which is then marked filed with its ARN. Figures left empty are nil.
 */
@Component({
	selector: 'app-filed-outside-popup',
	imports: [TranslocoModule, FormsModule],
	templateUrl: './filed-outside-popup.html',
})
export class FiledOutsidePopup {
	readonly modal = inject(NgbActiveModal);
	private readonly gateway = inject(GstReturnsGateway);
	private readonly transloco = inject(TranslocoService);
	private readonly notifier = inject(NotificationService);
	private readonly queries = inject(QueryClient);

	readonly about = signal<(GstReturnDraft & { returnType: GstFiledFigures['returnType'] }) | null>(null);
	readonly monthName = signal('');
	readonly value = signal('');
	/** What was typed, by `<row>.<head>`. */
	readonly figures = signal<Record<string, string>>({});
	readonly busy = signal(false);
	readonly form = computed(() => FORMS[this.about()?.returnType ?? 'GSTR-3B']);
	/** Nothing but a GSTR-1's own totals goes below nil. */
	readonly belowNil = computed(
		() =>
			this.about()?.returnType !== 'GSTR-1' &&
			[this.value(), ...Object.values(this.figures())].some((one) => signedPaise(one) < 0),
	);

	/** Opens on what was recorded before, or empty. */
	start(draft: GstReturnDraft, monthName: string): void {
		this.about.set(draft as GstReturnDraft & { returnType: GstFiledFigures['returnType'] });
		this.monthName.set(monthName);
		const was = draft.filedOutside;
		if (!was) return;
		this.value.set(typed(was.returnType === 'CMP-08' ? was.turnover : was.taxable));
		const by = (
			was.returnType === 'CMP-08'
				? { tax: { cgst: was.cgst, sgst: was.sgst }, reverseCharge: was.reverseCharge }
				: was
		) as Partial<Record<string, Partial<GstTaxHeads>>>;
		this.figures.set(
			Object.fromEntries(
				this.form().rows.flatMap(({ key, heads }) =>
					heads.map((head) => [`${key}.${head}`, typed(by[key]?.[head] ?? 0)]),
				),
			),
		);
	}

	typeFigure(key: string, value: unknown): void {
		this.figures.set({ ...this.figures(), [key]: String(value ?? '') });
	}

	private heads(key: string): GstTaxHeads {
		const of = (head: Head) => signedPaise(this.figures()[`${key}.${head}`] ?? '');
		return { igst: of('igst'), cgst: of('cgst'), sgst: of('sgst') };
	}

	private filed(returnType: GstFiledFigures['returnType']): GstFiledFigures {
		const value = signedPaise(this.value());
		if (returnType === 'GSTR-1') return { returnType, taxable: value, tax: this.heads('tax') };
		if (returnType === 'CMP-08') {
			const { cgst, sgst } = this.heads('tax');
			return { returnType, turnover: value, cgst, sgst, reverseCharge: this.heads('reverseCharge') };
		}
		const three: Omit<Filed<'GSTR-3B'>, 'returnType' | 'taxable'> = {
			outputTax: this.heads('outputTax'),
			reverseCharge: this.heads('reverseCharge'),
			credit: this.heads('credit'),
			reversedForGood: this.heads('reversedForGood'),
			reversedMayReturn: this.heads('reversedMayReturn'),
			reclaimed: this.heads('reclaimed'),
			interest: this.heads('interest'),
			cash: this.heads('cash'),
			carried: this.heads('carried'),
		};
		return { returnType, taxable: value, ...three };
	}

	async save(): Promise<void> {
		const about = this.about();
		if (!about) return;
		this.busy.set(true);
		try {
			await firstValueFrom(
				this.gateway.filedOutside({
					gstRegistrationId: about.gstRegistrationId,
					month: about.month,
					filed: this.filed(about.returnType),
				}),
			);
			await this.queries.invalidateQueries({ queryKey: GST_KEYS.all });
			// Closed with its answer first: a success message dismisses every open pop-up.
			this.modal.close(true);
			this.notifier.showSuccess(this.transloco.translate('gst_outside_saved'));
		} catch (error) {
			this.notifier.showError(gstProblemWords(error, this.transloco));
		} finally {
			this.busy.set(false);
		}
	}
}
