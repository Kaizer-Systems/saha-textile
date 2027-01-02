import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
	AuditLogModel,
	CommunicationSwitchModel,
	CurrencyModel,
	DocumentSignatureModel,
	LanguageModel,
	MongoAuditLogRepository,
	MongoCurrencyRepository,
	MongoOpsCertificateStore,
	MongoTemplateInstallRepository,
	MongoTransactionManager,
	SharedCertificateModel,
	StoreLocationModel,
	TemplateInstallModel,
} from '@saha-textile/adapters-db-mongo';
import { closedWeek, StoreLocationWrite } from '@saha-textile/contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { AccountsTemplatesService } from '../src/accounts-templates/accounts-templates.service';
import { TemplateInstallsService } from '../src/accounts-templates/template-installs.service';
import { CommunicationsService } from '../src/communications/communications.service';
import { DocumentFormatsService } from '../src/documents/document-formats.service';
import { DocumentSignaturesService } from '../src/documents/document-signatures.service';
import { FX_RATE_PORT, FxAdminService } from '../src/fx/fx-admin.service';
import { STORAGE_PORT } from '../src/infra/tokens';
import { LanguagesService } from '../src/languages/languages.service';
import { OpsCertificatesController } from '../src/ops/ops-certificates.controller';
import { OpsWatchService } from '../src/ops/ops-watch.service';
import { StoreLocationsAdminService } from '../src/stores/store-locations-admin.service';
import { bootOn, canRun, OWNER_ID, owner, service, shutDown } from './accuracy/boot';
import { oneWithItsLine } from './accuracy/line-with-step';
import { TwoAccounts } from './accuracy/two-accounts';

/**
 * The shop's and the servers' settings: each save and its line in the edit log are one step, on the whole API and the
 * replica set (`oneWithItsLine`), and a save of several rows (the day's rates, a new order of stores, what the books
 * were installed from) is all of them or none.
 *
 *   MONGODB_URI=... MONGODB_DB_NAME=saha_textile_log_lines_settings_test RUN_DB_IT=1 pnpm --filter @saha-textile/api exec vitest run test/log-lines-settings-replica-set.test.ts
 */
const DATABASE = 'saha_textile_log_lines_settings_test';
const TODAY = '2026-11-20';

/** A PNG header of the signature picker's size, with room for a small body. */
function signaturePng(): string {
	const bytes = Buffer.alloc(64);
	bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
	bytes.writeUInt32BE(900, 16);
	bytes.writeUInt32BE(300, 20);
	return bytes.toString('base64');
}

