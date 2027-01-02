import {
	type GiftCardChoice,
	type GiftCardDesign,
	type GiftCardOccasion,
	type GiftCardSeason,
	GiftCardSettings,
} from '@saha-textile/contracts';
import type { GiftCardDesignRepository } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { GiftCardCatalogueService } from '../src/gift-cards/gift-card-catalogue.service';
import { GiftCardCodes } from '../src/gift-cards/gift-card-codes';
import { dateRulesCopy } from './date-rules-copy';
import { refusedDay } from './date-rules-memory';
import { CODE_CONFIG } from './gift-card-store';

/** The gift card product: settings, occasions and their designs, the shop's page, a card in the bag. */

const NOW = new Date('2026-10-01T05:00:00.000Z');
const refusal = (code: string) => ({ response: { issues: [expect.objectContaining({ code })] } });

class MemoryDesigns implements GiftCardDesignRepository {
	occasions: GiftCardOccasion[] = [];
	designs: GiftCardDesign[] = [];
	saved: GiftCardSettings | null = null;
	async listOccasions() {
		return [...this.occasions].sort((a, b) => a.position - b.position);
	}
	async getOccasion(id: string) {
		return this.occasions.find((o) => o.id === id) ?? null;
	}
	async insertOccasion(occasion: GiftCardOccasion) {
		this.occasions.push(occasion);
		return occasion;
	}
	async saveOccasion(occasion: GiftCardOccasion) {
		this.occasions = this.occasions.map((o) => (o.id === occasion.id ? occasion : o));
		return occasion;
	}
	async reorderOccasions(ids: readonly string[]) {
		for (const o of this.occasions) o.position = ids.indexOf(o.id);
	}
	async list(occasionId?: string) {
		const these = this.designs.filter((d) => !occasionId || d.occasionId === occasionId);
		return these.sort((a, b) => a.position - b.position);
	}
	async get(id: string) {
		return this.designs.find((d) => d.id === id) ?? null;
	}
	async insert(design: GiftCardDesign) {
		this.designs.push(design);
		return design;
	}
	async save(design: GiftCardDesign) {
		this.designs = this.designs.map((d) => (d.id === design.id ? design : d));
		return design;
	}
	async namesFile(key: string) {
		return JSON.stringify(this.designs).includes(key);
	}
	async reorder(ids: readonly string[]) {
		for (const d of this.designs) d.position = ids.indexOf(d.id);
	}
	async settings() {
		return this.saved;
	}
	async saveSettings(settings: GiftCardSettings) {
		this.saved = settings;
		return settings;
	}
}

/** A change as its form sends it, over the occasion or design as it stands. */
const over = <T extends object>(store: MemoryDesigns, id: string, write: T) => ({
	...write,
	expectedUpdatedAt: [...store.occasions, ...store.designs].find((row) => row.id === id)?.updatedAt ?? null,
});

/** A picture as it was made; its version is given when it is saved. */
const art = { assetId: 'a', masterKey: 'm', width: 2048, height: 1292, sizes: [], at: 'x', by: null };

async function setup() {
	const store = new MemoryDesigns();
	const currency = {
		convert: vi.fn(async (_amount: number, code: string) => {
			if (code === 'USD') return { rateFromINR: 0.0118, markupPercent: 6 };
			if (code === 'IDR') return { rateFromINR: 190, markupPercent: 0 };
			throw new Error('Currency not found');
		}),
	};
	// The address book's mobile lengths: the United Kingdom's numbers have 10 digits; +999 is unknown to the data.
	const geo = { mobileLengths: vi.fn(async (code: string) => (code === '44' ? [10] : null)) };
	const refuseMobile = vi.fn(async () => undefined);
	const planning = { now: {} as { horizonMonths?: number } };
	const dates = dateRulesCopy(planning);
	const service = new GiftCardCatalogueService(store, currency as never, geo, { refuseMobile }, dates);
	const puja = await service.addOccasion(
		{
			name: { en: 'Durga Puja', bn: 'দুর্গাপূজা' },
			kind: 'festival',
			season: { from: '2026-09-15', to: '2026-10-25', everyYear: true },
			live: true,
		},
		null,
		NOW,
	);
	const plain = await service.addOccasion(
		{ name: { en: 'Plain' }, kind: 'any_time', season: null, live: true },
		null,
		NOW,
	);
	const dhunuchi = await service.addDesign(
		{
			occasionId: puja.id,
			name: { en: 'Dhunuchi', bn: 'ধুনুচি' },
			textTone: 'light',
			wordsSide: 'left',
			live: true,
		},
		null,
		NOW,
		{ id: 'gcd_dhunuchi', art },
	);
	const bare = await service.addDesign(
		{ occasionId: plain.id, name: {}, textTone: 'dark', wordsSide: 'left', live: true },
		null,
		NOW,
		{ id: 'gcd_bare', art },
	);
	return {
		planning,
		store,
		currency,
		geo,
		service,
		puja,
		plain,
		dhunuchi,
		bare,
	};
}

