import { HttpErrorResponse } from '@angular/common/http';
import { type WritableSignal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { TranslocoService } from '@jsverse/transloco';
import { QueryClient } from '@tanstack/angular-query-experimental';
import { type Observable, of, Subject, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { refusedStep, said } from '@core/accounts/refused-screen.testing';
import { MailboxGateway } from '@core/mailboxes/mailbox.gateway';
import { NotificationService } from '@data-access/services/notification.service';

import { MailboxSettingsPanel } from './mailbox-settings';
import {
	dayEnd,
	dayStart,
	lastDay,
	emptyFilterForm,
	filterActions,
	filterForm,
	filterMatch,
	filterWrite,
	firstDay,
} from './mailbox-settings-form';

interface Result {
	data?: unknown;
	pending?: boolean;
	error?: unknown;
}
const state = vi.hoisted(() => ({
	result: null as WritableSignal<Result> | null,
	options: null as (() => { queryKey: unknown[]; queryFn: () => Promise<unknown>; enabled: boolean }) | null,
	refetch: vi.fn(),
}));
vi.mock('@tanstack/angular-query-experimental', async () => {
	const { signal: make } = await import('@angular/core');
	return {
		QueryClient: class {},
		injectQuery: (options: NonNullable<typeof state.options>) => {
			const result = make<Result>({});
			state.result = result;
			state.options = options;
			return {
				data: () => result().data,
				isPending: () => Boolean(result().pending),
				isError: () => Boolean(result().error),
				error: () => result().error ?? null,
				refetch: state.refetch,
			};
		},
	};
});

const filter = (id: string, fields: Record<string, unknown> = {}) => ({
	id,
	criteria: { from: '@courier.in' },
	addLabelIds: ['Label_1'],
	removeLabelIds: ['INBOX'],
	forwardTo: null,
	...fields,
});
const vacation = {
	enabled: false,
	subject: '',
	message: '',
	contactsOnly: false,
	domainOnly: false,
	startTime: null,
	endTime: null,
};
const settings = (fields: Record<string, unknown> = {}) => ({
	filters: [filter('f1'), filter('fwd', { forwardTo: 'accounts@shop.test', addLabelIds: [], removeLabelIds: [] })],
	vacation,
	signature: { address: 'care@shop.test', html: '<p>Team</p>', editable: true },
	...fields,
});

/** A refusal as the API answers it: its status, its code and values. */
const refused = (status: number, code: string, params: Record<string, string | number> = {}) =>
	throwError(() => new HttpErrorResponse({ status, error: refusedStep(code, params).error }));
/** From here on the page speaks the admin's own words, not their keys: a code finds its words only among those. */
const speak = (lang: 'en' | 'bn' = 'en') =>
	vi
		.spyOn(TestBed.inject(TranslocoService), 'translate')
		.mockImplementation(((key: string, params?: Record<string, unknown>) => said(lang, key, params)) as never);

const setup = () => {
	const gateway = {
		mailboxSettings: vi.fn(() => of(settings())),
		addFilter: vi.fn((..._args: unknown[]) => of(filter('f2'))),
		deleteFilter: vi.fn((..._args: unknown[]) => of(undefined)),
		saveVacation: vi.fn((..._args: unknown[]): Observable<unknown> => of(vacation)),
		saveSignature: vi.fn((_mailbox: string, { html }: { html: string }): Observable<unknown> =>
			of({ address: 'care@shop.test', html, editable: true }),
		),
	};
	const notifier = { showSuccess: vi.fn(), showError: vi.fn() };
	const client = { invalidateQueries: vi.fn(async () => undefined) };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			{ provide: MailboxGateway, useValue: gateway },
			{ provide: QueryClient, useValue: client },
			{ provide: NotificationService, useValue: notifier },
			{
				provide: TranslocoService,
				useValue: { translate: (key: string) => key, selectTranslation: () => of({}) },
			},
		],
	});
	TestBed.overrideComponent(MailboxSettingsPanel, { set: { imports: [], template: '' } });
	const fixture = TestBed.createComponent(MailboxSettingsPanel);
	fixture.componentRef.setInput('mailboxId', 'mbx-care');
	fixture.componentRef.setInput('address', 'care@shop.test');
	fixture.componentRef.setInput('labels', [
		{ id: 'Label_1', name: 'Orders', kind: 'label', threadsUnread: 0 },
		{ id: 'CATEGORY_UPDATES', name: 'Updates', kind: 'category', threadsUnread: 0 },
	]);
	const flush = () => {
		TestBed.tick();
		fixture.detectChanges();
	};
	flush();
	const load = (data: unknown = settings()) => {
		state.result?.set({ data });
		flush();
	};
	return { page: fixture.componentInstance, gateway, notifier, client, flush, load, fixture };
};