describe.skipIf(!canRun())('a setting and its line in the edit log', { timeout: 120_000 }, () => {
	let app: NestFastifyApplication;
	let shop: TwoAccounts;

	beforeAll(async () => {
		app = await bootOn(DATABASE);
		vi.useFakeTimers({ toFake: ['Date'] });
		shop = new TwoAccounts(app);
		await shop.setUp('2026-04-01', TODAY);
		// The first reading of the languages writes the ones the shop starts with; a store's save reads them.
		await service(app, LanguagesService).settings();
	}, 240_000);
	beforeEach(() => shop.today(TODAY));
	afterAll(async () => {
		vi.useRealTimers();
		vi.restoreAllMocks();
		await shutDown(app);
	});

	it('the source of the rates, saved over the copy it was read at', async () => {
		const fx = service(app, FxAdminService);
		const { settings } = await fx.overview(OWNER_ID);
		const write = {
			source: settings.source,
			paypalMarkupPercent: 4.5,
			dailyFetch: { enabled: false, time: '07:30' },
			revision: settings.revision,
		};
		const saved = await oneWithItsLine('fx.settings.update', () => fx.saveSettings(write, OWNER_ID));
		expect(saved.done.settings).toMatchObject({ paypalMarkupPercent: 4.5, revision: settings.revision + 1 });
		expect(saved.line.metadata).toMatchObject({ markup: { from: settings.paypalMarkupPercent, to: 4.5 } });
		await expect(fx.saveSettings(write, OWNER_ID)).rejects.toMatchObject({ status: 409 });

		// Two saves of the same copy at once: one is kept, and the other is told.
		const next = (paypalMarkupPercent: number) =>
			fx.saveSettings({ ...write, paypalMarkupPercent, revision: settings.revision + 1 }, OWNER_ID);
		const both = await Promise.allSettled([next(5), next(6)]);
		expect(both.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected']);
		expect((await fx.overview(OWNER_ID)).settings.revision).toBe(settings.revision + 2);
	});

	it('the day’s rates, all of them or none, with who fetched them', async () => {
		const fx = service(app, FxAdminService);
		const rates = { USD: 0.0118, EUR: 0.0102, GBP: 0.0089 };
		vi.spyOn(app.get(FX_RATE_PORT, { strict: false }), 'getAllRatesFromINR').mockResolvedValue(rates);
		const kept = async () =>
			(
				await CurrencyModel.find({ _id: { $in: Object.keys(rates) } })
					.sort({ _id: 1 })
					.lean()
			).map(({ _id, rateFromINR }) => [_id, rateFromINR]);
		const lines = () => AuditLogModel.find({ action: 'fx.fetch' }).sort({ createdAt: 1, _id: 1 }).lean();
		const before = await kept();

		// The third currency's save fails: the two before it keep yesterday's rate, and the fetch is told as failed.
		const upsert = MongoCurrencyRepository.prototype.upsert;
		let saves = 0;
		const stop = vi.spyOn(MongoCurrencyRepository.prototype, 'upsert').mockImplementation(async function (
			this: MongoCurrencyRepository,
			...args
		) {
			saves += 1;
			if (saves === 3) throw new Error('the third rate is refused');
			return upsert.apply(this, args);
		});
		const failed = await fx.fetchNow(OWNER_ID);
		stop.mockRestore();
		expect(failed).toMatchObject({ ok: false, updated: [], problem: 'the third rate is refused' });
		expect(await kept()).toEqual(before);
		expect(await lines()).toMatchObject([{ metadata: { ok: false, problem: 'the third rate is refused' } }]);
		expect((await fx.overview(OWNER_ID)).settings.dailyFetch.lastError).toBe('the third rate is refused');

		expect(await fx.fetchNow(OWNER_ID)).toMatchObject({ ok: true, problem: null });
		expect(await kept()).toEqual(Object.entries(rates).sort());
		expect(await lines()).toHaveLength(2);
		expect((await fx.overview(OWNER_ID)).settings.dailyFetch.lastError).toBeNull();
	});

	it('which way a message goes out', async () => {
		const messages = service(app, CommunicationsService);
		const by = { requestId: 'req_1' } as never;
		const { line } = await oneWithItsLine('communication.switch.change', () =>
			messages.change(OWNER_ID, { use: 'order_shipped', channel: 'sms', on: false }, by),
		);
		expect(line).toMatchObject({ actorUserId: OWNER_ID });
		expect(await CommunicationSwitchModel.countDocuments({})).toBe(1);
	});

	it('a signature saved, put on a document and taken off', async () => {
		const storage = app.get(STORAGE_PORT, { strict: false });
		vi.spyOn(storage, 'upload').mockResolvedValue(undefined);
		vi.spyOn(storage, 'createSignedDownloadUrl').mockResolvedValue('https://files.saha-textile.test/signature');
		const admin = { ...owner, administrator: true };
		const signatures = service(app, DocumentSignaturesService);
		const upload = { png: signaturePng(), name: 'Owner', title: 'Partner' };
		const saved = await oneWithItsLine('document_format.signature.save', () => signatures.save(upload, admin));
		expect(await DocumentSignatureModel.countDocuments({})).toBe(1);
		expect(saved.line).toMatchObject({ entityId: saved.done.id, metadata: { name: 'Owner', title: 'Partner' } });

		const { groups } = await service(app, DocumentFormatsService).view();
		const formats = groups.flatMap(({ documents }) => documents).flatMap((row) => row.formats);
		const invoice = formats.find((format) => format.doc === 'taxInvoice');
		const blockId = invoice?.blocks.find((block) => block.type === 'signature')?.id ?? '';
		const put = (signatureId: string | null) => signatures.use(invoice?.id ?? '', { blockId, signatureId }, admin);
		const used = await oneWithItsLine('document_format.signature.use', () => put(saved.done.id));
		expect(used.done.blocks.find(({ id }) => id === blockId)?.signatureId).toBe(saved.done.id);
		await oneWithItsLine('document_format.signature.remove', () => put(null));
	});

	it('the certificate every edge serves, and a server taken out of the shop’s traffic', async () => {
		const pem = (kind: string) =>
			Buffer.from(`-----BEGIN ${kind}-----\nMIIB\n-----END ${kind}-----\n`).toString('base64');
		const certificates = new OpsCertificatesController(
			new MongoAuditLogRepository(),
			new MongoOpsCertificateStore(Buffer.alloc(32, 7)),
			new MongoTransactionManager(),
		);
		const handed = await oneWithItsLine('ops.certificate.store', () =>
			certificates.hand({ pem: pem('CERTIFICATE'), key: pem('EC PRIVATE KEY') }),
		);
		expect(handed.line).toMatchObject({ audience: 'system', entityId: 'public' });
		expect(await SharedCertificateModel.countDocuments({})).toBe(1);

		const watch = service(app, OpsWatchService);
		const claim = await watch.claim('storefront', 'api', 'out');
		if (!claim.ok) throw new Error('the claim is refused');
		const rotated = await oneWithItsLine('ops.watch.rotated', () =>
			watch.rotated('storefront', 'api', claim.value.token, 'out'),
		);
		expect(rotated.line.metadata).toEqual({ server: 'storefront', watcher: 'api', state: 'out' });
		// The claim was given back, after the step.
		expect(await watch.rotated('storefront', 'api', claim.value.token, 'in')).toMatchObject({ ok: false });
	});

	it('a store added, changed, shown, hidden, moved and deleted', async () => {
		const stores = service(app, StoreLocationsAdminService);
		const write = (name: string) =>
			StoreLocationWrite.parse({
				name: { en: name, bn: name },
				address: { en: '10 Sample Street', bn: '10 Sample Street' },
				landmark: {},
				pinCode: '700124',
				mapUrl: 'https://maps.google.com/?cid=1',
				phone: '033 2552 1595',
				hours: closedWeek().map(({ day }) => ({ day, open: true, opens: '10:00', closes: '20:00' })),
			});
		const made = await oneWithItsLine('store_location.create', () => stores.create(write('Barasat'), OWNER_ID));
		const { id } = made.done;
		const { updatedAt = null } = (await stores.detail(id)).store;
		const change = { ...write('Barasat 2'), expectedUpdatedAt: updatedAt };
		await oneWithItsLine('store_location.update', () => stores.update(id, change, OWNER_ID));
		const other = await stores.create(write('Hatibagan'), OWNER_ID);
		const moved = await oneWithItsLine('store_location.reorder', () =>
			stores.reorder({ ids: [other.id, id], expectedIds: [id, other.id] }, OWNER_ID),
		);
		expect(moved.line.metadata).toEqual({ ids: [other.id, id] });
		expect((await stores.list()).map(({ store }) => store.id)).toEqual([other.id, id]);
		const shown = await oneWithItsLine('store_location.activate', () => stores.setActive(id, true, OWNER_ID));
		expect(shown.done).toEqual({ id, active: true, gaps: [] });
		await oneWithItsLine('store_location.deactivate', () => stores.setActive(id, false, OWNER_ID));
		await oneWithItsLine('store_location.delete', () => stores.remove(id, OWNER_ID));
		expect(await StoreLocationModel.exists({ _id: id })).toBeNull();
	});

	it('a language taken off the shop', async () => {
		const languages = service(app, LanguagesService);
		const off = await oneWithItsLine('language.shop.switch', () =>
			languages.change(OWNER_ID, { kind: 'shop', code: 'bn', on: false }, null),
		);
		expect(off.line.diffs).toContainEqual({ field: 'shop', before: 'on', after: 'off' });
		expect(await LanguageModel.findById('bn').lean()).toMatchObject({ shop: 'off' });
	});

	describe('what the books are installed from', () => {
		const store = new MongoTemplateInstallRepository();
		const [first, second] = ['2026.11.20-1', '2026.11.20-2'];

		it('a newer version that waits, is put off, is raised again and is installed', async () => {
			const templates = service(app, AccountsTemplatesService);
			const installs = service(app, TemplateInstallsService);
			const stored = await store.list();
			const newer = (await templates.all()).find(
				({ code, versions }) => versions.length > 1 && stored.some((row) => row.code === code),
			);
			const row = stored.find(({ code }) => code === newer?.code);
			if (!newer || !row) throw new Error('no template with two versions is installed');
			const { code } = row;
			const version = Math.max(...newer.versions.map((one) => one.version));
			await store.save({ ...row, version: version - 1 });
			const waiting = {
				...{ version, documents: 2, keptLocked: 0, cause: 'documents' as const },
				...{ since: new Date().toISOString(), release: first as string },
			};
			await oneWithItsLine('accounts.template.update_waiting', () =>
				installs.applyRelease(
					[{ type: 'wait', code, installed: version - 1, waiting, covered: true }],
					first as string,
				),
			);
			const later = await oneWithItsLine('accounts.template.not_now', () =>
				installs.notNow(code, { version, reason: 'After the audit' }, OWNER_ID),
			);
			expect(later.line).toMatchObject({
				entityId: code,
				metadata: { version, documents: 2, cause: 'documents' },
			});
			const release = (action: Parameters<typeof installs.applyRelease>[0][number]) => () =>
				installs.applyRelease([action], second as string);
			await oneWithItsLine('accounts.template.not_now_raised', release({ type: 'raise', code, version }));
			await oneWithItsLine('accounts.template.update_waiting_cleared', release({ type: 'clear', code, version }));
			await oneWithItsLine(
				'accounts.template.install',
				release({ type: 'install', code, from: version - 1, version, reason: 'no_documents', keptLocked: 0 }),
			);
			expect((await store.list()).find((one) => one.code === code)).toMatchObject({ version, waiting: null });
		});

		it('whether a law update asks first', async () => {
			const installs = service(app, TemplateInstallsService);
			const { updatedAt } = await installs.lawUpdates();
			const asked = await oneWithItsLine('accounts.template.law_updates', () =>
				installs.saveLawUpdates({ lawUpdates: 'always_ask', expectedUpdatedAt: updatedAt }, OWNER_ID),
			);
			expect(asked.line.diffs).toEqual([{ field: 'lawUpdates', before: 'automatic', after: 'always_ask' }]);
		});

		it('books from before templates: all of it is recorded or none, as the next look takes one for all', async () => {
			const templates = service(app, AccountsTemplatesService);
			const picks = (await store.list()).map(({ code, version }) => ({ code, version }));
			await TemplateInstallModel.deleteMany({});
			const save = MongoTemplateInstallRepository.prototype.save;
			let saves = 0;
			const stop = vi.spyOn(MongoTemplateInstallRepository.prototype, 'save').mockImplementation(async function (
				this: MongoTemplateInstallRepository,
				...args
			) {
				saves += 1;
				if (saves === 2) throw new Error('the server stopped at the second');
				return save.apply(this, args);
			});
			await expect(templates.recordInstalls(picks)).rejects.toThrow('the server stopped at the second');
			stop.mockRestore();
			expect(await TemplateInstallModel.countDocuments({})).toBe(0);
			await templates.recordInstalls(picks);
			expect(await TemplateInstallModel.countDocuments({})).toBe(picks.length);
		});
	});
});