const choice = (over: Partial<GiftCardChoice>): GiftCardChoice => ({
	designId: 'x',
	amount: 5_000,
	currency: 'INR',
	delivery: 'send',
	recipientName: 'Riya',
	recipientContact: 'riya@example.com',
	recipientMobile: { countryCallingCode: '91', number: '9830012345' },
	message: 'Shubho Bijoya',
	fromName: 'Ananya',
	sendAt: null,
	...over,
});

describe('Settings › Gift cards', () => {
	it('reads the approved defaults until saved, then the saved rules with chips in order', async () => {
		const { service } = await setup();
		expect(await service.settings()).toMatchObject({ validityMonths: 12, minINR: 500, maxINR: 50_000 });
		const saved = await service.saveSettings(
			{
				sellOnWebsite: false,
				validityMonths: 24,
				amountsINR: [5_000, 1_000, 5_000],
				minINR: 500,
				maxINR: 50_000,
				expectedUpdatedAt: null,
			},
			'adm_1',
			NOW,
		);
		expect(saved).toMatchObject({ amountsINR: [1_000, 5_000], updatedBy: 'adm_1', updatedAt: NOW.toISOString() });
		expect(saved).not.toHaveProperty('expectedUpdatedAt');
		expect((await service.settings()).sellOnWebsite).toBe(false);
		// The page as somebody else read it before that save.
		const older = { ...GiftCardSettings.parse({}), expectedUpdatedAt: null };
		await expect(service.saveSettings(older, 'adm_2', NOW)).rejects.toMatchObject({
			response: { issues: [{ code: 'stale_revision', path: 'expectedUpdatedAt' }] },
		});
		expect(await service.settings()).toEqual(saved);
	});
});

describe('the season of an occasion', () => {
	const write = (season: GiftCardSeason | null, live = true) =>
		({ name: { en: 'Wedding' }, kind: 'life_event', season, live }) as const;
	const oneYear = (from: string, to: string): GiftCardSeason => ({ from, to, everyYear: false });

	it('for one year lies no further ahead than plans go, and any year back', async () => {
		const { service, store } = await setup();
		const sent = (season: GiftCardSeason) => refusedDay(service.addOccasion(write(season), null, NOW));
		expect(await sent(oneYear('2026-10-10', '2027-10-01'))).toBe('taken');
		expect(await sent(oneYear('2019-10-01', '2019-10-30'))).toBe('taken');
		expect(await sent(oneYear('2027-09-20', '2027-10-02'))).toMatchObject({
			code: 'date_beyond_horizon',
			path: 'season.to',
			last: '2027-10-01',
		});
		expect(await sent(oneYear('2062-10-01', '2062-10-30'))).toEqual({
			code: 'date_beyond_horizon',
			path: 'season.from',
			field: 'occasionSeason.from',
			sent: '2062-10-01',
			first: undefined,
			last: '2027-10-01',
		});
		expect(store.occasions).toHaveLength(4);
	});

	it('that comes back every year takes any day, and is judged once it is for one year only', async () => {
		const { service, store, puja } = await setup();
		const save = (season: GiftCardSeason | null, live?: boolean) =>
			refusedDay(service.updateOccasion(puja.id, over(store, puja.id, write(season, live)), null, NOW));
		const far = { from: '2062-10-01', to: '2062-10-30' };
		expect(await save({ ...far, everyYear: true })).toBe('taken');
		expect(await save({ ...far, everyYear: false })).toMatchObject({ path: 'season.from' });
		expect(await save(null)).toBe('taken');
	});

	it('saved long ago stays while its days are left alone, switched on or off', async () => {
		const { service, store, plain } = await setup();
		const kept = oneYear('2062-10-01', '2062-10-30');
		await store.saveOccasion({ ...plain, season: kept });
		const save = (season: GiftCardSeason, live: boolean) =>
			refusedDay(service.updateOccasion(plain.id, over(store, plain.id, write(season, live)), null, NOW));
		expect(await save(kept, false)).toBe('taken');
		expect(await save({ ...kept, to: '2062-10-31' }, true)).toMatchObject({ path: 'season.to' });
	});
});

