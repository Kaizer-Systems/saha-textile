import { HttpErrorResponse } from '@angular/common/http';
import { Component, DestroyRef, computed, effect, inject, input, signal, untracked, viewChild } from '@angular/core';
import { DomSanitizer, type SafeHtml } from '@angular/platform-browser';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { QueryClient, injectQuery } from '@tanstack/angular-query-experimental';
import { Select2 } from 'ng-select2-component';
import { Editor, NgxEditorModule, type Toolbar, toHTML } from 'ngx-editor';
import { type Subscription, firstValueFrom } from 'rxjs';

import { type RefusalWords } from '@core/accounts/books-refusal';
import { MAILBOXES_PAGES, pageRefusal } from '@core/accounts/page-refusals';
import { INBOX_KEY, MailboxGateway } from '@core/mailboxes/mailbox.gateway';
import { NotificationService } from '@data-access/services/notification.service';
import { RangeBox, type RangeDays } from '@shared/ui/range-box/range-box';
import { translatedOptions } from '@shared/ui/select/translated-options';
import { MadeFrom } from '@shared/util/made-from';
import { revealOpened } from '@shared/utils/reveal-opened';

import { EDITOR_TOOLBAR, frameDocument } from './inbox-drafts';
import {
	type FilterForm,
	dayEnd,
	dayStart,
	emptyFilterForm,
	filterActions,
	filterForm,
	filterMatch,
	filterWrite,
	firstDay,
	lastDay,
} from './mailbox-settings-form';

import type { InboxLabel, MailboxFilter, MailboxVacation } from '@saha-textile/contracts';

const statusOf = (error: unknown): number => (error instanceof HttpErrorResponse ? error.status : 0);

/** What the form itself finds wrong, as the page shows a refusal. */
const found = (key: string): RefusalWords => ({ key, params: {} });

/**
 * A mailbox's Gmail settings (G1), inside the Inbox for people with the mailbox's Settings right:
 * filters, the vacation reply and the main address's signature, read live from Gmail. Built from
 * the theme's tabs, form fields, switches and checkboxes, the Inbox's frame for a signature with
 * pictures, and the compose box's editor for one without.
 */
@Component({
	selector: 'app-mailbox-settings',
	templateUrl: './mailbox-settings.html',
	styleUrls: ['./inbox.scss'],
	imports: [RangeBox, TranslocoModule, NgxEditorModule, Select2],
})
export class MailboxSettingsPanel {
	private readonly gateway = inject(MailboxGateway);
	private readonly queryClient = inject(QueryClient);
	private readonly notifier = inject(NotificationService);
	private readonly transloco = inject(TranslocoService);
	private readonly sanitizer = inject(DomSanitizer);

	readonly mailboxId = input.required<string>();
	readonly address = input.required<string>();
	readonly labels = input<readonly InboxLabel[]>([]);
	/** A filter started from the Inbox's search options (redesign R3): the form opens filled in. */
	readonly prefill = input<Partial<FilterForm> | null>(null);

	readonly tab = signal<'filters' | 'vacation' | 'signature'>('filters');
	readonly problem = signal<RefusalWords | null>(null);
	readonly busy = signal(false);
	readonly filterMatch = filterMatch;
	readonly firstDay = firstDay;
	readonly lastDay = lastDay;

	private readonly query = injectQuery(() => {
		const mailboxId = this.mailboxId();
		return {
			queryKey: [...INBOX_KEY, mailboxId, 'settings'],
			queryFn: () => firstValueFrom(this.gateway.mailboxSettings(mailboxId)),
			enabled: Boolean(mailboxId),
			retry: 1,
		};
	});
	readonly settings = computed(() => this.query.data() ?? null);
	readonly loading = computed(() => this.query.isPending());
	/** Why the settings could not be read: reconnect, no right, or Gmail not answering. */
	readonly failure = computed(() => {
		if (!this.query.isError() || this.query.data()) return null;
		return pageRefusal(this.query.error(), this.transloco, MAILBOXES_PAGES);
	});
	readonly userLabels = computed(() => this.labels().filter((label) => label.kind === 'label'));
	/** "Apply a label" as a theme dropdown (brief "Dropdowns, alerts and screen polish", dd-b2_ib_filter). */
	readonly labelOptions = translatedOptions(() => [
		{ value: '', key: 'inbox_filter_no_label' },
		...this.userLabels().map((label) => ({ value: label.id, label: label.name })),
	]);
	private readonly labelNames = computed(() => new Map(this.labels().map((label) => [label.id, label.name])));
	readonly domain = computed(() => this.address().split('@')[1] ?? '');

