import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { getMongoose } from '@saha-textile/adapters-db-mongo';
import type { DocumentSignatureRepository, StoragePort } from '@saha-textile/core-domain';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { DOCUMENT_SIGNATURE_REPOSITORY, STORAGE_PORT } from '../src/infra/tokens';
import { canRun, OWNER_ID, shutDown } from './accuracy/boot';
import { ask, copiesOn, signIn, type SignedIn } from './accuracy/over-http';
import { formKey, savesOnce } from './accuracy/saves-once';

/**
 * The settings that are added one by one: a location, a document's layout, its copy, a signature, a gift card's occasion
 * and design, and a promotional gift card. Each save adds one, however often its form is sent and to whichever copy of
 * the API (`savesOnce`).
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_once_settings_test -- pnpm --filter @saha-textile/api exec vitest run test/once-settings-replica-set.test.ts
 */
const DATABASE = 'saha_textile_once_settings_test';
const TODAY = '2026-11-20';

/** A picture of this size as its file begins, and nothing after it: all that is read of a signature's cut. */
const picture = (width: number, height: number, last = 0): string => {
	const bytes = new Uint8Array(64);
	bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
	new DataView(bytes.buffer).setUint32(16, width);
	new DataView(bytes.buffer).setUint32(20, height);
	bytes[63] = last;
	return Buffer.from(bytes).toString('base64');
};