describe('occasions and their designs', () => {
	it('adds, changes and orders occasions and designs, and refuses ones that don’t exist', async () => {
		const { service, store, puja, plain, dhunuchi } = await setup();
		expect((await service.listOccasions()).map((o) => o.id)).toEqual([puja.id, plain.id]);
		await service.reorderOccasions({ ids: [plain.id, puja.id], expectedIds: [puja.id, plain.id] }, null);
		expect((await service.listOccasions()).map((o) => o.id)).toEqual([plain.id, puja.id]);
		const changed = await service.updateOccasion(
			puja.id,
			over(store, puja.id, { name: { en: 'Durga Pujo' }, kind: 'festival', season: null, live: false }),
			null,
			NOW,
		);
		expect(changed).toMatchObject({ name: { en: 'Durga Pujo' }, live: false, season: null });
		await expect(
			service.updateOccasion(
				'missing',
				over(store, 'missing', { name: { en: 'x' }, kind: 'any_time', season: null, live: true }),
				null,
			),
		).rejects.toMatchObject(refusal('gift_card_occasion_not_found'));
		const second = await service.addDesign(
			{
				occasionId: puja.id,
				name: {},
				textTone: 'dark',
				wordsSide: 'left',
				live: false,
			},
			null,
		);
		expect(second.position).toBe(1);
		await service.reorderDesigns({ ids: [second.id, dhunuchi.id], expectedIds: [dhunuchi.id, second.id] }, null);
		expect((await service.listDesigns(puja.id)).find((d) => d.id === second.id)?.position).toBe(0);
		expect((await service.listDesigns()).length).toBe(3);
		const moved = await service.updateDesign(
			second.id,
			over(store, second.id, {
				occasionId: plain.id,
				name: { en: 'Swirl' },
				textTone: 'light',
				wordsSide: 'left',
				live: true,
			}),
			null,
		);
		expect(moved).toMatchObject({ occasionId: plain.id, name: { en: 'Swirl' } });
		await expect(
			service.updateDesign(
				'missing',
				over(store, 'missing', {
					occasionId: plain.id,
					name: {},
					textTone: 'light',
					wordsSide: 'left',
					live: true,
				}),
				null,
			),
		).rejects.toMatchObject(refusal('gift_card_design_not_found'));
		await expect(
			service.addDesign(
				{ occasionId: 'missing', name: {}, textTone: 'light', wordsSide: 'left', live: true },
				null,
			),
		).rejects.toMatchObject(refusal('gift_card_occasion_not_found'));
		expect(store.designs).toHaveLength(3);
	});

	it('gives a design’s picture the next version in the save that brings it, and refuses an older copy whole', async () => {
		const { service, dhunuchi } = await setup();
		expect(dhunuchi).toMatchObject({ id: 'gcd_dhunuchi', art: { ...art, version: 1 }, history: [] });
		const { occasionId, name, textTone, wordsSide, live, updatedAt } = dhunuchi;
		const write = { occasionId, name, textTone, wordsSide, live, expectedUpdatedAt: updatedAt };
		const later = new Date(NOW.getTime() + 60_000);
		const red = { ...art, masterKey: 'red' };
		const changed = await service.updateDesign(dhunuchi.id, { ...write, name: { en: 'Red' } }, null, later, red);
		expect(changed).toMatchObject({ name: { en: 'Red' }, art: { masterKey: 'red', version: 2 } });
		expect(changed.history).toEqual([{ ...art, version: 1 }]);
		expect(changed).not.toHaveProperty('expectedUpdatedAt');
		await expect(
			service.updateDesign(dhunuchi.id, { ...write, name: { en: 'Gold' } }, null, later, art),
		).rejects.toMatchObject({ status: 409, ...refusal('stale_revision') });
		expect(await service.design(dhunuchi.id)).toEqual(changed);
		// Without a picture the art stays as it is.
		const again = { ...write, expectedUpdatedAt: changed.updatedAt, live: false };
		expect(await service.updateDesign(dhunuchi.id, again, null)).toMatchObject({ live: false, art: changed.art });
	});

	it('refuses an occasion, a design or an order changed from an older copy, and keeps what somebody else saved', async () => {
		const { service, store, puja, plain, dhunuchi } = await setup();
		const older = { status: 409, ...refusal('stale_revision') };
		const mine = { name: { en: 'Mine' }, kind: 'festival' as const, season: null, live: true };
		const first = over(store, puja.id, mine);
		const later = new Date(NOW.getTime() + 60_000);
		await service.updateOccasion(puja.id, first, null, later);
		await expect(service.updateOccasion(puja.id, { ...first, name: { en: 'Theirs' } }, null)).rejects.toMatchObject(
			older,
		);
		expect((await service.listOccasions())[0]?.name).toEqual({ en: 'Mine' });

		const { name, textTone, wordsSide, live } = dhunuchi;
		const design = over(store, dhunuchi.id, { occasionId: puja.id, name, textTone, wordsSide, live });
		await service.updateDesign(dhunuchi.id, { ...design, name: { en: 'Mine' } }, null, later);
		await expect(
			service.updateDesign(dhunuchi.id, { ...design, name: { en: 'Theirs' } }, null),
		).rejects.toMatchObject(older);
		expect((await service.design(dhunuchi.id)).name).toEqual({ en: 'Mine' });

		const swap = { ids: [plain.id, puja.id], expectedIds: [puja.id, plain.id] };
		await service.reorderOccasions(swap, null);
		await expect(service.reorderOccasions(swap, null)).rejects.toMatchObject(older);
		const designs = (await service.listDesigns()).map(({ id }) => id);
		const turned = { ids: [...designs].reverse(), expectedIds: designs };
		await service.reorderDesigns(turned, null);
		await expect(service.reorderDesigns(turned, null)).rejects.toMatchObject(older);
	});
});