	// ── Filters ───────────────────────────────────────────────────────────────────

	readonly filterEdit = signal<FilterForm | null>(null);
	readonly filterToDelete = signal<MailboxFilter | null>(null);

	actionsOf(filter: MailboxFilter) {
		return filterActions(filter, (id) => this.labelNames().get(id) ?? null);
	}

	startFilter(filter: MailboxFilter | null) {
		this.problem.set(null);
		this.filterToDelete.set(null);
		this.filterEdit.set(filter ? filterForm(filter) : emptyFilterForm());
		// The form takes the list's place at the top of the tab: bring it into view, cursor in From (ib-off).
		revealOpened(document, 'inbox_filter_from');
	}

	editFilter<K extends keyof FilterForm>(field: K, value: FilterForm[K]) {
		const form = this.filterEdit();
		if (form) this.filterEdit.set({ ...form, [field]: value });
	}

	async saveFilter() {
		const form = this.filterEdit();
		const write = form ? filterWrite(form) : null;
		if (!write) {
			this.problem.set(found('inbox_filter_need'));
			return;
		}
		if (await this.run(() => firstValueFrom(this.gateway.addFilter(this.mailboxId(), write)))) {
			this.filterEdit.set(null);
		}
	}

	async deleteFilter(filter: MailboxFilter) {
		if (await this.run(() => firstValueFrom(this.gateway.deleteFilter(this.mailboxId(), filter.id)))) {
			this.filterToDelete.set(null);
		}
	}

	// ── Vacation reply ────────────────────────────────────────────────────────────

	/** The vacation reply being changed. It follows Gmail's while nothing was changed here; what was typed stays. */
	readonly vacation = signal<MailboxVacation | null>(null);
	/** The reply as the form read it, which its save names. */
	private readonly vacationFrom = new MadeFrom<MailboxVacation>();

	editVacation<K extends keyof MailboxVacation>(field: K, value: MailboxVacation[K]) {
		const vacation = this.vacation();
		if (vacation) this.vacation.set({ ...vacation, [field]: value });
	}

	private readonly replyDays = viewChild(RangeBox);

	/** A day that may stay: one the reply is on with. A reply that is off holds any, so then its boxes judge nothing. */
	keptDay(reply: MailboxVacation, field: 'startTime' | 'endTime'): string {
		const saved = this.settings()?.vacation;
		const kept = !reply.enabled ? reply : saved?.enabled ? saved : null;
		if (!kept) return '';
		return field === 'startTime' ? firstDay(kept.startTime) : lastDay(kept.endTime);
	}

	setDays({ from, to }: RangeDays) {
		this.editVacation('startTime', dayStart(from));
		this.editVacation('endTime', dayEnd(to));
	}

	async saveVacation() {
		const vacation = this.vacation();
		const asRead = this.vacationFrom.asRead;
		if (!vacation || !asRead) return;
		if (vacation.enabled && !vacation.message.trim()) {
			this.problem.set(found('inbox_vacation_need_message'));
			return;
		}
		if (this.replyDays()?.invalid()) return;
		if (vacation.startTime && vacation.endTime && vacation.endTime < vacation.startTime) {
			this.problem.set(found('inbox_vacation_end_before_start'));
			return;
		}
		const id = this.mailboxId();
		await this.run(async () => {
			const kept = await firstValueFrom(this.gateway.saveVacation(id, { ...vacation, asRead }));
			this.vacationFrom.saved({ id }, kept);
			// Something typed since stays, and the next save names the reply as Gmail keeps it now.
			if (this.vacation() === vacation) this.vacation.set(kept);
		});
	}