describe('filter form helpers (G1)', () => {
	it('turns the form into Gmail labels to add and take away, and back again', () => {
		const form = {
			...emptyFilterForm(),
			from: ' @courier.in ',
			hasAttachment: true,
			skipInbox: true,
			markRead: true,
			star: true,
			important: true,
			neverImportant: true,
			neverSpam: true,
			bin: true,
			labelId: 'Label_1',
		};
		const write = filterWrite(form);
		expect(write).toEqual({
			criteria: { from: '@courier.in', hasAttachment: true },
			addLabelIds: ['STARRED', 'IMPORTANT', 'TRASH', 'Label_1'],
			removeLabelIds: ['INBOX', 'UNREAD', 'IMPORTANT', 'SPAM'],
		});
		const back = filterForm({ id: 'f1', ...write!, forwardTo: null } as never);
		expect(back).toMatchObject({ replaces: 'f1', from: '@courier.in', star: true, bin: true, labelId: 'Label_1' });
		expect(filterWrite(back)).toMatchObject({ replaces: 'f1' });
	});

	it('refuses a filter that matches nothing or does nothing', () => {
		expect(filterWrite(emptyFilterForm())).toBeNull();
		expect(filterWrite({ ...emptyFilterForm(), from: 'a' })).toBeNull();
		expect(filterWrite({ ...emptyFilterForm(), star: true })).toBeNull();
		expect(filterWrite({ ...emptyFilterForm(), to: 'b', subject: 's', query: 'q', markRead: true })).toEqual({
			criteria: { to: 'b', subject: 's', query: 'q' },
			addLabelIds: [],
			removeLabelIds: ['UNREAD'],
		});
	});

	it('says what a filter matches and does', () => {
		const all = filter('f', {
			criteria: { from: 'a', to: 'b', subject: 'c', query: 'd', hasAttachment: true },
			addLabelIds: ['STARRED', 'IMPORTANT', 'TRASH', 'Label_1', 'Label_gone'],
			removeLabelIds: ['INBOX', 'UNREAD', 'IMPORTANT', 'SPAM'],
			forwardTo: 'x@shop.test',
		});
		expect(filterMatch(all as never)).toBe('from:a to:b subject:c d has:attachment');
		const names = new Map([['Label_1', 'Orders']]);
		expect(filterActions(all as never, (id) => names.get(id) ?? null).map((action) => action.key)).toEqual([
			'inbox_filter_skip_inbox',
			'inbox_filter_mark_read',
			'inbox_filter_never_important',
			'inbox_filter_never_spam',
			'inbox_filter_star',
			'inbox_filter_important',
			'inbox_filter_bin',
			'inbox_filter_apply_label',
			'inbox_filter_apply_label',
			'inbox_filter_forwards',
		]);
		expect(filterActions(all as never, (id) => names.get(id) ?? null)[7]?.params).toEqual({ name: 'Orders' });
		expect(filterActions(all as never, () => null)[8]?.params).toEqual({ name: 'Label_gone' });
	});

	it('reads and writes days in India time', () => {
		expect(dayStart('2026-10-20')).toBe('2026-10-19T18:30:00.000Z');
		expect(dayEnd('2026-10-25')).toBe('2026-10-25T18:30:00.000Z');
		expect(lastDay('2026-10-25T18:30:00.000Z')).toBe('2026-10-25');
		// One Gmail kept with an end a second earlier shows the same day.
		expect(lastDay('2026-10-25T18:29:59.000Z')).toBe('2026-10-25');
		expect(lastDay(null)).toBe('');
		expect(dayStart('')).toBeNull();
		expect(dayEnd('')).toBeNull();
		expect(firstDay('2026-10-19T18:30:00.000Z')).toBe('2026-10-20');
		expect(firstDay(null)).toBe('');
	});
});

