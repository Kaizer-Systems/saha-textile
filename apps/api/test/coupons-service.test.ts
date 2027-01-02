import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { Coupon } from '@saha-textile/contracts';
import { DuplicateCouponCodeError, WelcomeCouponTakenError } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { CouponsService } from '../src/orders-setup/coupons.service';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('setup_problem_', 'pur_problem_');

const write = { code: 'TEN', title: 'Ten off', kind: 'percentOff', value: 10 } as never;

function setup(options: { save?: (coupon: Coupon) => Promise<Coupon>; used?: string[] } = {}) {
	const stored = new Map<string, Coupon>();
	const repo = {
		list: vi.fn(async () => ({ items: [], total: 0, counts: {} })),
		findById: async (id: string) => stored.get(id) ?? null,
		save: options.save ?? (async (coupon: Coupon) => (stored.set(coupon.id, coupon), coupon)),
		clearWelcome: async () => [],
		setEnabled: vi.fn(async (ids: string[]) => ids.filter((id) => stored.has(id))),
		usedOnOrders: async (id: string) => (options.used ?? []).includes(id),
		delete: vi.fn(async (ids: string[]) => ids),
	};
	const audit = { append: vi.fn(async () => undefined) };
	return { svc: new CouponsService(repo as never, audit as never), repo, stored, audit };
}

describe('coupons', () => {
	it('lists through the repository, and refuses an unknown coupon', async () => {
		const { svc, repo } = setup();
		await svc.list({ filter: 'all', page: 1, pageSize: 20 } as never);
		expect(repo.list).toHaveBeenCalled();
		const refused = await svc.get('cpn_none').catch((error: unknown) => error);
		expect(refused).toBeInstanceOf(NotFoundException);
		expect(refused).toMatchObject({ response: { issues: [{ code: 'coupon_not_found' }] } });
	});

	it('creates and updates a coupon, needing the revision that was edited', async () => {
		const { svc } = setup();
		const made = await svc.create(write, 'adm');
		expect(made).toMatchObject({ code: 'TEN', usedCount: 0, updatedBy: 'adm' });
		await expect(svc.update(made.id, write, 'adm')).rejects.toBeInstanceOf(BadRequestException);
		expect(
			(await svc.update(made.id, { ...(write as object), title: 'Renamed', revision: 0 } as never, null)).title,
		).toBe('Renamed');
	});

	it('says plainly when the code is taken, and lets other failures through', async () => {
		const taken = setup({
			save: async () => {
				throw new DuplicateCouponCodeError('TEN');
			},
		});
		const refused = await taken.svc.create(write, 'adm').catch((error: unknown) => error);
		expect(refused).toBeInstanceOf(ConflictException);
		expect(refused).toMatchObject({
			response: { issues: [{ code: 'coupon_code_taken', params: { code: 'TEN' } }] },
		});
		const broken = setup({
			save: async () => {
				throw new Error('database down');
			},
		});
		await expect(broken.svc.create(write, 'adm')).rejects.toThrow('database down');
	});

	it('turns one coupon on or off, by the system when nobody is signed in', async () => {
		const { svc, repo } = setup();
		const made = await svc.create(write, 'adm');
		await svc.setEnabled(made.id, false, null);
		await svc.setEnabled(made.id, true, 'adm');
		expect(repo.setEnabled.mock.calls).toEqual([
			[[made.id], false, 'system'],
			[[made.id], true, 'adm'],
		]);
	});

	it('deletes unused coupons in bulk, turning used ones off instead, and refusing unknown ones', async () => {
		const first = setup();
		const a = await first.svc.create(write, 'adm');
		const b = await first.svc.create({ ...(write as object), code: 'TWENTY' } as never, 'adm');
		const { svc, repo } = setup({ used: [b.id] });
		await svc.create(write, 'adm');
		const usedRepo = setup({ used: [b.id] });
		usedRepo.stored.set(a.id, a);
		usedRepo.stored.set(b.id, b);
		const result = await usedRepo.svc.bulk(
			{ action: 'delete', ids: [a.id, b.id, 'cpn_none', a.id] } as never,
			null,
		);
		expect(result.done).toEqual([a.id]);
		expect(result.refused).toEqual([
			{ id: b.id, code: 'TWENTY', reason: 'used_on_orders' },
			{ id: 'cpn_none', code: '', reason: 'not_found' },
		]);
		expect(usedRepo.repo.setEnabled).toHaveBeenCalledWith([b.id], false, 'system');
		expect((await svc.bulk({ action: 'delete', ids: ['cpn_none'] } as never, 'adm')).done).toEqual([]);
		expect(repo.setEnabled).not.toHaveBeenCalled();
	});

	it('turns coupons on or off in bulk, refusing the ones it could not find', async () => {
		const { svc } = setup();
		const made = await svc.create(write, 'adm');
		expect(await svc.bulk({ action: 'turnOff', ids: [made.id, 'cpn_none'] } as never, 'adm')).toEqual({
			done: [made.id],
			refused: [{ id: 'cpn_none', code: '', reason: 'not_found' }],
		});
		expect((await svc.bulk({ action: 'turnOn', ids: [made.id] } as never, null)).done).toEqual([made.id]);
	});
});

