import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { getMongoose, MongoAuditLogRepository, MongoGiftCardDesignRepository } from '@saha-textile/adapters-db-mongo';
import type { GiftCardArtUpload, GiftCardDesign, GiftCardOccasion } from '@saha-textile/contracts';
import type { GiftCardArtPort, StoragePort } from '@saha-textile/core-domain';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { GIFT_CARD_ART } from '../src/gift-cards/gift-card-tokens';
import { sweepUnusedUploads } from '../src/gift-cards/unused-uploads';
import { STORAGE_PORT } from '../src/infra/tokens';
import { canRun, OWNER_ID, shutDown } from './accuracy/boot';
import { ask, copiesOn, signIn, type SignedIn } from './accuracy/over-http';
import { formKey, savesOnce } from './accuracy/saves-once';

/**
 * A gift card design and its picture are one save: on two copies of the API over one database, with one storage between
 * them. What a save that failed had made in storage is gone, and the design is as it was.
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_gift_card_designs_test -- pnpm --filter @saha-textile/api exec vitest run test/gift-card-designs-replica-set.test.ts
 */
const DATABASE = 'saha_textile_gift_card_designs_test';
const DESIGNS = '/admin/gift-card-designs/designs';
const FACTS = { width: 2048, height: 1292, format: 'png' as const, unpackedBytes: 0 };