describe('MailboxSettingsPanel (G1)', () => {
	it('reads the settings for its mailbox and says why when it cannot', async () => {
		const { page, gateway, flush } = setup();
		expect(state.options?.().queryKey).toEqual(['inbox', 'mbx-care', 'settings']);
		await state.options?.().queryFn();
		expect(gateway.mailboxSettings).toHaveBeenCalledWith('mbx-care');
		state.result?.set({ pending: true });
		flush();
		expect(page.loading()).toBe(true);
		const spoken = speak();
		for (const [status, code, key] of [
			[409, 'mailbox_reconnect_for_settings', 'inbox_settings_reconnect'],
			[403, 'mailbox_right_missing_settings', 'inbox_settings_no_right'],
			[404, 'mailbox_not_found', 'mbx_problem_mailbox_not_found'],
			[502, 'gmail_not_answering', 'inbox_gmail_unavailable'],
		] as const) {
			state.result?.set({ error: new HttpErrorResponse({ status, error: refusedStep(code).error }) });
			flush();
			expect(page.failure()).toEqual({ key, params: {} });
		}
		spoken.mockRestore();
		expect(page.userLabels().map((label) => label.id)).toEqual(['Label_1']);
		expect(page.labelOptions().map((option) => option.value)).toEqual(['', 'Label_1']);
		expect(page.labelOptions()[0].label).toBe('inbox_filter_no_label');
		expect(page.domain()).toBe('shop.test');
	});

	it('adds, changes and deletes filters, never forwarding ones', async () => {
		const { page, gateway, notifier, client, load } = setup();
		load();
		page.startFilter(null);
		await page.saveFilter();
		expect(page.problem()).toEqual({ key: 'inbox_filter_need', params: {} });
		page.editFilter('from', '@courier.in');
		page.editFilter('skipInbox', true);
		await page.saveFilter();
		expect(gateway.addFilter).toHaveBeenCalledWith('mbx-care', {
			criteria: { from: '@courier.in' },
			addLabelIds: [],
			removeLabelIds: ['INBOX'],
		});
		expect(page.filterEdit()).toBeNull();
		expect(notifier.showSuccess).toHaveBeenCalledWith('inbox_settings_saved');
		expect(client.invalidateQueries).toHaveBeenCalledWith({ queryKey: ['inbox'] });

		page.startFilter(filter('f1') as never);
		const spoken = speak();
		gateway.addFilter.mockReturnValueOnce(refused(404, 'filter_gone'));
		await page.saveFilter();
		expect(page.problem()).toEqual({ key: 'inbox_filter_gone', params: {} });
		expect(state.refetch).toHaveBeenCalled();
		expect(page.filterEdit()?.replaces).toBe('f1');

		page.filterToDelete.set(filter('f1') as never);
		await page.deleteFilter(filter('f1') as never);
		expect(gateway.deleteFilter).toHaveBeenCalledWith('mbx-care', 'f1');
		expect(page.filterToDelete()).toBeNull();
		gateway.deleteFilter.mockReturnValueOnce(refused(403, 'forwarding_filter'));
		await page.deleteFilter(filter('fwd') as never);
		expect(page.problem()).toEqual({ key: 'inbox_filter_forwarding', params: {} });
		spoken.mockRestore();
		expect(page.actionsOf(filter('f1') as never)[1]?.params).toEqual({ name: 'Orders' });
	});

	it('checks the vacation reply before saving it', async () => {
		const { page, gateway, load } = setup();
		load();
		expect(page.vacation()).toEqual(vacation);
		page.editVacation('enabled', true);
		await page.saveVacation();
		expect(page.problem()?.key).toBe('inbox_vacation_need_message');
		page.editVacation('message', 'Closed for Puja');
		page.setDays({ from: '2026-10-25', to: '2026-10-20' });
		await page.saveVacation();
		expect(page.problem()?.key).toBe('inbox_vacation_end_before_start');
		page.setDays({ from: '2026-10-25', to: '2026-10-28' });
		await page.saveVacation();
		expect(gateway.saveVacation).toHaveBeenCalledWith(
			'mbx-care',
			expect.objectContaining({ enabled: true, startTime: '2026-10-24T18:30:00.000Z', asRead: vacation }),
		);
		gateway.saveVacation.mockReturnValueOnce(throwError(() => new Error('offline')));
		await page.saveVacation();
		expect(page.problem()?.key).toBe('inbox_settings_failed');
	});

	it('edits the signature in the editor, and only shows one with pictures', async () => {
		const { page, gateway, load } = setup();
		load();
		const editor = page.editor();
		expect(editor).not.toBeNull();
		editor?.commands.insertText(', Saha Textile').exec();
		await page.saveSignature();
		expect(gateway.saveSignature).toHaveBeenCalledWith('mbx-care', {
			html: '<p>Team, Saha Textile</p>',
			asRead: '<p>Team</p>',
		});
		expect(page.signaturePreview()).toBeNull();
		load(settings({ signature: { address: 'care@shop.test', html: '<img src="x.png">', editable: false } }));
		expect(page.editor()).toBeNull();
		expect(page.signaturePreview()).not.toBeNull();
		const frame = document.createElement('iframe');
		document.body.append(frame);
		frame.contentDocument?.body.append(Object.assign(document.createElement('div'), { textContent: 'x' }));
		page.fitFrame({ target: frame } as never);
		frame.remove();
	});

	it('does one change at a time', async () => {
		const { page, gateway, load } = setup();
		load();
		page.busy.set(true);
		await page.saveSignature();
		expect(gateway.saveSignature).not.toHaveBeenCalled();
	});
});