describe('the shop’s gift card page', () => {
	it('lists occasions in season first, each with its live designs that have art, in the page’s language', async () => {
		const { service, plain, dhunuchi } = await setup();
		await service.addDesign(
			{ occasionId: plain.id, name: {}, textTone: 'light', wordsSide: 'left', live: true },
			null,
		);
		const page = await service.shopPage('bn', NOW);
		expect(page).toMatchObject({
			onSale: true,
			validUntil: '2027-10-01',
			sendUntil: '2026-12-30T18:29:59.999Z',
			sendWithinDays: 90,
			buyerRefundDays: 7,
		});
		expect(page.occasions.map((o) => [o.name, o.inSeason, o.designs.map((d) => d.name)])).toEqual([
			['দুর্গাপূজা', true, ['ধুনুচি']],
			['Plain', false, ['']],
		]);
		expect(page.occasions[0]?.designs[0]).toMatchObject({ id: dhunuchi.id, textTone: 'light', sizes: [] });
	});
});

describe('a gift card in the bag', () => {
	it('prices a card: the design’s name after the occasion’s, the rupees it holds', async () => {
		const { service, dhunuchi, bare } = await setup();
		const priced = await service.price(
			choice({ designId: dhunuchi.id, sendAt: '2026-10-12T02:30:00.000Z' }),
			'bn',
			NOW,
		);
		expect(priced.view).toMatchObject({
			designName: 'দুর্গাপূজা · ধুনুচি',
			amountINR: 5_000,
			recipientContact: 'riya@example.com',
			recipientMobile: { countryCallingCode: '91', number: '9830012345' },
		});
		// Give it yourself keeps no mobile on the bag line.
		expect(
			(await service.price(choice({ designId: bare.id, delivery: 'self', recipientContact: '' }), 'en', NOW)).view
				.recipientMobile,
		).toBeNull();
		expect((await service.price(choice({ designId: bare.id }), 'en', NOW)).view.designName).toBe('Plain');
	});

	it('goes from now to 90 days ahead in India, or as far as plans go, and to no other moment', async () => {
		const { service, dhunuchi, planning } = await setup();
		const at = async (sendAt: string) =>
			service.price(choice({ designId: dhunuchi.id, sendAt }), 'en', NOW).then(
				({ view }) => view.sendAt,
				(error: { response: { issues: Record<string, unknown>[] } }) => error.response.issues[0],
			);
		// 1 October 2026, 10:30 in India: until 30 December, the ninetieth day, is over there.
		expect(await at('2026-10-01T05:01:00.000Z')).toBe('2026-10-01T05:01:00.000Z');
		expect(await at('2026-12-30T18:29:00.000Z')).toBe('2026-12-30T18:29:00.000Z');
		const beyond = (sent: string, last: string, code = 'date_beyond_own_limit') => ({
			code,
			path: 'sendAt',
			params: expect.objectContaining({ field: 'giftCard.sendAt', sent, last }),
		});
		// One minute into the next day, and the year typed wrong: 2062 for 2026.
		for (const sent of ['2026-12-30T18:30:00.000Z', '2062-12-26T02:30:00.000Z'])
			expect(await at(sent)).toMatchObject(beyond(sent, '2026-12-30T18:29:59.999Z'));
		expect(await at('2026-10-01T04:59:00.000Z')).toMatchObject({
			code: 'gift_card_send_time_past',
			path: 'sendAt',
			params: expect.objectContaining({ why: 'before_now' }),
		});
		// The company's own number, read each time: a horizon shorter than that counts at once, on the page as in the bag.
		planning.now = { horizonMonths: 2 };
		expect(await at('2026-12-02T02:30:00.000Z')).toMatchObject(
			beyond('2026-12-02T02:30:00.000Z', '2026-12-01T18:29:59.999Z', 'date_beyond_horizon'),
		);
		expect(await service.shopPage('en', NOW)).toMatchObject({
			sendUntil: '2026-12-01T18:29:59.999Z',
			sendWithinDays: null,
		});
	});

	it('is judged by the day of the order, however long it lay in the bag', async () => {
		const { service, dhunuchi } = await setup();
		const order = (sendAt: string) =>
			service.orderCard('line_1', choice({ designId: dhunuchi.id, sendAt })).then(
				(card) => card.sendAt,
				(error: { response: { issues: { code: string }[] } }) => error.response.issues[0]?.code,
			);
		vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
		try {
			// Ninety-one days ahead when it went into the bag of a page kept open, and ninety the next day.
			const sendAt = '2026-12-31T02:30:00.000Z';
			expect(await order(sendAt)).toBe('date_beyond_own_limit');
			vi.setSystemTime('2026-10-01T18:31:00.000Z');
			expect(await order(sendAt)).toBe(sendAt);
			// Fine when it was added, and gone by the day it is ordered.
			vi.setSystemTime('2026-12-31T02:31:00.000Z');
			expect(await order(sendAt)).toBe('gift_card_send_time_past');
		} finally {
			vi.useRealTimers();
		}
	});

	it('refuses a moment gone, cards off sale, a design not on show, and amounts not offered', async () => {
		const { service, store, dhunuchi, puja } = await setup();
		await expect(
			service.price(choice({ designId: dhunuchi.id, sendAt: '2026-10-01T04:59:00.000Z' }), 'en', NOW),
		).rejects.toMatchObject(refusal('gift_card_send_time_past'));
		// A printable card ignores a moment.
		expect(
			(
				await service.price(
					choice({ designId: dhunuchi.id, delivery: 'self', sendAt: '2020-01-01T00:00:00.000Z' }),
					'en',
					NOW,
				)
			).amountINR,
		).toBe(5_000);
		await expect(service.price(choice({ designId: 'missing' }), 'en', NOW)).rejects.toMatchObject(
			refusal('gift_card_design_unavailable'),
		);
		store.designs.push({ ...dhunuchi, id: 'orphan', occasionId: 'gone' });
		await expect(service.price(choice({ designId: 'orphan' }), 'en', NOW)).rejects.toMatchObject(
			refusal('gift_card_design_unavailable'),
		);
		const showPuja = (live: boolean) => {
			const write = { name: puja.name, kind: 'festival', season: null, live } as const;
			return service.updateOccasion(puja.id, over(store, puja.id, write), null);
		};
		store.designs.push({ ...dhunuchi, id: 'hidden', live: false });
		await expect(service.price(choice({ designId: 'hidden' }), 'en', NOW)).rejects.toMatchObject(
			refusal('gift_card_design_unavailable'),
		);
		store.designs.push({ ...dhunuchi, id: 'noart', art: null });
		await expect(service.price(choice({ designId: 'noart' }), 'en', NOW)).rejects.toMatchObject(
			refusal('gift_card_design_unavailable'),
		);
		await showPuja(false);
		await expect(service.price(choice({ designId: dhunuchi.id }), 'en', NOW)).rejects.toMatchObject(
			refusal('gift_card_design_unavailable'),
		);
		await showPuja(true);
		await expect(service.price(choice({ designId: dhunuchi.id, amount: 2_550 }), 'en', NOW)).rejects.toMatchObject({
			response: {
				issues: [
					expect.objectContaining({
						code: 'gift_card_hundreds',
						params: { below: 2_500, above: 2_600, minINR: 500, maxINR: 50_000 },
					}),
				],
			},
		});
		await expect(service.price(choice({ designId: dhunuchi.id, amount: 60_000 }), 'en', NOW)).rejects.toMatchObject(
			refusal('gift_card_above_max'),
		);
		await service.saveSettings(
			{
				sellOnWebsite: false,
				validityMonths: 12,
				amountsINR: [1_000],
				minINR: 500,
				maxINR: 50_000,
				expectedUpdatedAt: (await service.settings()).updatedAt,
			},
			null,
		);
		await expect(service.price(choice({ designId: dhunuchi.id }), 'en', NOW)).rejects.toMatchObject(
			refusal('gift_card_not_on_sale'),
		);
	});

	it('holds the rupee value of hundreds typed in another currency, converting back exactly', async () => {
		const { service, dhunuchi } = await setup();
		const inr = await service.rupeesOf(100, 'USD');
		expect(Math.round(inr * 0.0118 * 1.06 * 100) / 100).toBe(100);
		expect(
			(await service.price(choice({ designId: dhunuchi.id, amount: 100, currency: 'USD' }), 'en', NOW)).amountINR,
		).toBe(inr);
		expect(await service.rupeesOf(100, 'IDR')).toBe(0.53);
		// 1,900,000.95 rupiah at 190 to the rupee is ₹10,000.005: ₹10,000.01, half up (owner money rule, 19 Dec 2026).
		expect(await service.rupeesOf(1_900_000.95, 'IDR')).toBe(10_000.01);
		await expect(service.rupeesOf(100, 'XXX')).rejects.toMatchObject(refusal('currency_unknown'));
		expect(await service.rupeesOf(700, 'INR')).toBe(700);
	});

	it('freezes the card an order line becomes: the art version, names in every language, the email and mobile', async () => {
		const { service, dhunuchi, bare } = await setup();
		// A send time a month ahead of the real clock (orderCard reads it): a fixed date went stale on 20 Dec 2026.
		const later = new Date(Date.now() + 30 * 86_400_000).toISOString();
		const card = await service.orderCard('line_1', choice({ designId: dhunuchi.id, sendAt: later }));
		expect(card).toMatchObject({
			lineId: 'line_1',
			designVersion: 1,
			designName: { en: 'Durga Puja · Dhunuchi', bn: 'দুর্গাপূজা · ধুনুচি' },
			recipientEmail: 'riya@example.com',
			// E.164, as the SMS takes it (owner, 23 Dec 2026, question h).
			recipientMobile: '+919830012345',
			sendAt: later,
			cardId: null,
		});
		const plain = await service.orderCard(
			'line_2',
			choice({
				designId: bare.id,
				recipientContact: ' riya@example.com ',
				recipientMobile: { countryCallingCode: '44', number: '7700900123' },
			}),
		);
		expect(plain).toMatchObject({
			recipientEmail: 'riya@example.com',
			recipientMobile: '+447700900123',
			designName: { en: 'Plain' },
		});
		const self = await service.orderCard(
			'line_3',
			choice({ designId: bare.id, delivery: 'self', recipientContact: '', sendAt: '2030-01-01T00:00:00.000Z' }),
		);
		expect(self).toMatchObject({ recipientEmail: null, recipientMobile: null, sendAt: null });
	});

	it('always goes by email: a bag line kept with a mobile number in its place, or nothing, never becomes a card', async () => {
		const { service, bare } = await setup();
		const needed = refusal('gift_card_recipient_contact_needed');
		await expect(
			service.orderCard('line_5', choice({ designId: bare.id, recipientContact: '90000 00001' })),
		).rejects.toMatchObject(needed);
		await expect(service.price(choice({ designId: bare.id, recipientContact: ' ' }), 'en')).rejects.toMatchObject(
			needed,
		);
	});

	it('needs their mobile too: 10 digits from 6 to 9 in India, a length its country has abroad', async () => {
		const { service, bare, geo } = await setup();
		const mobile = (countryCallingCode: string, number: string) =>
			choice({ designId: bare.id, recipientMobile: { countryCallingCode, number } });
		// A bag line kept from before the mobile came back (23 Dec 2026) has none: it is chosen again before payment.
		const kept = { ...choice({ designId: bare.id }), recipientMobile: undefined } as unknown as GiftCardChoice;
		await expect(service.price(kept, 'en', NOW)).rejects.toMatchObject(
			refusal('gift_card_recipient_mobile_needed'),
		);
		await expect(
			service.orderCard('line_6', choice({ designId: bare.id, recipientMobile: null })),
		).rejects.toMatchObject(refusal('gift_card_recipient_mobile_needed'));
		for (const number of ['5830012345', '983001234', '98300123456'])
			await expect(service.price(mobile('91', number), 'en', NOW)).rejects.toMatchObject(
				refusal('gift_card_recipient_mobile_india'),
			);
		await expect(service.price(mobile('44', '770090012'), 'en', NOW)).rejects.toMatchObject(
			refusal('gift_card_recipient_mobile_abroad'),
		);
		expect((await service.price(mobile('44', '7700900123'), 'en', NOW)).view.recipientMobile).toEqual({
			countryCallingCode: '44',
			number: '7700900123',
		});
		// A calling code the data doesn't know is let through, as the address book does.
		expect((await service.price(mobile('999', '12345'), 'en', NOW)).amountINR).toBe(5_000);
		expect(geo.mobileLengths).toHaveBeenCalledWith('999');
		// An Indian number never asks the data; nor does a printable card.
		geo.mobileLengths.mockClear();
		await service.price(mobile('91', '6000000000'), 'en', NOW);
		await service.price(
			choice({ designId: bare.id, delivery: 'self', recipientContact: '', recipientMobile: null }),
			'en',
			NOW,
		);
		expect(geo.mobileLengths).not.toHaveBeenCalled();
	});
});

