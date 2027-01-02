import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { MongoLanguageRepository, MongoPageLayoutRepository } from '@saha-textile/adapters-db-mongo';
import { PaymentRoutingWrite } from '@saha-textile/contracts';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { PaymentRoutingService } from '../src/fx/payment-routing.service';
import { LanguagesService } from '../src/languages/languages.service';
import { PageBuilderService } from '../src/page-builder/page-builder.service';
import { PagePreviewService } from '../src/page-builder/page-preview.service';
import { bootOn, canRun, OWNER_ID, service, shutDown } from './accuracy/boot';
import { nothingOfItStays, oneWithItsLine } from './accuracy/line-with-step';

/**
 * The payment settings, a language's switches and the code a page's preview opens with, each saved whole, on the whole
 * API and the replica set: with its line in the edit log, and with two people at the same moment.
 *
 *   RUN_DB_IT=1 with a MONGODB_URI, then pnpm --filter @saha-textile/api exec vitest run test/settings-at-once-replica-set.test.ts
 */
const DATABASE = 'saha_textile_settings_at_once_test';

describe.skipIf(!canRun())('settings two people save at once', { timeout: 90_000 }, () => {
	let app: NestFastifyApplication;
	beforeAll(async () => {
		app = await bootOn(DATABASE);
	}, 240_000);
	afterEach(() => vi.restoreAllMocks());
	afterAll(() => shutDown(app));

	it('saves the payment settings with their line, and refuses the later of two saves of one copy', async () => {
		const routing = service(app, PaymentRoutingService);
		const write = async (inrCardRefused: boolean) => {
			const { settings } = await routing.view();
			return PaymentRoutingWrite.parse({ ...settings, popups: { ...settings.popups, inrCardRefused } });
		};
		const first = await write(false);
		const { line } = await oneWithItsLine('payments.routing.update', () => routing.save(first, OWNER_ID));
		expect(line).toMatchObject({ actorUserId: OWNER_ID, metadata: { popups: { to: { inrCardRefused: false } } } });

		const copies = [await write(true), await write(false)];
		const saves = await raceAtOnce(2, (index) => routing.save(copies[index] as never, OWNER_ID));
		expect(saves.filter(({ ok }) => ok)).toHaveLength(1);
		expect(saves.find(({ ok }) => !ok)).toMatchObject({
			error: { response: { issues: [{ code: 'stale_revision' }] } },
		});
		expect((await routing.view()).settings.revision).toBe(2);
	});

	it('keeps both of two changes to one language', async () => {
		const languages = service(app, LanguagesService);
		const change = (kind: 'admin' | 'shop') => languages.change(OWNER_ID, { kind, code: 'bn', on: false }, null);
		await oneWithItsLine('language.shop.switch', () => change('shop'));
		const stored = new MongoLanguageRepository();
		const bn = await stored.find('bn');
		expect(bn).toMatchObject({ admin: true, shop: 'off' });
		await stored.save({ ...(bn as NonNullable<typeof bn>), shop: 'on' });
		const both = await raceAtOnce(2, (index) => change(index ? 'admin' : 'shop'));
		expect(both.filter(({ ok }) => !ok)).toEqual([]);
		expect(await stored.find('bn')).toMatchObject({ admin: false, shop: 'off' });
	});

	it('uses up a preview’s code only with the session it opens', async () => {
		const blank = { name: 'Puja', start: 'blank', copyOf: null, template: null, bringPictures: false } as const;
		const { layout } = await service(app, PageBuilderService).createLayout(OWNER_ID, 'home', blank);
		const preview = service(app, PagePreviewService);
		const { code } = await preview.code(OWNER_ID, layout.id);
		await nothingOfItStays([MongoPageLayoutRepository.prototype, 'createSession'], () => preview.exchange(code));
		expect(await preview.exchange(code)).toMatchObject({ pageType: 'home' });
		await expect(preview.exchange(code)).rejects.toMatchObject({ status: 404 });
	});
});
