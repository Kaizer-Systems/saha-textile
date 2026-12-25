import { Component, computed, effect, inject, input, output, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { TranslocoModule } from '@jsverse/transloco';
import { firstValueFrom } from 'rxjs';

import { TdsGateway } from '@core/accounts/tds.gateway';
import { rupees } from '@features/accounts/ledger-helpers';
import { NumberDirective } from '@shared/directives/numbers-only.directive';

import type { TdsChoice, TdsOnPayment, TdsQuote } from '@saha-textile/contracts';

/** What the block hands its pop-up: the TDS to send, and what it comes to. */
export interface TdsPicked {
	key: string;
	baseINR: number;
	amountINR: number;
	/** The payment is the tenancy's last, for a section deducted once a year or when the tenancy ends. */
	tenancyEnds?: boolean;
}

/** What a ticked "Deduct TDS" waits for: a section and an amount, or the server's answer. */
export type TdsWait = 'pick' | 'answer';

/** The picked TDS as a payment sends it (the amount is the server's to work out); null when none is deducted. */
export function tdsWriteOf(picked: TdsPicked | null): TdsOnPayment | null {
	if (!picked) return null;
	return { key: picked.key, baseINR: picked.baseINR, ...(picked.tenancyEnds ? { tenancyEnds: true } : {}) };
}

/**
 * Brief 26 B2: "Deduct TDS" in a pay pop-up. The section and its rate come from the TDS sections rule set in force on
 * the payment's day; the server says whether this payment crosses a limit, the rate (20% without the payee's PAN) and
 * the TDS on the bill before GST. It also says when deducting is not required this year, when the company has no TAN
 * yet, and when a section deducted once a year takes nothing now; such a section offers "the tenancy's last payment".
 * Built from the pop-ups' own check box, select, input group and notes.
 */
@Component({
	selector: 'app-tds-deduct',
	imports: [NumberDirective, TranslocoModule, FormsModule],
	templateUrl: './tds-deduct.html',
})
export class TdsDeduct {
	private readonly gateway = inject(TdsGateway);

	readonly supplierId = input.required<string>();
	readonly day = input.required<string>();
	/** The bill before GST that this payment settles, offered as what TDS is worked on. */
	readonly base = input.required<number>();
	readonly picked = output<TdsPicked | null>();
	/**
	 * What a ticked box still waits for, null once the TDS is known: a section and an amount (`pick`), or the server's
	 * answer (`answer`: being asked, when what was picked is for an amount that has changed, or it could not say). A
	 * pop-up that waits for it never saves a payment without the TDS a person ticked.
	 */
	readonly asking = output<TdsWait | null>();

	readonly inr = (value: number) => rupees(Math.round(value * 100));
	readonly on = signal(false);
	readonly choices = signal<TdsChoice[]>([]);
	readonly key = signal('');
	readonly baseText = signal('');
	readonly quote = signal<TdsQuote | null>(null);
	readonly problem = signal(false);
	/** What the ticked box waits for, as `asking` says it: shown here, so every pop-up says the same. */
	readonly waits = signal<TdsWait | null>(null);
	/** The section chosen deducts once, in the year's last month or with the tenancy's last payment. */
	readonly onceAYear = computed(
		() => this.choices().find((choice) => choice.key === this.key())?.deductAt === 'year_or_tenancy_end',
	);
	readonly tenancyEnds = signal(false);
	/** A larger amount than this payment settles was typed: the year's earlier payments are being caught up. */
	readonly raised = computed(() => Number(this.baseText()) > this.base());

	/** The amount last offered; one typed by hand is never written over. */
	private offered = '';
	/** Counts the questions, so an answer that comes after a later question is dropped. */
	private question = 0;
	/** The same for the sections read, which a typed amount must not drop. */
	private reading = 0;
	/** The payee and the day the TDS was last worked out for. */
	private about = '';

	constructor() {
		// What the payment settles changed (another amount, other bills): while nobody typed the amount TDS is worked on,
		// the new one is offered in its place and the TDS is asked again.
		effect(() => {
			const base = String(this.base());
			untracked(() => {
				if (!this.on() || this.baseText() !== this.offered || base === this.offered) return;
				this.offer(base);
				void this.refresh(true);
			});
		});
		// Another day or another payee: the sections in force, the rate and what was paid this year can all differ, so the
		// TDS is asked again, and the payment waits for the answer.
		effect(() => {
			const about = `${this.supplierId()} ${this.day()}`;
			untracked(() => {
				const changed = about !== this.about;
				this.about = about;
				if (!changed || !this.on()) return;
				if (this.key()) this.wait('answer');
				void this.readChoices(true);
			});
		});
	}

	private wait(what: TdsWait | null): void {
		this.waits.set(what);
		this.asking.emit(what);
	}

	private offer(base: string): void {
		this.offered = base;
		this.baseText.set(base);
	}

	async toggle(on: boolean): Promise<void> {
		this.on.set(on);
		this.question += 1;
		this.wait(on ? 'pick' : null);
		this.quote.set(null);
		this.picked.emit(null);
		if (!on) return;
		this.offer(String(this.base()));
		await this.readChoices();
	}

	/** The sections in force on the payment's day; the one picked before still shows, so its TDS is asked again. */
	private async readChoices(keep = false): Promise<void> {
		const reading = ++this.reading;
		const held = this.key();
		try {
			const choices = await firstValueFrom(this.gateway.choices(this.day()));
			if (reading !== this.reading) return;
			this.choices.set(choices);
			this.problem.set(false);
			// A section that is not in force on that day is picked anew.
			if (!choices.some((choice) => choice.key === held)) this.key.set('');
		} catch {
			if (reading === this.reading) this.problem.set(true);
			return;
		}
		if (this.on() && held) void this.refresh(keep);
	}

	setKey(key: string): void {
		this.key.set(key);
		this.tenancyEnds.set(false);
		void this.refresh();
	}

	setTenancyEnds(ends: boolean): void {
		this.tenancyEnds.set(ends);
		void this.refresh();
	}

	setBase(text: string): void {
		this.baseText.set(text);
		void this.refresh();
	}

	/**
	 * Asks the server what this payment's TDS is; only a TDS that applies is handed to the pop-up. `keep`: the one
	 * picked before stays until the answer comes, so the pop-up's own amount does not jump back in between.
	 */
	async refresh(keep = false): Promise<void> {
		const question = ++this.question;
		const baseINR = Number(this.baseText());
		const ask = !!this.key() && baseINR > 0;
		this.wait(ask ? 'answer' : 'pick');
		if (!keep || !ask) {
			this.quote.set(null);
			this.picked.emit(null);
		}
		if (!ask) return;
		const tenancyEnds = this.onceAYear() && this.tenancyEnds();
		try {
			const quote = await firstValueFrom(
				this.gateway.quote({
					key: this.key(),
					baseINR,
					supplierId: this.supplierId(),
					day: this.day(),
					...(tenancyEnds ? { tenancyEnds: true } : {}),
				}),
			);
			if (question !== this.question) return;
			this.quote.set(quote);
			this.problem.set(false);
			this.picked.emit(
				quote.applies
					? {
							key: this.key(),
							baseINR,
							amountINR: quote.amountINR,
							...(tenancyEnds ? { tenancyEnds: true } : {}),
						}
					: null,
			);
		} catch {
			if (question !== this.question) return;
			this.problem.set(true);
			this.quote.set(null);
			this.picked.emit(null);
			return;
		}
		this.wait(null);
	}
}
