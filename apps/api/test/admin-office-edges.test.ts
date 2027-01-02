import type { HttpException } from '@nestjs/common';
import { type NotificationChannelSettings, PageSection, StoreLocationWrite, WEEKDAYS } from '@saha-textile/contracts';
import { GIB, planPeriodAfter } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { AdminNotificationsService } from '../src/admin/admin-notifications.service';
import { NotificationPlanRound } from '../src/admin/notification-plan-round';
import { LanguageStore } from '../src/languages/language-store';
import { missingFilter } from '../src/languages/missing-filter';
import { photoTypeNames } from '../src/media/media-refusal';
import { MediaSharingService } from '../src/media/media-sharing.service';
import { MediaStorageService } from '../src/media/media-storage.service';
import { MediaService } from '../src/media/media.service';
import { PageBuilderService } from '../src/page-builder/page-builder.service';
import { PageGoLiveService } from '../src/page-builder/page-go-live.service';
import { StoreLocationsAdminService } from '../src/stores/store-locations-admin.service';
import { memoryLayouts } from './page-builder-memory';

/** Refusals and small rules of the admin's own pages: message limits, media storage, page layouts, stores. */

const issue = async (work: Promise<unknown>) => {
	const answer = await work.then(
		() => null,
		(error: HttpException) => error.getResponse() as { issues?: { code: string; params?: unknown }[] },
	);
	return answer?.issues?.[0];
};

describe('a message channel changed by an admin', () => {
	const row = (over: Partial<NotificationChannelSettings> = {}) =>
		({
			id: 'ncs_sms_marketing',
			channel: 'sms',
			category: 'marketing',
			enabled: false,
			planLimit: 1000,
			usedThisPeriod: 1000,
			warnThresholdPct: 80,
			autoDisableAtLimit: true,
			planPeriod: 'month',
			periodResetAt: null,
			stoppedAtLimitAt: null,
			...over,
		}) as NotificationChannelSettings;
	const harness = (stored = row()) => {
		const settings = {
			listSettings: vi.fn(async () => [stored]),
			addMissingSettings: vi.fn(async () => undefined),
			findSettings: vi.fn(async () => stored),
			saveChoices: vi.fn(async (_key: unknown, choices: object): Promise<unknown> => ({ ...stored, ...choices })),
		};
		const audit = { append: vi.fn(async () => undefined) };
		const service = new AdminNotificationsService(
			{ notifications: {} } as never,
			settings as never,
			{} as never,
			audit as never,
			{ withTransaction: (work: (context: object) => Promise<unknown>) => work({}) } as never,
		);
		const toggle = (body: object, now?: Date) =>
			service.toggle('adm_1', { channel: 'sms', category: 'marketing', ...body } as never, 'req-1', now);
		return { settings, audit, toggle };
	};

	it('is not turned on while its limit is used up and turns it off, until the limit is raised', async () => {
		const h = harness();
		expect(await issue(h.toggle({ enabled: true }))).toMatchObject({ code: 'notification_limit_reached' });
		expect(h.settings.saveChoices).not.toHaveBeenCalled();
		expect(await h.toggle({ enabled: true, planLimit: 5000 })).toMatchObject({ enabled: true, planLimit: 5000 });
		// One that only warns at its limit is turned on; so is one with some of its limit left.
		expect(await harness(row({ autoDisableAtLimit: false })).toggle({ enabled: true })).toMatchObject({
			enabled: true,
		});
		expect(await harness(row({ usedThisPeriod: 999 })).toggle({ enabled: true })).toMatchObject({ enabled: true });
		// One that is on already stays on.
		expect(await harness(row({ enabled: true })).toggle({ enabled: true })).toMatchObject({ enabled: true });
	});

	it('starts its count’s next start from today when its period changes, and only then', async () => {
		const now = new Date('2026-12-26T06:00:00.000Z');
		const h = harness();
		await h.toggle({ planPeriod: 'day' }, now);
		expect(h.settings.saveChoices.mock.lastCall?.[1]).toMatchObject({
			planPeriod: 'day',
			periodResetAt: planPeriodAfter('day', now).toISOString(),
		});
		await h.toggle({ planPeriod: 'month' }, now);
		expect(h.settings.saveChoices.mock.lastCall?.[1]).toEqual({ planPeriod: 'month' });
	});

	it('records nothing when its row went meanwhile', async () => {
		const h = harness();
		h.settings.saveChoices.mockResolvedValueOnce(null);
		await expect(h.toggle({ planLimit: 10 })).rejects.toThrow('Channel settings missing');
		expect(h.audit.append).not.toHaveBeenCalled();
	});
});

