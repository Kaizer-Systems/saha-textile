import { Component, computed, inject, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { injectQuery, keepPreviousData } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import { refusalCode } from '@core/accounts/books-refusal';
import { dateRefusal } from '@core/date-rules/date-refusal';
import { dateText } from '@core/date-rules/date-text';
import { DETAIL_CHANGES_KEY, DetailChangesGateway } from '@core/details/detail-changes.gateway';
import { apiIssueParams, shortDate } from '@core/purchasing/purchasing-format';
import { NotificationService } from '@data-access/services/notification.service';
import { DateBox } from '@shared/ui/date-box/date-box';
import { ReadFailed } from '@shared/ui/read-failed/read-failed';

import { askedAbout, type DetailAsked, type DetailQuestion, paperLink } from './detail-question';

import type {
	DateFieldId,
	DetailChange,
	DetailChangeView,
	DetailOpenWork,
	DetailPaper,
	DetailSubject,
	DetailSubjectKind,
} from '@saha-textile/contracts';

/** What the window closes with: the record as saved, or a refusal that is the form's to say. */
export interface DetailAnswered<Saved> {
	saved?: Saved;
	change?: DetailChange;
	error?: unknown;
}

/** The day a detail changed on, as the date rules name it. */
const DAY: Readonly<Record<DetailSubjectKind, DateFieldId>> = {
	company: 'company.detailsFrom',
	registration: 'company.detailsFrom',
	location: 'location.detailsFrom',
	business: 'business.detailsFrom',
	supplier: 'business.detailsFrom',
	employee: 'employee.detailsFrom',
};
/** What carries the new detail from now on, by whose it is. */
const LIVE: Readonly<Record<DetailSubjectKind, string>> = {
	company: 'chg_live',
	registration: 'chg_new_papers',
	location: 'chg_live',
	business: 'chg_new_papers',
	supplier: 'chg_new_papers',
	employee: 'chg_payslips',
};
/** What else has to be told a person's new name; the admin reaches none of them. */
const REMINDERS = ['chg_remind_pf', 'chg_remind_esi', 'chg_remind_pan', 'chg_remind_bank'];
const GST_PORTAL = 'https://www.gst.gov.in';

/** The refusals of the answer itself, each with words of its own. */
export const ANSWER_REFUSALS: readonly string[] = [
	'detail_admin_needed',
	'detail_change_needed',
	'detail_day_before_last',
	'detail_not_yours',
	'detail_paper_handed_out',
	'detail_reason_needed',
];

const NOTHING_ASKED: DetailAsked = { lines: [], words: 'name', title: 'name' };
/** Until the API has answered: nothing is known of any paper, nor of today. */
const NOTHING_READ: DetailChangeView = {
	issued: 0,
	since: 0,
	open: 0,
	work: [],
	sent: [],
	heldSince: null,
	principalPlace: false,
	administrator: false,
	today: '',
};

/**
 * The one window of a changed name, GSTIN or address that papers carry ("When a detail changes", approved 31 Dec 2026):
 * did it change on a day, or was it typed wrong? It says what happens to the papers already issued, to what isn't issued
 * yet and to everything after, and lets the person tick the open work of a business or a supplier. The form's own save
 * runs with the answer; a refused answer leaves the window open with everything typed.
 */
@Component({
	selector: 'app-detail-change-popup',
	imports: [TranslocoModule, FormsModule, RouterLink, DateBox, ReadFailed],
	templateUrl: './detail-change-popup.html',
})
export class DetailChangePopup {
	readonly active = inject(NgbActiveModal);
	private readonly gateway = inject(DetailChangesGateway);
	private readonly transloco = inject(TranslocoService);
	private readonly notifier = inject(NotificationService);

	private saving: (change: DetailChange) => Promise<unknown> = () => Promise.resolve();
	readonly question = signal<DetailQuestion | null>(null);
	readonly kind = signal<DetailChange['kind']>('day');
	readonly on = signal('');
	readonly reason = signal('');
	readonly busy = signal(false);
	private readonly dayBox = viewChild<DateBox>('dayBox');

	readonly who = computed(() => this.question()?.subject.kind ?? 'company');
	readonly asked = computed(() => {
		const question = this.question();
		return question ? askedAbout(question) : NOTHING_ASKED;
	});
	readonly dayField = computed(() => DAY[this.who()]);
	readonly liveRow = computed(() => LIVE[this.who()]);
	readonly moved = computed(() => this.asked().words === 'address');

	start<Saved>(question: DetailQuestion, save: (change: DetailChange) => Promise<Saved>): void {
		this.question.set(question);
		this.saving = save;
	}

	/** What the change would do, read again with each day picked. */
	readonly view = injectQuery(() => {
		const question = this.question();
		const on = this.kind() === 'day' && this.on() ? this.on() : undefined;
		const { stateCode } = question ?? {};
		return {
			queryKey: [...DETAIL_CHANGES_KEY, question?.subject, on ?? '', stateCode ?? ''],
			queryFn: () => firstValueFrom(this.gateway.view((question as DetailQuestion).subject, { on, stateCode })),
			enabled: !!question,
			placeholderData: keepPreviousData,
			gcTime: 0,
		};
	});
	private readonly facts = computed(() => this.view.data() ?? NOTHING_READ);

	readonly pastDay = computed(() => this.kind() === 'day' && !!this.on() && this.on() < this.facts().today);
	readonly laterDay = computed(() => this.kind() === 'day' && !!this.facts().today && this.on() > this.facts().today);
	/** Papers from that day on already carry the old one: how many, in the amber box. */
	readonly since = computed(() => (this.pastDay() ? this.facts().since : 0));
	/** Issued papers say the wrong thing, or a day before some of them: an Administrator only, and with a reason. */
	readonly reachesIssued = computed(() => (this.kind() === 'slip' ? this.facts().issued > 0 : this.since() > 0));
	readonly stopped = computed(() => this.reachesIssued() && !this.facts().administrator);

	/* ------------------------------------------------------------------ the sentences */

	readonly number = (n: number): string => n.toLocaleString('en-IN');
	readonly day = (on: string): string => shortDate(on);
	/** One paper, or several: the amber box names how many and from which day. */
	readonly pastWords = computed(() => {
		const params = { n: this.number(this.since()), day: this.day(this.on()) };
		return { key: this.since() === 1 ? 'chg_past_issued_one' : `chg_past_issued_${this.asked().words}`, params };
	});
	readonly openWords = computed(() => {
		const { words } = this.asked();
		if (this.parties()) return this.work().length ? this.chooseWords() : '';
		if (this.kind() === 'slip') return `chg_open_right_${words}`;
		return this.laterDay() ? `chg_open_later_${words}` : `chg_open_new_${words}`;
	});
	private readonly chooseWords = computed(() => {
		const { words } = this.asked();
		if (this.who() === 'supplier' && this.kind() === 'slip' && words === 'gstin') return 'chg_choose_papers_gstin';
		const one = words === 'both' || words === 'details' ? 'many' : 'one';
		return `chg_choose_${this.who() === 'business' ? 'orders' : 'papers'}_${one}`;
	});
	readonly liveWords = computed(() => {
		const { words } = this.asked();
		if (this.kind() === 'slip') return `chg_live_right_${words}`;
		return this.laterDay() ? `chg_live_later_${words}` : `chg_live_new_${words}`;
	});
	/** What the person has to do elsewhere: our own name on the legal pages, and the change on the GST portal. */
	readonly legalPages = computed(() => this.who() === 'company' && this.asked().title !== 'pan');
	readonly portal = computed(() => {
		const ours = this.who() === 'company' || this.who() === 'registration';
		const placed = this.who() === 'location' && this.asked().words !== 'name' && !!this.question()?.is.registration;
		return this.kind() === 'day' && (ours || placed) ? GST_PORTAL : null;
	});
	readonly reminders = computed(() => (this.who() === 'employee' ? REMINDERS : []));

	/* ------------------------------------------------------------------ the open work, with ticks */

	/** A business's and a supplier's open work changes only where it is ticked; for ours the paper's own day decides. */
	readonly parties = computed(() => this.who() === 'business' || this.who() === 'supplier');
	readonly work = computed(() => this.facts().work);
	readonly sent = computed(() => this.facts().sent);
	/** Ticked by hand; until then a typing mistake is put right everywhere, and a change on a day nowhere. */
	private readonly picked = signal<ReadonlySet<string> | null>(null);
	readonly ticked = computed(
		() => this.picked() ?? new Set(this.kind() === 'slip' ? this.work().map(({ id }) => id) : []),
	);
	readonly again = signal<ReadonlySet<string>>(new Set());
	readonly allTicked = computed(() => this.work().every(({ id }) => this.ticked().has(id)));
	readonly someTicked = computed(() => !this.allTicked() && this.work().some(({ id }) => this.ticked().has(id)));

	tick(id: string, on: boolean): void {
		this.picked.set(withOne(this.ticked(), id, on));
	}
	tickAll(on: boolean): void {
		this.picked.set(new Set(on ? this.work().map(({ id }) => id) : []));
	}
	sendAgain(id: string, on: boolean): void {
		this.again.set(withOne(this.again(), id, on));
	}
	/** A draft has no number yet; a numbered order of ours that waits says that it wasn't sent. */
	paperWords({ kind, number }: DetailOpenWork): string {
		const paper = this.transloco.translate(
			kind === 'purchaseReturn' ? 'docf_doc_purchaseReturnNote' : 'docf_doc_purchaseOrder',
		);
		return number ? this.transloco.translate('chg_not_sent', { paper }) : paper;
	}

	/* ------------------------------------------------------------------ "See the papers" */

	readonly listed = signal(false);
	private readonly pages = signal(1);
	readonly papers = injectQuery(() => {
		const { subject } = this.question() ?? {};
		const pages = this.pages();
		return {
			queryKey: [...DETAIL_CHANGES_KEY, subject, 'papers', pages],
			queryFn: async () => {
				const items: DetailPaper[] = [];
				let more = false;
				for (let page = 1; page <= pages; page += 1) {
					const read = await firstValueFrom(this.gateway.papers(subject as DetailSubject, page));
					items.push(...read.items);
					({ more } = read);
				}
				return { items, more };
			},
			enabled: !!subject && this.listed(),
			placeholderData: keepPreviousData,
			gcTime: 0,
		};
	});
	/** Papers nobody has yet take the right text unless their tick is taken off; only once the list was looked at. */
	private readonly left = signal<ReadonlySet<string>>(new Set());
	private readonly listedPapers = computed(() => this.papers.data()?.items ?? []);
	more(): void {
		this.pages.update((pages) => pages + 1);
	}
	putsRight({ key, can }: DetailPaper): boolean {
		return can === 'put_right' && !this.left().has(String(key));
	}
	putRight({ key }: DetailPaper, on: boolean): void {
		this.left.set(withOne(this.left(), String(key), !on));
	}
	readonly linkOf = paperLink;
	kindWords({ paper, can }: DetailPaper): string {
		const name = this.transloco.translate(`docf_doc_${paper}`);
		return can === 'cancel' ? this.transloco.translate('chg_paper_einvoice', { paper: name }) : name;
	}
	canWords({ can }: DetailPaper): string {
		if (can === 'cancel') return 'chg_can_cancel';
		return can === 'put_right' ? `chg_not_handed_${this.asked().words}` : 'chg_stays_issued';
	}
	/** "1 Jan, 2:20 pm": its last day is never more than a day away. */
	readonly till = (moment: string): string => dateText(moment).replace(/\s\d{4}(?=,)/, '');

	/* ------------------------------------------------------------------ Save */

	readonly ready = computed(() => {
		if (this.busy() || !this.view.isSuccess() || this.view.isPlaceholderData() || this.stopped()) return false;
		if (this.kind() === 'day' && (!this.on() || this.dayBox()?.invalid())) return false;
		return !this.reachesIssued() || !!this.reason().trim();
	});

	private answer(): DetailChange {
		const slip = this.kind() === 'slip';
		const ticked = this.ticked();
		const work = this.work();
		return {
			kind: this.kind(),
			on: slip ? null : this.on(),
			reason: this.reachesIssued() ? this.reason().trim() : '',
			take: work.filter(({ id }) => ticked.has(id)).map(({ id }) => id),
			leave: work.filter(({ id, kind }) => kind !== 'order' && !ticked.has(id)).map(({ id }) => id),
			putRight: slip ? this.listedPapers().flatMap((one) => (this.putsRight(one) ? [String(one.key)] : [])) : [],
			sendAgain: this.sent().flatMap(({ id }) => (this.again().has(id) ? [id] : [])),
		};
	}

	async save(): Promise<void> {
		if (!this.ready()) return;
		this.busy.set(true);
		const change = this.answer();
		try {
			const saved = await this.saving(change);
			this.active.close({ saved, change } satisfies DetailAnswered<unknown>);
		} catch (error) {
			const said = this.refused(error);
			// The form's own refusals (a copy that moved on, a field) are said by the form, with what was typed.
			if (said) {
				this.notifier.showError(said);
				void this.view.refetch();
			} else this.active.close({ error } satisfies DetailAnswered<unknown>);
		} finally {
			this.busy.set(false);
		}
	}

	/** The words of a refused answer; null for a refusal of anything else. */
	private refused(error: unknown): string | null {
		const { since, field } = apiIssueParams(error);
		if (field === this.dayField())
			return dateRefusal(error, (key, params) => this.transloco.translate(key, params));
		const code = refusalCode(error);
		if (!ANSWER_REFUSALS.includes(code)) return null;
		if (code === 'detail_paper_handed_out') void this.papers.refetch();
		return this.transloco.translate(`chg_problem_${code}`, { since: since ? this.day(String(since)) : '' });
	}
}

const withOne = (held: ReadonlySet<string>, id: string, on: boolean): ReadonlySet<string> => {
	const next = new Set(held);
	if (on) next.add(id);
	else next.delete(id);
	return next;
};