describe.skipIf(!canRun())(
	'saves of the settings and gift cards that are added one by one',
	{ timeout: 90_000 },
	() => {
		let copies: [NestFastifyApplication, NestFastifyApplication];
		let person: SignedIn;
		let made = 0;
		const next = () => (made += 1);
		const files = new Set<string>();

		beforeAll(async () => {
			copies = (await copiesOn(DATABASE, 2)) as typeof copies;
			vi.useFakeTimers({ toFake: ['Date'], now: new Date(`${TODAY}T06:00:00.000Z`) });
			person = await signIn(copies[0], OWNER_ID);
			// The files lie with a storage service, which no test asks.
			for (const copy of copies) {
				const storage = copy.get<StoragePort>(STORAGE_PORT, { strict: false });
				vi.spyOn(storage, 'upload').mockImplementation(async ({ key }) => {
					files.add(key);
					return { key } as never;
				});
				vi.spyOn(storage, 'createSignedDownloadUrl').mockImplementation(
					async ({ key }) => `https://files.saha-textile.test/${key}`,
				);
			}
		}, 300_000);
		afterAll(async () => {
			vi.restoreAllMocks();
			vi.useRealTimers();
			await getMongoose().connection.dropDatabase();
			await copies[1].close();
			await shutDown(copies[0]);
		});

		const body = (save: { body?: unknown }) => save.body as Record<string, unknown>;
		const layout = () => ({
			url: '/admin/document-formats',
			body: { doc: 'taxInvoice', from: 'ours', name: `Festive ${next()}`, output: 'pdf' },
		});

		const occasion = () => ({
			url: '/admin/gift-card-designs/occasions',
			body: { name: { en: `Puja ${next()}`, bn: 'পূজা' }, kind: 'any_time', season: null, live: true },
		});

		savesOnce(
			() => ({ copies, person }),
			[
				{
					route: 'POST /admin/locations',
					make: () => ({
						url: '/admin/locations',
						body: {
							name: `Barasat store ${next()}`,
							shortCode: `B${String(made).padStart(2, '0')}`,
							warehouse: true,
							store: true,
							address: 'No. 29, KB Basu Road',
							city: 'Barasat',
							pin: '700124',
							stateCode: '19',
						},
					}),
					changed: (save) => ({ ...save, body: { ...body(save), pin: '700125' } }),
					refused: (save) => ({ ...save, body: { ...body(save), gstRegistrationId: 'reg_unknown' } }),
					numbered: true,
				},
				{
					route: 'POST /admin/document-formats',
					make: layout,
					changed: (save) => ({ ...save, body: { ...body(save), from: 'blank' } }),
					// An invoice is a PDF; only a statement can be an Excel workbook.
					refused: (save) => ({ ...save, body: { ...body(save), output: 'xlsx' } }),
					numbered: true,
				},
				{
					route: 'POST /admin/document-formats/:id/duplicate',
					make: async () => {
						const source = await ask(copies[0], person, { ...layout(), headers: formKey() });
						return {
							url: `/admin/document-formats/${(source.body as { id: string }).id}/duplicate`,
							body: {},
						};
					},
				},
				{
					route: 'POST /admin/document-formats/signatures',
					make: () => ({
						url: '/admin/document-formats/signatures',
						body: { png: picture(900, 300, next()), name: 'Asha Roy', title: 'Proprietor' },
					}),
					changed: (save) => ({ ...save, body: { ...body(save), title: 'Partner' } }),
					refused: (save) => ({ ...save, body: { ...body(save), png: picture(600, 600) } }),
				},
				{
					route: 'POST /admin/gift-card-designs/occasions',
					make: occasion,
					changed: (save) => ({ ...save, body: { ...body(save), live: false } }),
					refused: (save) => ({ ...save, body: { ...body(save), kind: 'unheard of' } }),
					numbered: true,
				},
				{
					route: 'POST /admin/gift-card-designs/designs',
					make: async () => {
						const under = await ask(copies[0], person, { ...occasion(), headers: formKey() });
						return {
							url: '/admin/gift-card-designs/designs',
							body: {
								occasionId: (under.body as { id: string }).id,
								name: {},
								textTone: 'light',
								wordsSide: 'left',
								live: true,
							},
						};
					},
					changed: (save) => ({ ...save, body: { ...body(save), textTone: 'dark' } }),
					refused: (save) => ({ ...save, body: { ...body(save), occasionId: 'gco_unknown' } }),
				},
				{
					// The second answer has the code as well: the first one, which had it, may never have arrived.
					route: 'POST /admin/gift-cards/promotional',
					make: () => ({
						url: '/admin/gift-cards/promotional',
						body: {
							amountINR: 500,
							reason: `Stall prize ${next()}`,
							customerId: null,
							recipientName: 'Asha Roy',
							expiresOn: '2027-01-31',
						},
					}),
					changed: (save) => ({ ...save, body: { ...body(save), amountINR: 1_000 } }),
					refused: (save) => ({ ...save, body: { ...body(save), expiresOn: '2026-11-01' } }),
					numbered: /^[A-Z0-9]{4}$/,
				},
			],
		);

		it('leaves one file when a signature is saved twice at the same moment, and none without its record', async () => {
			const save = {
				url: '/admin/document-formats/signatures',
				body: { png: picture(900, 300, next()), name: 'Asha Roy', title: 'Proprietor' },
				headers: formKey(),
			};
			const before = new Set(files);
			const answers = await raceAtOnce(2, (at) => ask(copies[at as 0 | 1], person, save));
			const ids = answers.map((run) => (run.ok ? (run.value.body as { id: string }).id : run.error));
			expect(new Set(ids).size).toBe(1);
			expect([...files].filter((key) => !before.has(key))).toEqual([`document-signatures/${ids[0]}.png`]);
			// Its step fails the first time: the next try writes the same file again.
			const again = { ...save, headers: formKey(), body: { ...save.body, png: picture(900, 300, next()) } };
			const earlier = new Set(files);
			const create = vi
				.spyOn(
					copies[0].get<DocumentSignatureRepository>(DOCUMENT_SIGNATURE_REPOSITORY, { strict: false }),
					'create',
				)
				.mockRejectedValueOnce(new Error('the server stopped'));
			expect((await ask(copies[0], person, again)).status).toBe(500);
			expect(create).toHaveBeenCalledOnce();
			const { id } = (await ask(copies[1], person, again)).body as { id: string };
			expect([...files].filter((key) => !earlier.has(key))).toEqual([`document-signatures/${id}.png`]);
		});

		it('answers a signature saved before with its own file', async () => {
			const save = {
				url: '/admin/document-formats/signatures',
				body: { png: picture(900, 300, next()), name: 'Asha Roy', title: 'Proprietor' },
				headers: formKey(),
			};
			const [first, second] = [await ask(copies[0], person, save), await ask(copies[1], person, save)];
			const { id, imageUrl } = first.body as { id: string; imageUrl: string };
			expect(second.body).toMatchObject({ id, imageUrl });
			expect(files).toContain(`document-signatures/${id}.png`);
		});
	},
);