describe('a coupon that chooses by tag', () => {
	const byTags = { ...(write as object), scope: { kind: 'tags', tagIds: ['tag_puja', 'tag_silk'] } } as never;
	const saving = (hold: ((ids: string[]) => Promise<string[]>) | null) => {
		const steps: string[] = [];
		const repo = {
			save: async (coupon: Coupon) => (steps.push('save'), coupon),
			clearWelcome: async () => void steps.push('clear'),
		};
		const transactions = { withTransaction: async <T>(work: () => Promise<T>) => (steps.push('begin'), work()) };
		const tags = hold && { hold: async (ids: string[]) => (steps.push(`hold:${ids.join()}`), hold(ids)) };
		return { svc: new CouponsService(repo as never, null, transactions as never, tags as never), steps };
	};

	it('holds its tags in the save’s own transaction, so none is deleted from under it', async () => {
		const { svc, steps } = saving(async (ids) => ids);
		expect((await svc.create(byTags, 'adm')).scope).toMatchObject({
			kind: 'tags',
			tagIds: ['tag_puja', 'tag_silk'],
		});
		expect(steps).toEqual(['begin', 'hold:tag_puja,tag_silk', 'save']);
	});

	it('is refused, unsaved, when one of its tags was deleted meanwhile', async () => {
		const { svc, steps } = saving(async () => ['tag_silk']);
		await expect(svc.create(byTags, 'adm')).rejects.toMatchObject({
			status: 400,
			response: { issues: [{ code: 'product_tag_missing', path: 'scope' }] },
		});
		expect(steps).not.toContain('save');
	});
});

describe('the welcome coupon mark (consent brief, 23 Dec 2026)', () => {
	const welcome = { ...(write as object), newsletterWelcome: true } as never;

	function withTransactions(save?: (coupon: Coupon) => Promise<Coupon>) {
		const steps: string[] = [];
		const stored = new Map<string, Coupon>();
		const repo = {
			findById: async (id: string) => stored.get(id) ?? null,
			save: vi.fn(
				save ??
					(async (coupon: Coupon) => {
						steps.push(`save:${coupon.newsletterWelcome}`);
						stored.set(coupon.id, coupon);
						return coupon;
					}),
			),
			clearWelcome: vi.fn(async (exceptId: string, by: string) => (steps.push(`clear:${by}`), [exceptId])),
		};
		const transactions = {
			withTransaction: vi.fn(async <T>(work: () => Promise<T>) => {
				steps.push('begin');
				return work();
			}),
		};
		return { svc: new CouponsService(repo as never, null, transactions as never), repo, steps, transactions };
	}

	it('moves the mark in one transaction when a coupon is saved with it', async () => {
		const { svc, steps } = withTransactions();
		const made = await svc.create(welcome, 'adm');
		expect(steps).toEqual(['begin', 'clear:adm', 'save:true']);
		await svc.update(made.id, { ...(welcome as object), revision: 0 } as never, null);
		expect(steps.slice(3)).toEqual(['begin', 'clear:system', 'save:true']);
	});

	it('leaves the mark where it is for an ordinary coupon, and moves it for a service made by hand as well', async () => {
		const { svc, steps } = withTransactions();
		await svc.create(write, 'adm');
		expect(steps).toEqual(['begin', 'save:false']);
		const plain = setup();
		expect((await plain.svc.create(welcome, 'adm')).newsletterWelcome).toBe(true);
	});

	it('tells the second of two staff saving a welcome coupon at once to reload', async () => {
		const { svc } = withTransactions(async () => {
			throw new WelcomeCouponTakenError();
		});
		const refusal = await svc.create(welcome, 'adm').catch((error: ConflictException) => error);
		expect(refusal).toBeInstanceOf(ConflictException);
		expect((refusal as ConflictException).getResponse()).toMatchObject({
			issues: [expect.objectContaining({ code: 'welcome_coupon_taken', path: 'newsletterWelcome' })],
		});
	});
});
