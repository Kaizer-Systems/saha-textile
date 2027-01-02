import { randomBytes } from 'node:crypto';

import { EDocSettings, InsightSettings, Location, OrderRoutingSettings } from '@saha-textile/contracts';
import type { GiftCardDesign, GiftCardOccasion } from '@saha-textile/contracts';
import type { EDocSecrets, TransactionContext } from '@saha-textile/core-domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { connectMongo, disconnectMongo } from '../src/connection';
import { MongoContentBlockRepository } from '../src/repositories/content-block.repository';
import { MongoDocumentFormatRepository } from '../src/repositories/document-format.repository';
import { MongoEDocKeyStore, MongoEDocRepository } from '../src/repositories/edocs.repository';
import { MongoGiftCardDesignRepository } from '../src/repositories/gift-card.repository';
import { MongoInsightsRepository } from '../src/repositories/insights.repository';
import { MongoLocationRepository } from '../src/repositories/location.repository';
import { MongoSiteSettingsRepository } from '../src/repositories/site-settings.repository';
import { MongoTransactionManager } from '../src/transaction-manager';

import { hasMongoEnv, runPrefix } from './mongo-test-env';

/**
 * A setting and its line in the audit trail are saved in one step: what each store reads and writes with the step's
 * context belongs to the step, so nothing of it stays when the step stops. Every step here is stopped on purpose, so
 * the suites that run beside this one never see its rows.
 */
