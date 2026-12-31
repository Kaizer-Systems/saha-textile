import { pageTypeRules, registerPageType, type PageTypeRules } from '@saha-textile/core-domain';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PageGoLiveService } from '../src/page-builder/page-go-live.service';
import { WorklistService } from '../src/payroll/worklist';
import { inSteps } from './steps';

/**
 * Brief 26 N2, the worklist's last two rows: page layouts asked for review or waiting for pictures before they go
 * live (the Content tab), and documents someone asked the holder to let go of (the Access tab); with the person's own
 * reviews and Go Lives under "Asked by me".
 */

const rina = { userId: 'adm_rina', permissions: ['page_builder.go_live_home'] } as never;

const REVIEW = {
	layoutId: 'lay_diwali',
	layoutName: 'Diwali home',
	pageType: 'home',
	note: 'Check the banner',
	byName: 'Amit Sen',
	at: '2026-11-26T06:00:00.000Z',
};
const WAITING = {
	layoutId: 'lay_sale',
	layoutName: 'Winter sale',
	pageType: 'home',
	by: 'adm_amit',
	at: '2026-11-27T06:00:00.000Z',
};

/** A document held open by Rina since 10:00. */
const lock = (documentType: string, documentId: string, over: Record<string, unknown> = {}) => ({
	documentType,
	documentId,
	heldBy: 'adm_rina',
	since: '2026-11-28T04:30:00.000Z',
	releaseAskedAt: null,
	releaseAskedBy: null,
	...over,
});

function worklist(options: { pages?: boolean; locks?: unknown[] | null } = {}) {
	const pages = {
		alerts: vi.fn(async (_permissions: readonly string[]) => ({ reviews: [REVIEW] })),
		waiting: vi.fn(async (_permissions: readonly string[], by: string | null = null) =>
			by ? [{ ...WAITING, by }] : [WAITING],
		),
		reviewsAskedBy: vi.fn(async (_userId: string) => [
			{ layoutId: 'lay_about', layoutName: 'About us', pageType: 'home', at: '2026-11-25T06:00:00.000Z' },
		]),
	};
	const locks = { heldBy: vi.fn(async (_userId: string) => options.locks ?? []) };
	const service = new WorklistService(
		{ myRequests: async () => [], myPenaltyRequests: async () => [] } as never,
		{ list: async () => [] } as never,
		{ list: async () => [] } as never,
		{ list: async () => [] } as never,
		{ forMonth: async () => ({ states: [] }) } as never,
		{ list: async () => ({ items: [] }) } as never,
		{ append: vi.fn() } as never,
		inSteps,
		null,
		null,
		null,
		null,
		options.pages === false ? null : (pages as never),
		options.locks === null ? null : (locks as never),
	);
	return { service, pages, locks };
}

describe('page layouts on the worklist (N2)', () => {
	it('asks the people who may go live to approve a review and check a Go Live waiting for pictures', async () => {
		const { service, pages } = worklist();
		const rows = await service.rows(rina);
		// Newest first: the Go Live asked on the 27th, then the review asked on the 26th.
		expect(rows.filter((row) => row.area === 'content')).toEqual([
			{
				id: 'layout_waiting:lay_sale:2026-11-27T06:00:00.000Z',
				kind: 'layout_waiting',
				needs: 'check',
				area: 'content',
				params: { name: 'Winter sale', page: 'home' },
				askedBy: 'adm_amit',
				askedByName: 'adm_amit',
				since: '2026-11-27T06:00:00.000Z',
				open: { path: ['/page-builder', 'home', 'layouts', 'lay_sale'], query: {} },
				answerable: false,
			},
			{
				id: 'layout_review:lay_diwali',
				kind: 'layout_review',
				needs: 'approve',
				area: 'content',
				params: { name: 'Diwali home', page: 'home', note: 'Check the banner' },
				askedBy: 'Amit Sen',
				askedByName: 'Amit Sen',
				since: '2026-11-26T06:00:00.000Z',
				open: { path: ['/page-builder', 'home', 'layouts', 'lay_diwali'], query: {} },
				answerable: false,
			},
		]);
		expect(pages.alerts).toHaveBeenCalledWith(['page_builder.go_live_home']);
		expect(pages.waiting).toHaveBeenCalledWith(['page_builder.go_live_home']);
	});

	it('lists a person’s own reviews and Go Lives under Asked by me', async () => {
		const { service, pages } = worklist();
		const mine = await service.mine(rina);
		expect(mine.map((row) => [row.id, row.kind, row.needs, row.askedBy, row.params])).toEqual([
			[
				'layout_waiting:lay_sale:2026-11-27T06:00:00.000Z',
				'layout_waiting',
				'waiting',
				'adm_rina',
				{ name: 'Winter sale', page: 'home' },
			],
			[
				'layout_review:lay_about',
				'layout_review',
				'waiting',
				'adm_rina',
				{ name: 'About us', page: 'home', note: '' },
			],
		]);
		expect(mine[1]?.open).toEqual({ path: ['/page-builder', 'home', 'layouts', 'lay_about'], query: {} });
		expect(pages.reviewsAskedBy).toHaveBeenCalledWith('adm_rina');
		expect(pages.waiting).toHaveBeenCalledWith([], 'adm_rina');
	});

	it('shows none without the page builder or anyone signed in', async () => {
		const bare = worklist({ pages: false, locks: null });
		expect(await bare.service.rows(rina)).toEqual([]);
		expect(await bare.service.mine(rina)).toEqual([]);
		const { service, pages, locks } = worklist();
		expect(await service.rows(undefined)).toEqual([]);
		expect(pages.alerts).not.toHaveBeenCalled();
		expect(locks.heldBy).not.toHaveBeenCalled();
	});
});

