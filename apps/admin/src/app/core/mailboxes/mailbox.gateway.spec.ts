import { HttpClient, type HttpContext, HttpParams } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';

import { firstValueFrom, of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { NO_PAGE_COVER } from '@core/interceptors/loader.interceptor';
import { ONCE_ITEM, QUIET_ERRORS } from '@core/interceptors/request-flags';

import {
	DRAFT_STORE_PREFIX,
	INBOX_KEY,
	INBOX_REFRESH_MS,
	MAILBOXES_KEY,
	MailboxGateway,
	forgetMailboxData,
	injectInboxSummaryQuery,
	injectMailboxesQuery,
} from './mailbox.gateway';

interface Options {
	queryFn: () => Promise<unknown>;
	enabled?: boolean;
	refetchInterval?: number;
}
const captured = vi.hoisted(() => ({ options: [] as Array<() => Options> }));
vi.mock('@tanstack/angular-query-experimental', () => ({
	injectQuery: (options: () => Options) => {
		captured.options.push(options);
		return {};
	},
}));
vi.mock('@core/config/runtime-config', () => ({ runtimeConfig: { apiUrl: 'https://api.test' } }));

const setup = () => {
	const http = {
		get: vi.fn((..._args: unknown[]) => of('read')),
		post: vi.fn((..._args: unknown[]) => of('posted')),
		put: vi.fn((..._args: unknown[]) => of('put')),
		delete: vi.fn((..._args: unknown[]) => of(null)),
		patch: vi.fn((..._args: unknown[]) => of('patched')),
	};
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({ providers: [{ provide: HttpClient, useValue: http }] });
	return { gateway: TestBed.inject(MailboxGateway), http };
};

describe('MailboxGateway', () => {
	it('calls the Settings › Mailboxes routes', async () => {
		const { gateway, http } = setup();
		await firstValueFrom(gateway.overview());
		await firstValueFrom(gateway.connect());
		await firstValueFrom(gateway.access('a b'));
		await firstValueFrom(gateway.saveAccess('m1', 3, [{ adminUserId: 'u1', rights: ['read', 'send'] }]));
		await firstValueFrom(gateway.setContactTarget(null));
		await firstValueFrom(gateway.refresh('m1'));
		await firstValueFrom(gateway.disconnect('m1'));
		await firstValueFrom(gateway.people('riya', 2));
		await firstValueFrom(gateway.withdrawAgain('m1'));
		expect(http.get.mock.calls.map((call) => call[0])).toEqual([
			'https://api.test/admin/mailboxes',
			'https://api.test/admin/mailboxes/a%20b/access',
			'https://api.test/admin/mailboxes/people',
		]);
		expect(String((http.get.mock.calls[2]?.[1] as { params?: unknown } | undefined)?.params)).toBe('q=riya&page=2');
		expect(http.post.mock.calls.map((call) => call[0])).toEqual([
			'https://api.test/admin/mailboxes/connect',
			'https://api.test/admin/mailboxes/m1/refresh',
			'https://api.test/admin/mailboxes/m1/disconnect',
			'https://api.test/admin/mailboxes/m1/withdraw-again',
		]);
		expect(http.put.mock.calls.map((call) => [call[0], call[1]])).toEqual([
			[
				'https://api.test/admin/mailboxes/m1/access',
				{ version: 3, entries: [{ adminUserId: 'u1', rights: ['read', 'send'] }] },
			],
			['https://api.test/admin/mailboxes/contact-target', { mailboxId: null }],
		]);
	});

	it('calls the Inbox routes, with search and page only when given', async () => {
		const { gateway, http } = setup();
		await firstValueFrom(gateway.summary());
		await firstValueFrom(gateway.threads('m1', 'inbox'));
		await firstValueFrom(gateway.threads('m1', 'all', 'from:rina', 'p2'));
		await firstValueFrom(gateway.thread('m1', 't/1'));
		await firstValueFrom(gateway.send('m1', { from: 'a@shop.test' } as never, 'box-1'));
		await firstValueFrom(gateway.modify('m1', 't1', 'archive'));
		const params = http.get.mock.calls.map((call) =>
			(call[1] as { params?: HttpParams } | undefined)?.params?.toString(),
		);
		expect(params).toEqual([undefined, 'folder=inbox', 'folder=all&q=from:rina&pageToken=p2', undefined]);
		expect(http.get.mock.calls[3]?.[0]).toBe('https://api.test/admin/inbox/m1/threads/t%2F1');
		expect(http.post.mock.calls.map((call) => call[0])).toEqual([
			'https://api.test/admin/inbox/m1/send',
			'https://api.test/admin/inbox/m1/threads/t1/modify',
		]);
		// Every try of one compose box is the same message.
		const { context } = http.post.mock.calls[0]?.[2] as unknown as { context: HttpContext };
		expect([context.get(ONCE_ITEM), context.get(QUIET_ERRORS)]).toEqual(['box-1', true]);
		expect(gateway.attachmentUrl('m1', 'msg', 'att', 'bill 1.pdf')).toBe(
			'https://api.test/admin/inbox/m1/messages/msg/attachments/att?name=bill%201.pdf',
		);
	});

	it('calls the drafts and Undo Send routes (C2, C4)', async () => {
		const { gateway, http } = setup();
		const write = { from: 'a@shop.test', to: [], cc: [], bcc: [], subject: '', body: 'x' } as never;
		await firstValueFrom(gateway.outboxStatus('m1', 'o/1'));
		await firstValueFrom(gateway.drafts('m1'));
		await firstValueFrom(gateway.drafts('m1', 'next'));
		await firstValueFrom(gateway.draft('m1', 'd1'));
		await firstValueFrom(gateway.cancelSend('m1', 'o1'));
		await firstValueFrom(gateway.saveDraft('m1', null, write));
		await firstValueFrom(gateway.saveDraft('m1', 'd1', write));
		await firstValueFrom(gateway.deleteDraft('m1', 'd1'));
		expect(http.get.mock.calls.map((call) => call[0])).toEqual([
			'https://api.test/admin/inbox/m1/outbox/o%2F1',
			'https://api.test/admin/inbox/m1/drafts',
			'https://api.test/admin/inbox/m1/drafts',
			'https://api.test/admin/inbox/m1/drafts/d1',
		]);
		expect(String((http.get.mock.calls[1]?.[1] as { params?: unknown }).params)).toBe('');
		expect(String((http.get.mock.calls[2]?.[1] as { params?: unknown }).params)).toBe('pageToken=next');
		expect(http.post.mock.calls.map((call) => call[0])).toEqual([
			'https://api.test/admin/inbox/m1/outbox/o1/cancel',
			'https://api.test/admin/inbox/m1/drafts',
		]);
		expect(http.put.mock.calls[0]?.[0]).toBe('https://api.test/admin/inbox/m1/drafts/d1');
		expect(http.delete.mock.calls[0]?.[0]).toBe('https://api.test/admin/inbox/m1/drafts/d1');
	});

	it('reads every mailbox together (F1)', async () => {
		const { gateway, http } = setup();
		await firstValueFrom(gateway.allThreads());
		expect(http.get.mock.calls[0]?.[0]).toBe('https://api.test/admin/inbox/all/threads');
		expect(String((http.get.mock.calls[0]?.[1] as { params?: unknown }).params)).toBe('folder=inbox');
	});

	it('calls the mailbox settings routes (G1)', async () => {
		const { gateway, http } = setup();
		await firstValueFrom(gateway.mailboxSettings('m1'));
		await firstValueFrom(
			gateway.addFilter('m1', { criteria: { from: 'a' }, addLabelIds: [], removeLabelIds: ['INBOX'] }),
		);
		await firstValueFrom(gateway.deleteFilter('m1', 'f/1'));
		await firstValueFrom(gateway.saveVacation('m1', {} as never));
		await firstValueFrom(gateway.saveSignature('m1', { html: '<p>x</p>', asRead: '' }));
		expect(http.get.mock.calls[0]?.[0]).toBe('https://api.test/admin/inbox/m1/settings');
		expect(http.post.mock.calls[0]?.[0]).toBe('https://api.test/admin/inbox/m1/settings/filters');
		expect(http.delete.mock.calls[0]?.[0]).toBe('https://api.test/admin/inbox/m1/settings/filters/f%2F1');
		expect(http.put.mock.calls.map((call) => [call[0], call[1]])).toEqual([
			['https://api.test/admin/inbox/m1/settings/vacation', {}],
			['https://api.test/admin/inbox/m1/settings/signature', { html: '<p>x</p>', asRead: '' }],
		]);
	});

	it('calls the saved-reply routes (C3)', async () => {
		const { gateway, http } = setup();
		const write = { title: 't', body: 'b' };
		await firstValueFrom(gateway.savedReplies('m1'));
		await firstValueFrom(gateway.createSavedReply('m1', { ...write, scope: 'personal' }));
		await firstValueFrom(gateway.updateSavedReply('m1', 'r/1', { ...write, expectedUpdatedAt: null }));
		await firstValueFrom(gateway.deleteSavedReply('m1', 'r1'));
		expect(http.get.mock.calls[0]?.[0]).toBe('https://api.test/admin/inbox/m1/saved-replies');
		expect(http.post.mock.calls[0]?.[0]).toBe('https://api.test/admin/inbox/m1/saved-replies');
		expect(http.patch.mock.calls[0]?.[0]).toBe('https://api.test/admin/inbox/m1/saved-replies/r%2F1');
		expect(http.delete.mock.calls[0]?.[0]).toBe('https://api.test/admin/inbox/m1/saved-replies/r1');
	});

	it('reads the overview and the unread counts through their queries, the counts every minute', async () => {
		const { gateway } = setup();
		vi.spyOn(gateway, 'overview').mockReturnValue(
			of({ configured: true, domain: 'shop.test', contactAddress: null, rows: [] }),
		);
		vi.spyOn(gateway, 'summary').mockReturnValue(of([]));
		captured.options = [];
		TestBed.runInInjectionContext(() => {
			injectMailboxesQuery();
			injectInboxSummaryQuery();
			injectInboxSummaryQuery(() => false);
		});
		const [overview, summary, disabled] = captured.options.map((options) => options());
		expect(await overview?.queryFn()).toMatchObject({ domain: 'shop.test' });
		expect(await summary?.queryFn()).toEqual([]);
		expect(summary?.refetchInterval).toBe(INBOX_REFRESH_MS);
		expect(summary?.enabled).toBe(true);
		expect(disabled?.enabled).toBe(false);
	});

	it('calls the label, bulk and Bin routes; Inbox reads never cover the page (redesign R5)', async () => {
		const { gateway, http } = setup();
		await firstValueFrom(gateway.threads('m1', 'inbox', undefined, undefined, 'Label_1'));
		await firstValueFrom(gateway.modify('m1', 't1', 'add_label', 'Label_1'));
		await firstValueFrom(gateway.markMessages('m1', ['a'], true));
		await firstValueFrom(gateway.labels('m1'));
		await firstValueFrom(gateway.createLabel('m1', 'Orders'));
		await firstValueFrom(gateway.renameLabel('m1', 'Label_1', 'Returns'));
		await firstValueFrom(gateway.deleteLabel('m1', 'Label_1'));
		await firstValueFrom(gateway.bulk('m1', { action: 'archive', threadIds: ['t1'] }));
		await firstValueFrom(gateway.binSummary('m1'));
		await firstValueFrom(gateway.emptyBin('m1'));
		expect(String((http.get.mock.calls[0]?.[1] as { params?: unknown } | undefined)?.params)).toBe(
			'folder=inbox&label=Label_1',
		);
		expect(http.post.mock.calls[0]?.[1]).toEqual({ action: 'add_label', labelId: 'Label_1' });
		http.get.mock.calls.shift();
		http.post.mock.calls.shift();
		expect(http.post.mock.calls.map((call) => call[0])).toEqual([
			'https://api.test/admin/inbox/m1/messages/read',
			'https://api.test/admin/inbox/m1/labels',
			'https://api.test/admin/inbox/m1/bulk',
			'https://api.test/admin/inbox/m1/bin/empty',
		]);
		expect(http.patch).toHaveBeenCalledWith('https://api.test/admin/inbox/m1/labels/Label_1', { name: 'Returns' });
		expect(http.delete).toHaveBeenCalledWith('https://api.test/admin/inbox/m1/labels/Label_1');
		const reads = http.get.mock.calls as unknown as [string, { context: { get: (token: unknown) => boolean } }][];
		expect(reads.map((call) => call[0])).toEqual([
			'https://api.test/admin/inbox/m1/labels',
			'https://api.test/admin/inbox/m1/bin',
		]);
		for (const [, options] of reads) expect(options.context.get(NO_PAGE_COVER)).toBe(true);
		expect(reads[0][1].context.get(QUIET_ERRORS)).toBe(true);
		expect(reads[1][1].context.get(QUIET_ERRORS)).toBe(false);
	});
});

describe('forgetMailboxData (S1)', () => {
	const client = () => ({ cancelQueries: vi.fn(async () => undefined), removeQueries: vi.fn() });

	it('forgets the mailbox lists and every unsent draft, and nothing else', () => {
		const store = new Map<string, string>([
			[`${DRAFT_STORE_PREFIX}a`, '1'],
			['other', '2'],
		]);
		const storage = {
			get length() {
				return store.size + 1;
			},
			// One more than it holds: a store can answer no key for an index (another tab cleared it).
			key: (index: number) => [...store.keys()][index] ?? null,
			removeItem: (key: string) => store.delete(key),
		} as unknown as Storage;
		const queries = client();
		forgetMailboxData(queries, storage);
		expect(queries.cancelQueries).toHaveBeenCalledWith({ queryKey: INBOX_KEY });
		expect(queries.removeQueries).toHaveBeenCalledWith({ queryKey: MAILBOXES_KEY });
		expect([...store.keys()]).toEqual(['other']);
	});

	it('uses this tab’s store by default, and survives none or a blocked one', () => {
		sessionStorage.setItem(`${DRAFT_STORE_PREFIX}b`, '1');
		forgetMailboxData(client());
		expect(sessionStorage.getItem(`${DRAFT_STORE_PREFIX}b`)).toBeNull();
		expect(() => forgetMailboxData(client(), null)).not.toThrow();
		const blocked = {
			get length(): number {
				throw new Error('blocked');
			},
		} as unknown as Storage;
		expect(() => forgetMailboxData(client(), blocked)).not.toThrow();
	});
});