describe.skipIf(!hasMongoEnv())('settings saved in a step (integration, rs0)', () => {
	const P = runPrefix('step');
	const at = '2026-12-31T06:30:00.000Z';

	beforeAll(async () => {
		await connectMongo();
	});
	afterAll(async () => {
		await disconnectMongo();
	});

	/** Runs the work in a step and then stops it, as a line that can't be written does. */
	const stopped = async (work: (step: TransactionContext) => Promise<void>): Promise<void> => {
		const step = new MongoTransactionManager().withTransaction(async (context) => {
			await work(context);
			throw new Error('the line was not written');
		});
		await expect(step).rejects.toThrow('the line was not written');
	};

	it('a site setting', async () => {
		const repo = new MongoSiteSettingsRepository();
		const value = OrderRoutingSettings.parse({ updatedAt: at, updatedBy: `${P}staff` });
		await stopped(async (step) => {
			await repo.set('orders.routing', value, step);
			expect(await repo.get('orders.routing', step)).toEqual(value);
			expect(await repo.get('orders.routing')).not.toEqual(value);
			// With the moment of this save, which nobody outside the step sees yet.
			const mine = await repo.stored('orders.routing', step);
			expect(mine).toEqual({ value, updatedAt: expect.stringMatching(/^\d{4}-.*Z$/) });
			expect((await repo.stored('orders.routing')).updatedAt).not.toBe(mine.updatedAt);
		});
		expect(await repo.get('orders.routing')).not.toEqual(value);
	});

	it('a banner, saved and removed', async () => {
		const repo = new MongoContentBlockRepository();
		const block = {
			id: `${P}banner`,
			key: `${P}banner`,
			ownerType: 'category',
			ownerId: `${P}owner`,
			position: 'category_banner',
			slot: 'main',
			images: { desktop: 'd', tablet: null, phone: null },
			containsText: false,
			localeImages: {},
			heading: {},
			subheading: {},
			ctaLabel: {},
			link: null,
			alt: {},
			status: 'draft',
			startsAt: null,
			endsAt: null,
		} as never;
		await stopped(async (step) => {
			await repo.save(block, step);
			expect((await repo.findByKey(`${P}banner`, step))?.id).toBe(`${P}banner`);
			expect(await repo.findByKey(`${P}banner`)).toBeNull();
			await repo.deleteByKey(`${P}banner`, step);
			expect(await repo.findByKey(`${P}banner`, step)).toBeNull();
			await repo.save(block, step);
		});
		expect(await repo.findByKey(`${P}banner`)).toBeNull();
	});

	it('a document format, made, changed, switched on and removed', async () => {
		const repo = new MongoDocumentFormatRepository();
		const format = (name: string, over: Record<string, unknown> = {}) =>
			({
				id: `${P}${name}`,
				doc: `${P}doc`,
				name,
				paper: 'a4',
				output: 'pdf',
				active: false,
				blocks: [],
				version: 1,
				createdAt: at,
				updatedAt: at,
				createdBy: null,
				updatedBy: null,
				...over,
			}) as never;
		await stopped(async (step) => {
			await repo.create(format('old', { active: true }), step);
			await repo.create(format('new'), step);
			expect((await repo.update(format('new', { paper: 'a5' }), 1, step))?.version).toBe(2);
			expect(await repo.update(format('new'), 1, step)).toBeNull();
			const switched = await repo.switchOn(`${P}new`, `${P}staff`, step);
			expect(switched).toMatchObject({ on: { id: `${P}new`, active: true }, off: { id: `${P}old` } });
			expect(await repo.switchOn(`${P}none`, `${P}staff`, step)).toBeNull();
			await repo.remove(`${P}old`, step);
			expect(await repo.findById(`${P}old`, step)).toBeNull();
			const ours = (await repo.list(step)).filter((row) => row.id.startsWith(P));
			expect(ours.map((row) => row.id)).toEqual([`${P}new`]);
			expect(await repo.findById(`${P}new`)).toBeNull();
		});
		expect((await repo.list()).filter((row) => row.id.startsWith(P))).toEqual([]);
	});

	it('the e-invoice settings, and the keys of a path', async () => {
		const repo = new MongoEDocRepository();
		const GSTIN = '19ZZZZZ0000Z1ZN'; // no other suite's
		const [current, previous] = [randomBytes(32), randomBytes(32)];
		const keys = new MongoEDocKeyStore(current, previous);
		const settings = EDocSettings.parse({ gstin: GSTIN, updatedAt: at });
		const [one, two] = ['one', 'two'].map((clientId) => ({
			password: null,
			clientId,
			clientSecret: null,
			publicKeyPem: null,
		})) as [EDocSecrets, EDocSecrets];
		await stopped(async (step) => {
			await repo.saveSettings(settings, null, step);
			expect((await repo.getSettings(GSTIN, step))?.updatedAt).toBe(at);
			expect(await repo.getSettings(GSTIN)).toBeNull();
			// Kept under the key before a planned change: the read seals it again under the new one, in the same step.
			await new MongoEDocKeyStore(previous).put(GSTIN, 'provider', one, step);
			expect(await keys.get(GSTIN, 'provider', step)).toEqual(one);
			expect(await new MongoEDocKeyStore(current).get(GSTIN, 'provider', step)).toEqual(one);
			expect(await keys.get(GSTIN, 'provider')).toBeNull();
			await keys.remove(GSTIN, 'provider', step);
			expect(await keys.get(GSTIN, 'provider', step)).toBeNull();
			await keys.put(GSTIN, 'provider', two, step);
		});
		expect(await repo.getSettings(GSTIN)).toBeNull();
		expect(await keys.get(GSTIN, 'provider')).toBeNull();
	});

	it("a gift card's occasions, designs and settings", async () => {
		const repo = new MongoGiftCardDesignRepository();
		const occasion = (name: string, position: number): GiftCardOccasion => ({
			id: `${P}${name}`,
			name: { en: name, bn: name },
			kind: 'festival',
			season: { from: '2026-09-15', to: '2026-10-25', everyYear: true },
			live: true,
			position,
			createdAt: at,
			updatedAt: at,
		});
		const design = (name: string, position: number): GiftCardDesign => ({
			id: `${P}${name}`,
			occasionId: `${P}puja`,
			name: {},
			textTone: 'light',
			wordsSide: 'left',
			live: true,
			position,
			art: null,
			history: [],
			createdAt: at,
			updatedAt: at,
		});
		const settings = {
			sellOnWebsite: true,
			validityMonths: 12 as const,
			amountsINR: [1_234],
			minINR: 500,
			maxINR: 50_000,
			updatedAt: at,
			updatedBy: `${P}staff`,
		};
		await stopped(async (step) => {
			await repo.insertOccasion(occasion('puja', 0), step);
			await repo.insertOccasion(occasion('wedding', 1), step);
			await repo.saveOccasion({ ...occasion('puja', 0), live: false }, step);
			expect((await repo.getOccasion(`${P}puja`, step))?.live).toBe(false);
			await repo.reorderOccasions([`${P}wedding`, `${P}puja`], step);
			const occasions = (await repo.listOccasions(step)).filter((row) => row.id.startsWith(P));
			expect(occasions.map((row) => row.id)).toEqual([`${P}wedding`, `${P}puja`]);
			await repo.insert(design('a', 0), step);
			await repo.insert(design('b', 1), step);
			await repo.save({ ...design('a', 0), live: false }, step);
			expect((await repo.get(`${P}a`, step))?.live).toBe(false);
			await repo.reorder([`${P}b`, `${P}a`], step);
			expect((await repo.list(`${P}puja`, step)).map((row) => row.id)).toEqual([`${P}b`, `${P}a`]);
			await repo.saveSettings(settings, step);
			expect(await repo.settings(step)).toEqual(settings);
			expect(await repo.settings()).not.toEqual(settings);
			expect(await repo.get(`${P}a`)).toBeNull();
		});
		expect(await repo.getOccasion(`${P}puja`)).toBeNull();
		expect(await repo.list(`${P}puja`)).toEqual([]);
		expect(await repo.settings()).not.toEqual(settings);
	});

	it("the reports' settings", async () => {
		const repo = new MongoInsightsRepository();
		const by = `${P}staff`;
		await stopped(async (step) => {
			const { updatedAt: _at, updatedBy: _by, ...input } = InsightSettings.parse(await repo.settings(step));
			const saved = await repo.saveSettings(input, by, new Date(at), step);
			expect(saved).toMatchObject({ revision: input.revision + 1, updatedBy: by });
			expect(await repo.settings(step)).toEqual(saved);
			expect((await repo.settings()).updatedBy).not.toBe(by);
		});
		expect((await repo.settings()).updatedBy).not.toBe(by);
	});

	it('a location, made and changed, with the dated version each save keeps', async () => {
		const repo = new MongoLocationRepository();
		const location = Location.parse({
			id: `${P}shop`,
			name: 'Step store',
			shortCode: `S${P.slice(-5, -1)}`.toUpperCase(),
			stateCode: '19',
			createdAt: at,
			updatedAt: at,
		});
		await stopped(async (step) => {
			await repo.save(location, null, {}, step);
			await repo.save({ ...location, name: 'Renamed', updatedAt: '2026-12-31T06:31:00.000Z' }, at, {}, step);
			expect((await repo.get(`${P}shop`, step))?.name).toBe('Renamed');
			expect(await repo.get(`${P}shop`)).toBeNull();
		});
		expect(await repo.get(`${P}shop`)).toBeNull();
	});
});