describe('the round that starts message plans’ counts again', () => {
	it('runs every minute, leaving a run row only when it did something, and not at all without timed jobs', async () => {
		const settings = {
			listSettings: vi.fn(async () => [
				{
					channel: 'sms',
					category: 'marketing',
					planPeriod: 'month',
					usedThisPeriod: 40,
					periodResetAt: '2026-11-30T18:30:00.000Z',
				},
			]),
			startPeriod: vi.fn(async () => true),
		};
		const register = vi.fn();
		new NotificationPlanRound(settings as never, {} as never, {} as never, { register } as never).onModuleInit();
		const job = register.mock.calls[0]?.[0] as {
			name: string;
			every: number;
			record: string;
			run: () => Promise<string | undefined>;
		};
		expect(job).toMatchObject({ name: 'notification-plan-round', every: 60_000, record: 'work-only' });
		expect(await job.run()).toMatch(/count started again after 40$/);
		settings.listSettings.mockResolvedValueOnce([]);
		expect(await job.run()).toBeUndefined();
		expect(() =>
			new NotificationPlanRound(settings as never, {} as never, {} as never).onModuleInit(),
		).not.toThrow();
	});
});

describe('media storage past the plan', () => {
	const NOW = new Date('2026-11-15T10:00:00.000Z');
	const harness = (usedGib: number, administrator: boolean | null = true) => {
		let settings = { othersMayUseOnDemand: false };
		const reserve = vi.fn(async (_hold: unknown) => undefined);
		const audit = vi.fn(async (_entry: { action: string; severity: string }) => undefined);
		const service = new MediaStorageService(
			{ usage: async () => ({ originals: usedGib * GIB, versions: 0, files: 0, trash: 0 }) } as never,
			{ reserve, reservedBytes: async () => 0, findReservation: async () => null } as never,
			{
				get: async () => settings,
				set: async (_key: string, value: typeof settings) => void (settings = value),
			} as never,
			{} as never,
			{} as never,
			{ append: audit } as never,
			undefined,
			administrator === null ? null : ({ isAdministrator: async () => administrator } as never),
		);
		return { service, reserve, audit, settings: () => settings };
	};
	const check = (bytes: number, over: object = {}) => ({
		operation: 'upload' as const,
		bytes,
		approve: false,
		...over,
	});

	it('asks an Administrator first; their yes is recorded as a warning, and can let the others go too', async () => {
		const h = harness(249.5);
		expect((await h.service.check('adm_1', check(GIB), NOW)).decision).toBe('ask');
		expect(h.audit).not.toHaveBeenCalled();
		expect((await h.service.check('adm_1', check(GIB, { approve: true }), NOW)).decision).toBe('go');
		expect(h.settings()).toEqual({ othersMayUseOnDemand: false });
		expect(h.audit.mock.calls.map(([entry]) => [entry.action, entry.severity])).toEqual([
			['media.storage.on_demand', 'warn'],
		]);
		await h.service.check('adm_1', check(GIB, { approve: true, alsoLetOthers: true }), NOW);
		expect(h.settings()).toEqual({ othersMayUseOnDemand: true });
		expect(h.audit.mock.lastCall?.[0]).toMatchObject({ action: 'media.storage.settings', severity: 'info' });
		h.audit.mockClear();
		// Already so: nothing to change, only the use to record.
		await h.service.check('adm_1', check(GIB, { approve: true, alsoLetOthers: true }), NOW);
		expect(h.audit).toHaveBeenCalledTimes(1);
	});

	it('holds nothing for work that adds no bytes', async () => {
		const h = harness(100);
		expect(await h.service.check('adm_1', check(0), NOW)).toMatchObject({ decision: 'go', reservationId: null });
		await h.service.admit('adm_1', 0, undefined, 'res_1', NOW);
		expect(h.reserve).not.toHaveBeenCalled();
	});

	it('an upload past the plan is refused with what to do: approve first, or ask an Administrator', async () => {
		const admit = (h: ReturnType<typeof harness>) => h.service.admit('adm_1', GIB, undefined, 'res_1', NOW);
		expect(await issue(admit(harness(249.5)))).toMatchObject({ code: 'storage_needs_approval' });
		expect(await issue(admit(harness(249.5, false)))).toMatchObject({ code: 'storage_refused' });
	});

	it('is changed by an Administrator alone, and by nobody where no one can say who is one', async () => {
		const write = { othersMayUseOnDemand: true };
		expect(await harness(1).service.saveSettings('adm_1', write)).toEqual(write);
		for (const administrator of [false, null])
			await expect(harness(1, administrator).service.saveSettings('adm_1', write)).rejects.toMatchObject({
				response: { issues: [{ code: 'storage_by_super_admin_only' }] },
			});
	});
});