describe('MailboxSettingsPanel: a filter from the Inbox search, and every quiet path', () => {
	it('opens the Filters tab with a filter started from the Inbox’s search options (redesign R3)', () => {
		const { page, fixture, flush } = setup();
		page.tab.set('vacation');
		page.problem.set({ key: 'inbox_filter_need', params: {} });
		fixture.componentRef.setInput('prefill', { from: 'rahul', query: 'parcel', hasAttachment: true });
		flush();
		expect(page.tab()).toBe('filters');
		expect(page.problem()).toBeNull();
		expect(page.filterEdit()).toEqual({
			...emptyFilterForm(),
			from: 'rahul',
			query: 'parcel',
			hasAttachment: true,
		});
		fixture.componentRef.setInput('prefill', null);
		flush();
		expect(page.filterEdit()?.from).toBe('rahul');
	});

	it('reads nothing before the settings arrive, and keeps settings that arrived even after a failed re-read', async () => {
		const { page, gateway, fixture, flush } = setup();
		expect(page.vacation()).toBeNull();
		page.editVacation('subject', 'Away');
		expect(page.vacation()).toBeNull();
		await page.saveVacation();
		await page.saveSignature();
		expect(gateway.saveVacation).not.toHaveBeenCalled();
		expect(gateway.saveSignature).not.toHaveBeenCalled();
		page.editFilter('from', 'x');
		expect(page.filterEdit()).toBeNull();
		await page.saveFilter();
		expect(page.problem()?.key).toBe('inbox_filter_need');
		state.result?.set({ data: settings(), error: new HttpErrorResponse({ status: 502 }) });
		flush();
		expect(page.failure()).toBeNull();
		fixture.componentRef.setInput('address', 'care');
		flush();
		expect(page.domain()).toBe('');
	});

	it('names a label it does not know as unknown, opens an empty signature, and leaves an unreadable frame alone', () => {
		const { page, load } = setup();
		load(settings({ signature: { address: 'care@shop.test', html: '', editable: true } }));
		expect(page.editor()).not.toBeNull();
		expect(page.actionsOf(filter('f9', { addLabelIds: ['Label_9'], removeLabelIds: [] }) as never)).toEqual(
			filterActions(filter('f9', { addLabelIds: ['Label_9'], removeLabelIds: [] }) as never, () => null),
		);
		const frame = document.createElement('iframe');
		page.fitFrame({ target: frame } as unknown as Event);
		expect(frame.style.height).toBe('');
		const sized = { contentDocument: { body: { offsetHeight: 120 } }, style: { height: '' } };
		page.fitFrame({ target: sized } as unknown as Event);
		expect(sized.style.height).toBe('120px');
	});
});