	// ── Signature ─────────────────────────────────────────────────────────────────

	readonly editor = signal<Editor | null>(null);
	readonly editorToolbar = EDITOR_TOOLBAR as Toolbar;
	private readonly signatureHtml = signal('');
	/** The signature as the editor read it, which its save names. */
	private readonly signatureFrom = new MadeFrom<string>();
	private editorWatch: Subscription | null = null;
	/** A signature with pictures, shown as it is in the Inbox's sandboxed frame. */
	readonly signaturePreview = computed<SafeHtml | null>(() => {
		const signature = this.settings()?.signature;
		return signature && !signature.editable && signature.html
			? this.sanitizer.bypassSecurityTrustHtml(frameDocument(signature.html, true))
			: null;
	});

	async saveSignature() {
		const id = this.mailboxId();
		const html = this.signatureHtml();
		const asRead = this.signatureFrom.asRead;
		if (asRead === null) return;
		await this.run(async () => {
			const kept = (await firstValueFrom(this.gateway.saveSignature(id, { html, asRead }))).html;
			this.signatureFrom.saved({ id }, kept);
			if (this.signatureHtml() === html) this.signatureHtml.set(kept);
		});
	}

	fitFrame(event: Event) {
		const frame = event.target as HTMLIFrameElement;
		const height = frame.contentDocument?.body?.offsetHeight;
		if (height) frame.style.height = `${height}px`;
	}

	constructor() {
		// A filter started from the Inbox's search options opens the Filters tab, filled in.
		effect(() => {
			const prefill = this.prefill();
			if (!prefill) return;
			untracked(() => {
				this.tab.set('filters');
				this.problem.set(null);
				this.filterEdit.set({ ...emptyFilterForm(), ...prefill });
			});
		});
		// The vacation reply as Gmail has it, each time the settings are read.
		effect(() => {
			const read = this.settings()?.vacation ?? null;
			const id = this.mailboxId();
			untracked(() => {
				const shown = this.vacation();
				if (read && shown && !this.vacationFrom.fillsWith({ id }, read, shown)) return;
				if (read) this.vacationFrom.saved({ id }, read);
				this.vacation.set(read);
			});
		});
		// The signature editor holds what Gmail has, each time the settings are read, until something is typed in it.
		effect(() => {
			const signature = this.settings()?.signature;
			const id = this.mailboxId();
			untracked(() => {
				if (!signature?.editable) {
					this.stopEditor();
					return;
				}
				const html = signature.html;
				if (this.editor() && !this.signatureFrom.fillsWith({ id }, html, this.signatureHtml())) return;
				this.stopEditor();
				this.signatureFrom.saved({ id }, html);
				const editor = new Editor();
				editor.setContent(html || '<p></p>');
				this.signatureHtml.set(html);
				this.editorWatch = editor.valueChanges.subscribe((doc) => this.signatureHtml.set(toHTML(doc)));
				this.editor.set(editor);
			});
		});
		inject(DestroyRef).onDestroy(() => this.stopEditor());
	}

	private stopEditor() {
		this.editorWatch?.unsubscribe();
		this.editorWatch = null;
		this.editor()?.destroy();
		this.editor.set(null);
	}

	/** One change at a time: says "Saved to Gmail" and reads the settings again, or says why not. */
	private async run(change: () => Promise<unknown>): Promise<boolean> {
		if (this.busy()) return false;
		this.busy.set(true);
		this.problem.set(null);
		try {
			await change();
		} catch (error) {
			this.problem.set(pageRefusal(error, this.transloco, MAILBOXES_PAGES, 'inbox_settings_failed'));
			if (statusOf(error) === 404) void this.query.refetch();
			return false;
		} finally {
			this.busy.set(false);
		}
		this.notifier.showSuccess(this.transloco.translate('inbox_settings_saved'));
		// Everything is read again, the mailbox list too: the compose box shows a new signature.
		await this.queryClient.invalidateQueries({ queryKey: INBOX_KEY });
		return true;
	}
}