describe.skipIf(!canRun())('a gift card design saved with its picture', { timeout: 90_000 }, () => {
	let copies: [NestFastifyApplication, NestFastifyApplication];
	let person: SignedIn;
	let occasion: GiftCardOccasion;
	/** What lies in storage, by its address. */
	const files = new Map<string, Uint8Array>();
	/** When each upload reached storage. */
	const storedAt = new Map<string, Date>();
	/** What happens elsewhere while the next picture is being made. */
	let meanwhile: (() => Promise<unknown>) | null = null;

	beforeAll(async () => {
		copies = (await copiesOn(DATABASE, 2)) as typeof copies;
		vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-20T06:00:00.000Z') });
		person = await signIn(copies[0], OWNER_ID);
		for (const copy of copies) {
			const storage = copy.get<StoragePort>(STORAGE_PORT, { strict: false });
			vi.spyOn(storage, 'createSignedUploadUrl').mockImplementation(async ({ key }) => ({
				url: `https://${key}`,
			}));
			vi.spyOn(storage, 'getUrl').mockImplementation((key) => `https://files.saha-textile.test/${key}`);
			vi.spyOn(storage, 'upload').mockImplementation(async ({ key, body }) => {
				files.set(key, body);
				return { key, url: key };
			});
			vi.spyOn(storage, 'download').mockImplementation(async (key) => {
				const file = files.get(key);
				if (!file) throw new Error('no such object');
				return file;
			});
			vi.spyOn(storage, 'listKeys').mockImplementation(async function* (prefix) {
				for (const [key, { byteLength: bytes }] of files)
					if (key.startsWith(prefix)) yield { key, bytes, storedAt: storedAt.get(key) };
			});
			vi.spyOn(storage, 'delete').mockImplementation(async (key) => void files.delete(key));
			vi.spyOn(storage, 'deleteMany').mockImplementation(async (keys) =>
				keys.forEach((key) => files.delete(key)),
			);
			const art = copy.get<GiftCardArtPort>(GIFT_CARD_ART, { strict: false });
			vi.spyOn(art, 'inspect').mockResolvedValue(FACTS);
			vi.spyOn(art, 'size').mockResolvedValue(new Uint8Array([2]));
			vi.spyOn(art, 'master').mockImplementation(async () => {
				const now = meanwhile;
				meanwhile = null;
				await now?.();
				return new Uint8Array([1]);
			});
		}
		const puja = { name: { en: 'Puja', bn: 'পূজা' }, kind: 'any_time', season: null, live: true };
		const url = '/admin/gift-card-designs/occasions';
		occasion = (await ask(copies[0], person, { url, body: puja, headers: formKey() })).body as GiftCardOccasion;
	}, 300_000);
	afterEach(() => {
		meanwhile = null;
	});
	afterAll(async () => {
		vi.restoreAllMocks();
		vi.useRealTimers();
		await getMongoose().connection.dropDatabase();
		await copies[1].close();
		await shutDown(copies[0]);
	});

	/** A file chosen in the browser and put in storage: what the design's save names it by. */
	const chosen = async (): Promise<string> => {
		const url = '/admin/gift-card-designs/art/upload';
		const { body } = await ask(copies[0], person, { url, body: { contentType: 'image/png' } });
		const { key } = body as GiftCardArtUpload;
		files.set(key, new Uint8Array([3]));
		storedAt.set(key, new Date());
		return key;
	};
	const form = (more: object = {}) => ({
		occasionId: occasion.id,
		name: { en: 'Dhunuchi' },
		textTone: 'light',
		wordsSide: 'left',
		live: true,
		...more,
	});
	const add = (copy: 0 | 1, body: object, headers = formKey()) =>
		ask(copies[copy], person, { url: DESIGNS, body, headers });
	/** A change, from the copy the form was filled from. */
	const change = (copy: 0 | 1, from: GiftCardDesign, more: object) => {
		const body = form({ name: from.name, expectedUpdatedAt: from.updatedAt, ...more });
		return ask(copies[copy], person, { method: 'PUT', url: `${DESIGNS}/${from.id}`, body });
	};
	const later = () => vi.setSystemTime(Date.now() + 1_000);
	const named = (name: string) =>
		getMongoose().connection.db?.collection('giftCardDesigns').countDocuments({ 'name.en': name });
	const designs = async (): Promise<GiftCardDesign[]> => {
		const { body } = await ask(copies[1], person, { method: 'GET', url: '/admin/gift-card-designs' });
		return (body as { designs: GiftCardDesign[] }).designs;
	};
	const stored = async (id: string) => (await designs()).find((design) => design.id === id) as GiftCardDesign;
	const filesOf = (design: GiftCardDesign) =>
		[design.art, ...design.history].flatMap((art) =>
			art ? [art.assetId, art.masterKey, ...art.sizes.map(({ key }) => key)] : [],
		);
	/** Every file in storage is named by a design, but for the uploads that wait for theirs. */
	const nothingLeftOver = async () => {
		const made = [...files.keys()].filter((key) => !key.startsWith('gift-cards/uploads/'));
		expect(made.sort()).toEqual((await designs()).flatMap(filesOf).sort());
	};

	savesOnce(
		() => ({ copies, person }),
		[
			{
				route: 'POST /admin/gift-card-designs/designs',
				make: async () => ({ url: DESIGNS, body: form({ name: {}, artKey: await chosen() }) }),
				changed: (save) => ({ ...save, body: { ...(save.body as object), textTone: 'dark' } }),
				refused: (save) => ({ ...save, body: { ...(save.body as object), occasionId: 'gco_unknown' } }),
			},
		],
	);

	it('adds one design with one picture for a form sent to two copies at the same moment', async () => {
		const [artKey, key] = [await chosen(), formKey()];
		const both = await raceAtOnce(2, (copy) => add(copy as 0 | 1, form({ name: { en: 'Twice' }, artKey }), key));
		const answers = both.map((run) =>
			run.ok ? (run.value.body as GiftCardDesign) : Promise.reject(run.error as Error),
		);
		const [first, second] = (await Promise.all(answers)) as [GiftCardDesign, GiftCardDesign];
		expect(second.id).toBe(first.id);
		expect(await named('Twice')).toBe(1);
		const design = await stored(first.id);
		expect(design).toMatchObject({ art: { version: 1 }, history: [] });
		expect(filesOf(design)).toHaveLength(9);
		expect(files.has(artKey)).toBe(false);
		await nothingLeftOver();
	});

	it('leaves nothing behind when it stops between the design and its line in the edit log', async () => {
		const [body, key] = [form({ name: { en: 'Stopped' }, artKey: await chosen() }), formKey()];
		vi.spyOn(MongoAuditLogRepository.prototype, 'append').mockRejectedValueOnce(new Error('the server stopped'));
		expect((await add(0, body, key)).status).toBe(500);
		expect(await named('Stopped')).toBe(0);
		await nothingLeftOver();
		// The same press again finds its picture where it was.
		const { body: saved, refusal } = await add(1, body, key);
		expect(refusal).toBeNull();
		expect(await stored((saved as GiftCardDesign).id)).toMatchObject({
			name: { en: 'Stopped' },
			art: { version: 1 },
		});
		await nothingLeftOver();
	});

	it('refuses a change whole when somebody else saved the design while its picture was being made', async () => {
		const { body } = await add(0, form({ artKey: await chosen() }));
		const opened = await stored((body as GiftCardDesign).id);
		const artKey = await chosen();
		later();
		meanwhile = () => change(1, opened, { name: { en: 'Theirs' } });
		const older = { status: 409, refusal: { code: 'stale_revision' } };
		expect(await change(0, opened, { name: { en: 'Mine' }, artKey })).toMatchObject(older);
		const now = await stored(opened.id);
		expect(now).toMatchObject({ name: { en: 'Theirs' }, art: opened.art, history: [] });
		await nothingLeftOver();
		// Sent again from the same copy, it is refused before any picture is made.
		meanwhile = () => Promise.reject(new Error('a picture was made'));
		expect(await change(0, opened, { artKey })).toMatchObject(older);
		expect(meanwhile).not.toBeNull();
		meanwhile = null;
		// Read again, the same upload goes with the next save, and the first picture stays for the cards bought with it.
		later();
		expect((await change(0, now, { name: { en: 'Mine' }, artKey })).refusal).toBeNull();
		expect(await stored(opened.id)).toMatchObject({
			name: { en: 'Mine' },
			art: { version: 2 },
			history: [opened.art],
		});
		expect(files.has(artKey)).toBe(false);
		await nothingLeftOver();
	});

	it('gives one new picture for a change sent to two copies at the same moment', async () => {
		const { body } = await add(0, form({ artKey: await chosen() }));
		const { id } = body as GiftCardDesign;
		for (let version = 2; version <= 6; version += 1) {
			const from = await stored(id);
			const artKey = await chosen();
			later();
			const both = await raceAtOnce(2, (copy) => change(copy as 0 | 1, from, { artKey }));
			const answers = both.map((run) => (run.ok ? run.value : Promise.reject(run.error as Error)));
			const said = (await Promise.all(answers)).map(({ status, refusal }) => [status, refusal?.code ?? null]);
			expect(said.sort()).toEqual([
				[200, null],
				[409, 'stale_revision'],
			]);
			expect((await stored(id)).art?.version).toBe(version);
			await nothingLeftOver();
		}
	});

	/** The worker's nightly sweep, over the storage the API has. */
	const sweep = () =>
		sweepUnusedUploads(
			{
				storage: copies[1].get<StoragePort>(STORAGE_PORT, { strict: false }),
				designs: new MongoGiftCardDesignRepository(),
				record: async () => undefined,
			},
			new Date(),
		);
	const hours = (count: number) => vi.setSystemTime(Date.now() + count * 3_600_000);

	it('sweeps a picture no save took after a day, and none that a design names', async () => {
		person = await signIn(copies[0], OWNER_ID);
		const [left, original] = [await chosen(), await chosen()];
		const { body } = await add(0, form({ artKey: await chosen() }));
		const { id } = body as GiftCardDesign;
		// A design of before kept the upload itself as its original.
		await getMongoose()
			.connection.db?.collection('giftCardDesigns')
			.updateOne({ _id: id as never }, { $set: { 'art.assetId': original } });
		const outside = [...files.keys()].filter((key) => !key.startsWith('gift-cards/uploads/'));
		hours(23);
		expect(await sweep()).toBe(0);
		hours(2);
		expect(await sweep()).toBeGreaterThan(0);
		expect([files.has(left), files.has(original)]).toEqual([false, true]);
		expect([...files.keys()].filter((key) => !key.startsWith('gift-cards/uploads/'))).toEqual(outside);
	});

	it('takes no picture from a design saved in the same second as the sweep', async () => {
		for (let round = 0; round < 5; round += 1) {
			person = await signIn(copies[0], OWNER_ID);
			const name = `Swept ${round}`;
			const artKey = await chosen();
			// As late as a save can begin, and its picture takes most of the hour that is left to it.
			hours(22.99);
			person = await signIn(copies[0], OWNER_ID);
			meanwhile = async () => {
				hours(0.9);
				await sweep();
				expect(files.has(artKey)).toBe(true);
			};
			const [saved] = await Promise.all([add(0, form({ name: { en: name }, artKey })), sweep()]);
			expect(saved.refusal).toBeNull();
			person = await signIn(copies[0], OWNER_ID);
			const design = await stored((saved.body as GiftCardDesign).id);
			expect(filesOf(design).filter((key) => !files.has(key))).toEqual([]);
			expect(await named(name)).toBe(1);
		}
	});

	it('refuses a picture the sweep is about to take whole, in the same second too, and the next upload is saved', async () => {
		person = await signIn(copies[0], OWNER_ID);
		const artKey = await chosen();
		hours(25);
		person = await signIn(copies[0], OWNER_ID);
		const [late] = await Promise.all([add(0, form({ name: { en: 'Late' }, artKey })), sweep()]);
		expect(late).toMatchObject({ status: 400, refusal: { code: 'gift_card_art_upload_unknown' } });
		expect([await named('Late'), files.has(artKey)]).toEqual([0, false]);
		const again = await add(1, form({ name: { en: 'Late' }, artKey: await chosen() }));
		expect(again.refusal).toBeNull();
		expect(await named('Late')).toBe(1);
	});
});