describe('gift card codes', () => {
	const codes = new GiftCardCodes(CODE_CONFIG);

	it('makes long readable codes, keyed hashes, and seals that open under the current or previous key', () => {
		const bytes = vi.fn((size: number) =>
			bytes.mock.calls.length === 1 ? new Uint8Array(size).fill(250) : new Uint8Array(size),
		);
		expect(codes.newCode(bytes as never)).toBe('2222222222222222');
		expect(codes.newCode()).toHaveLength(16);
		const code = codes.newCode();
		expect(codes.candidates(code)[0]).toBe(codes.hash(code));
		const sealed = codes.seal(code);
		expect(sealed).toMatch(/^v1\./);
		expect(codes.unseal(sealed)).toBe(code);
		expect(codes.unseal('nope')).toBeNull();
		expect(codes.unseal('v1.aaaa.bbbb.cccc')).toBeNull();
		const rotated = new GiftCardCodes({
			cookies: {
				csrfSecret: 'new-secret',
				csrfSecretPrevious: 'gift-card-test-secret-0123456789abcdefghijklmnopqrstuvwxyz',
			},
			jwt: { refreshSecret: 'r' },
		} as never);
		expect(rotated.unseal(sealed)).toBe(code);
		const noCsrf = new GiftCardCodes({
			cookies: {},
			jwt: { refreshSecret: 'r', refreshSecretPrevious: 'r' },
		} as never);
		expect(noCsrf.unseal(noCsrf.seal(code))).toBe(code);
		const jwtRotated = new GiftCardCodes({
			cookies: {},
			jwt: { refreshSecret: 'r2', refreshSecretPrevious: 'r' },
		} as never);
		expect(jwtRotated.unseal(noCsrf.seal(code))).toBe(code);
	});

	it('signs a card’s own link, and reads only a link it signed', () => {
		const link = codes.link('gc_1');
		expect(codes.cardOfLink(link)).toBe('gc_1');
		expect(codes.cardOfLink(`gc_2.${link.split('.')[1]}`)).toBeNull();
		expect(codes.cardOfLink('gc_1.short')).toBeNull();
		expect(codes.cardOfLink('nodot')).toBeNull();
		expect(codes.cardOfLink('.leading')).toBeNull();
	});
});