describe('MailboxSettingsPanel: Gmail’s reply and signature have changed since the form read them', () => {
	const THEIRS = { ...vacation, subject: 'Their words' };
	const signed = (html: string) => ({ address: 'care@shop.test', html, editable: true });
	const typeIn = (page: MailboxSettingsPanel, words: string) => page.editor()?.commands.insertText(words).exec();
	const older = () => refused(409, 'stale_revision');

	it('follows Gmail until something is typed; what was typed stays, and its save names the copy it was made from', async () => {
		const { page, gateway, load } = setup();
		load();
		load(settings({ vacation: THEIRS, signature: signed('<p>Theirs</p>') }));
		expect(page.vacation()).toEqual(THEIRS);
		page.editVacation('subject', 'Mine');
		typeIn(page, ' Mine');
		const editor = page.editor();
		load();
		expect(page.vacation()?.subject).toBe('Mine');
		expect(page.editor()).toBe(editor);
		const spoken = speak();
		gateway.saveVacation.mockReturnValueOnce(older());
		await page.saveVacation();
		expect(gateway.saveVacation).toHaveBeenCalledWith('mbx-care', { ...THEIRS, subject: 'Mine', asRead: THEIRS });
		expect(page.problem()).toEqual({ key: 'ship_err_stale_revision', params: {} });
		expect(page.vacation()?.subject).toBe('Mine');
		gateway.saveSignature.mockReturnValueOnce(older());
		await page.saveSignature();
		expect(gateway.saveSignature).toHaveBeenCalledWith('mbx-care', {
			html: '<p>Theirs Mine</p>',
			asRead: '<p>Theirs</p>',
		});
		expect(page.problem()).toEqual({ key: 'ship_err_stale_revision', params: {} });
		expect(page.editor()).toBe(editor);
		spoken.mockRestore();
	});

	it('names what Gmail kept in the next save, also when something was typed while the first one was on its way', async () => {
		const { page, gateway, load } = setup();
		load();
		const [reply, signature] = [new Subject<unknown>(), new Subject<unknown>()];
		gateway.saveVacation.mockReturnValueOnce(reply);
		page.editVacation('subject', 'Away ');
		const first = page.saveVacation();
		page.editVacation('message', 'Back on Monday');
		reply.next({ ...vacation, subject: 'Away' });
		reply.complete();
		await first;
		load(settings({ vacation: { ...vacation, subject: 'Away' } }));
		expect(page.vacation()).toEqual({ ...vacation, subject: 'Away ', message: 'Back on Monday' });
		await page.saveVacation();
		expect(gateway.saveVacation).toHaveBeenLastCalledWith(
			'mbx-care',
			expect.objectContaining({ message: 'Back on Monday', asRead: { ...vacation, subject: 'Away' } }),
		);

		gateway.saveSignature.mockReturnValueOnce(signature);
		typeIn(page, ' One');
		const second = page.saveSignature();
		typeIn(page, ' Two');
		signature.next(signed('<p>Team&nbsp;One</p>'));
		signature.complete();
		await second;
		load(settings({ signature: signed('<p>Team&nbsp;One</p>') }));
		await page.saveSignature();
		expect(gateway.saveSignature).toHaveBeenLastCalledWith('mbx-care', {
			html: '<p>Team One Two</p>',
			asRead: '<p>Team&nbsp;One</p>',
		});
	});

	it('shows what Gmail kept once it is saved', async () => {
		const { page, gateway, load } = setup();
		load();
		gateway.saveVacation.mockReturnValueOnce(of({ ...vacation, subject: 'Away' }));
		page.editVacation('subject', 'Away ');
		await page.saveVacation();
		expect(page.vacation()?.subject).toBe('Away');
		gateway.saveSignature.mockReturnValueOnce(of(signed('<p>Team <b>One</b></p>')));
		typeIn(page, ' One');
		const typed = page.editor();
		await page.saveSignature();
		load(settings({ signature: signed('<p>Team <b>One</b></p>') }));
		expect(page.editor()).not.toBe(typed);
		await page.saveSignature();
		expect(gateway.saveSignature).toHaveBeenLastCalledWith('mbx-care', {
			html: '<p>Team <b>One</b></p>',
			asRead: '<p>Team <b>One</b></p>',
		});
	});
});