describe('a photo refused before it is uploaded', () => {
	it('says how large a file or a picture may be', async () => {
		const service = Object.create(MediaService.prototype) as MediaService;
		const presign = (over: object) =>
			service
				.presign({ type: 'admin', id: 'adm_1' }, {
					purpose: 'product',
					fileName: 'saree.jpg',
					contentType: 'image/jpeg',
					byteSize: 1_000_000,
					width: 2000,
					height: 2000,
					...over,
				} as never)
				.then(
					() => 'taken',
					(error: HttpException) => JSON.stringify(error.getResponse()),
				);
		const { maxBytes, maxLongEdge, maxMegapixels } = service.uploadRules();
		expect(await presign({ byteSize: maxBytes + 1 })).toContain(`larger than ${maxBytes / (1024 * 1024)} MB`);
		expect(await presign({ width: maxLongEdge + 1 })).toContain(
			`larger than ${maxLongEdge} px on its long edge or ${maxMegapixels} megapixels`,
		);
	});

	it('names a type the worker has no short name for by its own', () => {
		expect(photoTypeNames(['image/jpeg', 'image/new'])).toBe('JPEG, IMAGE/NEW');
	});
});

describe('a share link removed while its date is changed', () => {
	it('is shown as it was read', async () => {
		const link = {
			id: 'lnk_1',
			assetId: 'med_1',
			createdBy: 'adm_1',
			createdAt: '2026-12-01T00:00:00.000Z',
			expiresAt: null,
			stoppedAt: '2026-12-02T00:00:00.000Z',
			stoppedBecause: 'stopped',
			opens: 0,
			lastOpenedAt: null,
			passwordHash: null,
		};
		const links = {
			findById: vi.fn().mockResolvedValueOnce(link).mockResolvedValueOnce(null),
			stop: async () => false,
		};
		const nobody = { findById: async () => null };
		const service = new MediaSharingService(
			links as never,
			{} as never,
			{} as never,
			{} as never,
			{ append: vi.fn() } as never,
			{} as never,
			nobody as never,
		);
		expect(await service.update('adm_1', 'lnk_1', { stop: true } as never)).toMatchObject({ id: 'lnk_1' });
	});
});

describe('a list narrowed to what still lacks a language', () => {
	it('keeps the ids asked for by name, all of them or those that lack it', async () => {
		const coverage = { missingIds: vi.fn(async () => ['a', 'b']) };
		expect(await missingFilter(null, 'events', undefined, ['a', 'c'])).toEqual({ ids: ['a', 'c'] });
		expect(await missingFilter(coverage as never, 'events', 'bn', ['a', 'c'])).toEqual({ ids: ['a'] });
		expect(await missingFilter(coverage as never, 'events', 'bn')).toEqual({ ids: ['a', 'b'] });
		expect(await missingFilter(coverage as never, 'events', undefined)).toEqual({});
	});
});