describe('documents to let go of on the worklist (N2)', () => {
	it('asks the holder to check a release asked since they took the document, opening it where it lives', async () => {
		const { service, locks } = worklist({
			locks: [
				lock('creditNote', 'cn_1', {
					releaseAskedAt: '2026-11-28T05:00:00.000Z',
					releaseAskedBy: 'Sudip Ghosh',
				}),
				// Asked the moment it was taken, by someone the books no longer name.
				lock('journal', 'jv_9', { releaseAskedAt: '2026-11-28T04:30:00.000Z' }),
				// Nobody asked; and an ask made of whoever held it before.
				lock('creditNote', 'cn_2'),
				lock('creditNote', 'cn_3', { releaseAskedAt: '2026-11-28T04:00:00.000Z', releaseAskedBy: 'Amit Sen' }),
			],
		});
		const rows = (await service.rows(rina)).filter((row) => row.area === 'access');
		expect(rows).toEqual([
			{
				id: 'document_release:creditNote:cn_1',
				kind: 'document_release',
				needs: 'check',
				area: 'access',
				params: { document: 'creditNote', askedBy: 'Sudip Ghosh' },
				askedBy: 'Sudip Ghosh',
				askedByName: 'Sudip Ghosh',
				since: '2026-11-28T05:00:00.000Z',
				open: { path: ['/accounts/credit-notes', 'cn_1'], query: {} },
				answerable: false,
			},
			{
				id: 'document_release:journal:jv_9',
				kind: 'document_release',
				needs: 'check',
				area: 'access',
				params: { document: 'journal', askedBy: '' },
				askedBy: null,
				since: '2026-11-28T04:30:00.000Z',
				open: { path: ['/accounts/overview'], query: {} },
				answerable: false,
			},
		]);
		expect(locks.heldBy).toHaveBeenCalledWith('adm_rina');
	});
});

describe('Go Lives waiting for pictures, and reviews a person asked for (N2)', () => {
	let unregister: () => void = () => undefined;
	beforeEach(() => {
		// A second page this person may not go live on.
		unregister = registerPageType({ ...(pageTypeRules('home') as PageTypeRules), key: 'about' });
	});
	afterEach(() => unregister());

	const pending = (layoutId: string, by: string | null, requestedAt: string) => ({
		entry: { layoutId, by },
		requestedAt,
	});
	function goLive() {
		const layouts = {
			page: vi.fn(async (pageType: string, _target: string) =>
				pageType === 'home'
					? {
							pending: [
								pending('lay_sale', 'adm_amit', '2026-11-27T06:00:00.000Z'),
								pending('lay_gone', 'adm_rina', '2026-11-27T07:00:00.000Z'),
							],
						}
					: { pending: [pending('lay_about', 'adm_rina', '2026-11-27T08:00:00.000Z')] },
			),
			layout: vi.fn(async (id: string) =>
				id === 'lay_gone' ? null : { id, name: id === 'lay_sale' ? 'Winter sale' : 'About us' },
			),
			reviewRequests: async () => [
				{
					id: 'lay_diwali',
					name: 'Diwali home',
					pageType: 'home',
					reviewRequest: { by: 'adm_rina', at: 'T1' },
				},
				{ id: 'lay_banner', name: 'Banner', pageType: 'home', reviewRequest: { by: 'adm_amit', at: 'T2' } },
				{ id: 'lay_plain', name: 'Plain', pageType: 'home', reviewRequest: null },
			],
		};
		const unused = {} as never;
		const service = new PageGoLiveService(
			layouts as never,
			unused,
			unused,
			unused,
			unused,
			unused,
			unused,
			unused,
			unused,
		);
		return { service, layouts };
	}

	it('lists the pending Go Lives on the pages these permissions may go live on, the layout named or its id', async () => {
		const { service, layouts } = goLive();
		expect(await service.waiting(['page_builder.go_live_home'])).toEqual([
			{
				layoutId: 'lay_sale',
				layoutName: 'Winter sale',
				pageType: 'home',
				by: 'adm_amit',
				at: '2026-11-27T06:00:00.000Z',
			},
			{
				layoutId: 'lay_gone',
				layoutName: 'lay_gone',
				pageType: 'home',
				by: 'adm_rina',
				at: '2026-11-27T07:00:00.000Z',
			},
		]);
		expect(layouts.page.mock.calls).toEqual([['home', 'page']]);
		// Every page for whoever may go live on all of them; nothing for nobody.
		expect((await service.waiting(['page_builder.go_live'])).map((w) => w.pageType)).toEqual([
			'home',
			'home',
			'about',
		]);
		expect(await service.waiting([])).toEqual([]);
	});

	it('lists a person’s own Go Lives on every page, whatever they may go live on', async () => {
		const { service } = goLive();
		expect((await service.waiting([], 'adm_rina')).map((w) => [w.layoutId, w.pageType])).toEqual([
			['lay_gone', 'home'],
			['lay_about', 'about'],
		]);
	});

	it('reads no Go Lives on a page with none', async () => {
		const { service, layouts } = goLive();
		layouts.page.mockResolvedValue(null as never);
		expect(await service.waiting(['page_builder.go_live'])).toEqual([]);
	});

	it('lists the reviews a person asked for and nobody has answered', async () => {
		const { service } = goLive();
		expect(await service.reviewsAskedBy('adm_rina')).toEqual([
			{ layoutId: 'lay_diwali', layoutName: 'Diwali home', pageType: 'home', at: 'T1' },
		]);
		expect(await service.reviewsAskedBy('adm_nobody')).toEqual([]);
	});
});