describe('page layouts and an admin who is gone', () => {
	const letter = PageSection.parse({ id: 'news', type: 'newsletter', title: { en: 'Join', bn: 'যোগ দিন' } });
	const harness = () => {
		const store = memoryLayouts();
		const languages = LanguageStore.fixed(['en', 'bn']);
		const settings = { get: async () => null, set: async () => undefined };
		const builder = new PageBuilderService(
			store.repo,
			languages,
			{ findById: async () => null } as never,
			{ findById: async () => null, findManyByIds: async () => [] } as never,
			{ getUrl: (key: string) => key } as never,
			settings as never,
			{ list: async () => [] } as never,
			{ append: async () => undefined } as never,
		);
		const nothing = { findBySlug: async () => null };
		const goLive = new PageGoLiveService(
			store.repo,
			{ list: async () => [] },
			builder,
			languages,
			settings as never,
			nothing,
			nothing,
			{ findByKey: async () => null } as never,
			{ findActive: async () => null } as never,
			null,
			null,
		);
		const layout = () =>
			builder.createLayout('adm_1', 'home', {
				name: 'Home',
				start: 'blank',
				copyOf: null,
				template: null,
				bringPictures: true,
			});
		return { store, builder, goLive, layout };
	};
	const draft = (expectedDraftId: string | null) => ({ sections: [letter], expectedDraftId });

	it('refuses a save over somebody else’s, with no name when the account is gone', async () => {
		const { builder, store, layout } = harness();
		const { layout: made } = await layout();
		await builder.saveDraft('adm_1', made.id, draft(null));
		expect(await issue(builder.saveDraft('adm_1', made.id, draft('rev_old')))).toMatchObject({
			code: 'layout_moved_on',
			params: { savedBy: '' },
		});
		vi.spyOn(store.repo, 'currentLock').mockResolvedValue({
			holder: 'adm_9',
			since: '2026-12-26T00:00:00.000Z',
		} as never);
		expect(await issue(builder.saveDraft('adm_1', made.id, draft(null)))).toMatchObject({
			code: 'layout_locked',
			params: { holderName: '' },
		});
	});

	it('gives safe mode to nobody where no one can say who is an Administrator', async () => {
		expect(await issue(harness().goLive.safeMode('adm_1', 'home', true))).toMatchObject({
			code: 'safe_mode_super_admin_only',
			message: 'Only super admins use safe mode',
		});
	});
});

describe('a store’s place on the map', () => {
	it('is changed by a save that names it, and kept by one that does not', async () => {
		const stored = new Map<string, unknown>();
		const stores = {
			findById: async (id: string) => stored.get(id) ?? null,
			list: async () => [...stored.values()],
			save: async (row: { id: string }) => (stored.set(row.id, row), row),
		};
		const service = new StoreLocationsAdminService(
			stores as never,
			{ findManyByIds: async () => [], findById: async () => null } as never,
			{} as never,
			LanguageStore.fixed(['en', 'bn']),
		);
		const write = (over: object = {}) =>
			StoreLocationWrite.parse({
				name: { en: 'Saha Textile, Barasat', bn: 'সাহা টেক্সটাইল, বারাসাত' },
				address: { en: 'No. 29, KB Basu Rd', bn: 'নং 29, কে বি বসু রোড' },
				landmark: { en: 'Near Barasat Police Station', bn: 'বারাসাত থানার কাছে' },
				pinCode: '700124',
				mapUrl: 'https://maps.google.com/?cid=1',
				phone: '033 2552 1595',
				hours: WEEKDAYS.map((day) => ({ day, open: false })),
				photoAssetIds: [],
				active: false,
				...over,
			});
		const geo = { lat: 22.72, lng: 88.48 };
		const { id } = await service.create(write({ geo }), 'adm_1');
		expect(stored.get(id)).toMatchObject({ geo });
		// The store here keeps no save time, so there is none to name.
		const change = (over: object = {}) => ({ ...write(over), expectedUpdatedAt: null });
		await service.update(id, change(), 'adm_1');
		expect(stored.get(id)).toMatchObject({ geo });
		await service.update(id, change({ geo: null }), 'adm_1');
		expect(stored.get(id)).toMatchObject({ geo: null });
	});
});
