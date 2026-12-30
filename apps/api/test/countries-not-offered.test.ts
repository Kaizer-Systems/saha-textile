import { type BadRequestException, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { LibphonenumberPhoneCodes } from '@saha-textile/adapters-geo';
import {
	type AuditLog,
	CountriesNotOfferedResponse,
	type CountryNotOfferedRecord,
	CountryListResponse,
	type GeoCountry,
} from '@saha-textile/contracts';
import type { CountryNotOfferedRepository, CountryUseRepository } from '@saha-textile/core-domain';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { PERMISSIONS_KEY, PUBLIC_ROUTE_KEY } from '../src/auth/session.guard';
import { CountriesNotOfferedController } from '../src/countries/countries-not-offered.controller';
import { CountriesNotOfferedService } from '../src/countries/countries-not-offered.service';
import { CountryListService } from '../src/countries/country-list.service';
import { COUNTRY_NAMES_LEASE_MS, CountryNamesJob } from '../src/countries/country-names.job';
import { COUNTRIES_NOT_OFFERED_MAX_AGE_MS, CountryOffer } from '../src/countries/country-offer';
import { PersistenceModule } from '../src/infra/persistence.module';
import { PHONE_NUMBERS_PORT } from '../src/infra/tokens';
import { GeoController } from '../src/geo/geo.controller';
import { TIMED_JOB_WORDS } from '../src/ops/timed-job-words';
import { clusterHarness } from './cluster-harness';

const phones = new LibphonenumberPhoneCodes();
const country = (code: string, name: string, callingCode: string): GeoCountry => ({
	code,
	name,
	callingCode,
	subdivisionLabel: 'state',
	postalCodeLabel: 'postcode',
	postalCodeRequired: false,
	postalCodePattern: null,
	mobileLengths: [10],
	hasSubdivisions: false,
});
const DATA = [
	country('BM', 'Bermuda', '1'),
	country('CW', 'Curaçao', '599'),
	country('IN', 'India', '91'),
	country('KI', 'Kiribati', '686'),
	country('SM', 'San Marino', '378'),
	country('US', 'United States', '1'),
];
const row = (code: string, over: Partial<CountryNotOfferedRecord> = {}): CountryNotOfferedRecord => {
	const from = DATA.find((one) => one.code === code) as GeoCountry;
	return {
		code,
		name: from.name,
		callingCode: from.callingCode,
		note: 'Not on MSG91’s SMS country list',
		addedAt: '2026-12-24T04:00:00.000Z',
		addedBy: null,
		changedAt: null,
		changedBy: null,
		removedAt: null,
		removedBy: null,
		...over,
	};
};

/** The collection in memory, by the port's own rules: a removed row stays, and a listed one can't be added again. */
class MemoryCountries implements CountryNotOfferedRepository {
	readonly rows = new Map<string, CountryNotOfferedRecord>();
	constructor(...codes: string[]) {
		for (const code of codes) this.rows.set(code, row(code));
	}
	listed = vi.fn(async () => [...this.rows.values()].filter((one) => !one.removedAt));
	async add(record: CountryNotOfferedRecord) {
		if (this.rows.get(record.code)?.removedAt === null) return false;
		this.rows.set(record.code, record);
		return true;
	}
	private patch(code: string, change: Partial<CountryNotOfferedRecord>) {
		const now = this.rows.get(code);
		if (!now || now.removedAt) return false;
		this.rows.set(code, { ...now, ...change });
		return true;
	}
	async changeNote(code: string, note: string, by: string | null, at: string) {
		return this.patch(code, { note, changedBy: by, changedAt: at });
	}
	async remove(code: string, by: string | null, at: string) {
		return this.patch(code, { removedBy: by, removedAt: at });
	}
	async refreshCopies(countries: readonly { code: string; name: string; callingCode: string }[]) {
		return countries.filter(({ code, ...copy }) => this.patch(code, copy)).length;
	}
}

const ACTOR = { userId: 'adm_1', requestId: 'req-1' };

function page(repo = new MemoryCountries('SM', 'KI'), data: GeoCountry[] = DATA) {
	const audited: AuditLog[] = [];
	const records: CountryUseRepository = {
		inRecords: async () => ({ addresses: new Map([['SM', 2]]), orders: new Map([['SM', 1]]), ordersInAny: 1 }),
		async *accountMobiles() {
			yield '+37866661212';
		},
	};
	const geo = {
		countries: async () => data,
		country: async (code: string) => data.find((one) => one.code === code) ?? null,
	};
	const cluster = clusterHarness();
	const bump = vi.spyOn(cluster.signals, 'bump');
	const service = new CountriesNotOfferedService(
		repo,
		records,
		geo as never,
		phones,
		{ getSettings: async () => null },
		{ append: async (entry: AuditLog) => (audited.push(entry), entry) } as never,
		{ withTransaction: (work: (context: object) => unknown) => work({}) } as never,
		cluster.signals,
	);
	return { service, repo, audited, bump, cluster, geo };
}

const refusalOf = async (work: Promise<unknown>) => {
	const error = (await work.then(
		() => null,
		(reason: unknown) => reason,
	)) as BadRequestException | null;
	expect(error?.getStatus?.()).toBe(400);
	return (error?.getResponse() as { issues: unknown[] }).issues;
};

describe('Settings › Countries we don’t offer: the page', () => {
	it('lists the countries by name with what uses each one today', async () => {
		const { service } = page();
		const answer = await service.view();
		expect(CountriesNotOfferedResponse.parse(answer)).toEqual(answer);
		expect(answer).toEqual({
			rows: [
				{
					code: 'KI',
					name: 'Kiribati',
					callingCode: '686',
					note: 'Not on MSG91’s SMS country list',
					inUse: { addresses: 0, accounts: 0, orders: 0 },
				},
				{
					code: 'SM',
					name: 'San Marino',
					callingCode: '378',
					note: 'Not on MSG91’s SMS country list',
					inUse: { addresses: 2, accounts: 1, orders: 1 },
				},
			],
			inUse: { addresses: 2, accounts: 1, orders: 1 },
		});
	});

	it('adds a country with the data’s own name and code, in the trail, and tells every copy', async () => {
		const { service, repo, audited, bump } = page();
		const answer = await service.add(ACTOR, { code: 'CW', note: '' });
		expect(answer.rows.map((one) => one.code)).toEqual(['CW', 'KI', 'SM']);
		expect(repo.rows.get('CW')).toMatchObject({ name: 'Curaçao', callingCode: '599', note: '', addedBy: 'adm_1' });
		expect(audited).toEqual([
			expect.objectContaining({
				action: 'country.not_offered.add',
				entityType: 'country_not_offered',
				entityId: 'CW',
				actorUserId: 'adm_1',
				requestId: 'req-1',
				diffs: [
					{ field: 'country', before: null, after: 'Curaçao' },
					{ field: 'note', before: null, after: null },
				],
				metadata: { country: 'Curaçao', callingCode: '599' },
			}),
		]);
		expect(bump).toHaveBeenCalledWith('countries-not-offered');
	});

	it('refuses the shop’s own country, one that is not in the data and one already listed, changing nothing', async () => {
		const { service, repo, audited, bump } = page();
		expect(await refusalOf(service.add(ACTOR, { code: 'IN', note: '' }))).toEqual([
			expect.objectContaining({
				code: 'country_is_the_shops_own',
				path: 'code',
				params: { country: 'India', countryCode: 'IN' },
			}),
		]);
		expect(await refusalOf(service.add(ACTOR, { code: 'ZZ', note: '' }))).toEqual([
			expect.objectContaining({ code: 'unknown_country' }),
		]);
		expect(await refusalOf(service.add(ACTOR, { code: 'SM', note: '' }))).toEqual([
			expect.objectContaining({ code: 'country_already_listed' }),
		]);
		expect([...repo.rows.keys()]).toEqual(['SM', 'KI']);
		expect(audited).toEqual([]);
		expect(bump).not.toHaveBeenCalled();
	});

	it('changes a note; the note it already has writes nothing', async () => {
		const { service, repo, audited, bump } = page();
		await service.change(ACTOR, 'SM', { code: 'SM', note: 'Not on MSG91’s SMS country list' });
		expect(audited).toEqual([]);
		expect(bump).not.toHaveBeenCalled();
		await service.change(ACTOR, 'SM', { code: 'SM', note: 'No route' });
		expect(repo.rows.get('SM')).toMatchObject({ note: 'No route', changedBy: 'adm_1' });
		expect(audited).toEqual([
			expect.objectContaining({
				action: 'country.not_offered.change',
				diffs: [{ field: 'note', before: 'Not on MSG91’s SMS country list', after: 'No route' }],
			}),
		]);
		expect(bump).toHaveBeenCalledTimes(1);
	});

	it('puts another country in a row’s place: the old one is offered again', async () => {
		const { service, repo, audited } = page();
		const answer = await service.change(ACTOR, 'SM', { code: 'CW', note: 'No route' });
		expect(answer.rows.map((one) => one.code)).toEqual(['CW', 'KI']);
		expect(repo.rows.get('SM')).toMatchObject({ removedBy: 'adm_1', removedAt: expect.any(String) });
		expect(audited.map((one) => one.action)).toEqual(['country.not_offered.remove', 'country.not_offered.add']);
	});

	it('removes a country, and says so when it is not on the list', async () => {
		const { service, audited } = page();
		const answer = await service.remove(ACTOR, 'SM');
		expect(answer.rows.map((one) => one.code)).toEqual(['KI']);
		expect(audited).toEqual([
			expect.objectContaining({
				action: 'country.not_offered.remove',
				diffs: [{ field: 'country', before: 'San Marino', after: null }],
			}),
		]);
		await expect(service.remove(ACTOR, 'SM')).rejects.toMatchObject({
			response: { issues: [{ code: 'country_not_listed' }] },
		});
		await expect(service.change(ACTOR, 'SM', { code: 'SM', note: '' })).rejects.toMatchObject({
			response: { issues: [{ code: 'country_not_listed' }] },
		});
	});

	it('says so when somebody else took the country off in the same moment', async () => {
		const { service, repo, audited } = page();
		vi.spyOn(repo, 'remove').mockResolvedValue(false);
		vi.spyOn(repo, 'changeNote').mockResolvedValue(false);
		await expect(service.remove(ACTOR, 'SM')).rejects.toMatchObject({
			response: { issues: [{ code: 'country_not_listed' }] },
		});
		await expect(service.change(ACTOR, 'SM', { code: 'SM', note: 'x' })).rejects.toMatchObject({
			response: { issues: [{ code: 'country_not_listed' }] },
		});
		expect(audited).toEqual([]);
	});

	it('works without the change records (a script)', async () => {
		const { repo, geo } = page();
		const service = new CountriesNotOfferedService(
			repo,
			{
				inRecords: async () => ({ addresses: new Map(), orders: new Map(), ordersInAny: 0 }),
				async *accountMobiles() {},
			},
			geo as never,
			phones,
			{ getSettings: async () => ({ homeCountry: 'IN' }) as never },
			{ append: async (entry: AuditLog) => entry } as never,
			{ withTransaction: (work: (context: object) => unknown) => work({}) } as never,
		);
		expect((await service.remove(ACTOR, 'SM')).rows.map((one) => one.code)).toEqual(['KI']);
	});
});

describe('the names and calling codes follow the country data', () => {
	it('writes what the data now gives differently, once, and tells every copy', async () => {
		const renamed = DATA.map((one) => (one.code === 'SM' ? { ...one, name: 'Republic of San Marino' } : one));
		const { service, repo, bump, cluster } = page(new MemoryCountries('SM', 'KI'), renamed);
		const job = new CountryNamesJob(service, cluster.jobs);
		job.onModuleInit();
		await cluster.jobs.poll('countries-not-offered-names');
		expect(repo.rows.get('SM')?.name).toBe('Republic of San Marino');
		expect(bump).toHaveBeenCalledTimes(1);
		expect(await service.refreshCopies()).toBeUndefined();
		expect(COUNTRY_NAMES_LEASE_MS).toBeGreaterThan(0);
		expect(TIMED_JOB_WORDS['countries-not-offered-names']?.title).toBeTruthy();
	});

	it('says what it changed, and nothing when the row went meanwhile', async () => {
		const renamed = DATA.map((one) => (one.code === 'KI' ? { ...one, callingCode: '687' } : one));
		const { service, repo } = page(new MemoryCountries('KI'), renamed);
		const refresh = vi.spyOn(repo, 'refreshCopies').mockResolvedValueOnce(0);
		expect(await service.refreshCopies()).toBeUndefined();
		refresh.mockRestore();
		expect(await service.refreshCopies()).toBe('Countries we don’t offer: Kiribati follow the country data');
		// Outside the API app there is no timed job to register.
		new CountryNamesJob(service).onModuleInit();
	});
});

describe('the list the checks read', () => {
	afterEach(() => vi.useRealTimers());

	it('hears of a change made in another copy, and in the worker after half a minute', async () => {
		vi.useFakeTimers({ toFake: ['Date'] });
		const a = clusterHarness('copy-a');
		const b = clusterHarness('copy-b', Date.now, a.shared);
		b.signals.start();
		const repo = new MemoryCountries('SM');
		const there = new CountryOffer(repo, phones, b.signals);
		const worker = new CountryOffer(repo, phones);
		expect((await there.listed()).map((one) => one.code)).toEqual(['SM']);
		expect((await worker.listed()).map((one) => one.code)).toEqual(['SM']);

		await repo.add(row('KI'));
		await a.signals.bump('countries-not-offered');
		await vi.waitFor(async () => expect((await there.listed()).map((one) => one.code)).toEqual(['SM', 'KI']));
		expect((await worker.listed()).map((one) => one.code)).toEqual(['SM']);
		vi.setSystemTime(Date.now() + COUNTRIES_NOT_OFFERED_MAX_AGE_MS + 1);
		expect((await worker.listed()).map((one) => one.code)).toEqual(['SM', 'KI']);
		await b.signals.stop();
	});

	it('lets nothing through while the list can’t be read, and reads it again on the next check', async () => {
		const repo = new MemoryCountries('SM');
		repo.listed.mockRejectedValueOnce(new Error('database down'));
		const offer = new CountryOffer(repo, phones);
		await expect(offer.refuseMobile('+37866661212', 'phone')).rejects.toThrow('database down');
		expect(await refusalOf(offer.refuseMobile('+37866661212', 'phone'))).toHaveLength(1);
	});

	it('is made once for the whole API, following the change records there and none in the worker', async () => {
		const providers = Reflect.getMetadata('providers', PersistenceModule) as {
			provide: unknown;
			useFactory?: (...asked: unknown[]) => unknown;
		}[];
		const made = (token: unknown, ...asked: unknown[]) =>
			providers.find((one) => one.provide === token)?.useFactory?.(...asked);
		const numbers = made(PHONE_NUMBERS_PORT);
		expect(numbers).toBeInstanceOf(LibphonenumberPhoneCodes);
		const { signals } = clusterHarness('copy-a');
		const cache = vi.spyOn(signals, 'cache');
		const inApi = made(CountryOffer, new MemoryCountries('SM'), numbers, signals) as CountryOffer;
		expect(cache.mock.calls[0]?.[0]).toBe('countries-not-offered');
		const inWorker = made(CountryOffer, new MemoryCountries('SM'), numbers, undefined) as CountryOffer;
		expect(cache).toHaveBeenCalledTimes(1);
		for (const offer of [inApi, inWorker]) expect(await offer.listed()).toHaveLength(1);
	});

	it('refuses a listed country and a number of one, by the country’s name', async () => {
		const offer = new CountryOffer(new MemoryCountries('SM'), phones);
		const sanMarino = {
			message: 'We don’t offer San Marino.',
			code: 'country_not_offered',
			params: { country: 'San Marino', countryCode: 'SM' },
		};
		expect(await refusalOf(offer.refuseMobile('+37866661212', 'phone'))).toEqual([{ path: 'phone', ...sanMarino }]);
		expect(await refusalOf(offer.refuseCountry('SM', 'abroad.countryCode'))).toEqual([
			{ path: 'abroad.countryCode', ...sanMarino },
		]);
		expect(
			await refusalOf(
				offer.refuseAddress({ countryCode: 'SM', mobile: { countryCallingCode: '378', number: '66661212' } }),
			),
		).toEqual([
			{ path: 'countryCode', ...sanMarino },
			{ path: 'mobile', ...sanMarino },
		]);
	});

	it('leaves the rest alone, and what a record already has', async () => {
		const offer = new CountryOffer(new MemoryCountries('SM'), phones);
		await offer.refuseMobile('+919830012345', 'phone');
		await offer.refuseMobile('+37866661212', 'phone', '+37866660000');
		expect(await refusalOf(offer.refuseMobile('+37866661212', 'phone', '+919830012345'))).toHaveLength(1);
		await offer.refuseCountry(undefined, 'abroad.countryCode');
		await offer.refuseCountry('IN', 'abroad.countryCode');
		await offer.refuseCountry('SM', 'abroad.countryCode', 'SM');
		await offer.refuseAddress({ countryCode: 'SM' }, { countryCode: 'SM' });
		await offer.refuseAddress({ countryCode: 'IN' });
	});
});

describe('GET /geo/countries: the one list', () => {
	const list = (repo: MemoryCountries, geo: { countries: () => Promise<GeoCountry[]> }) =>
		new CountryListService(geo as never, phones, new CountryOffer(repo, phones));

	it('gives the countries offered, those that are not, and a version that follows the content', async () => {
		const geo = { countries: async () => DATA };
		const lists = list(new MemoryCountries('SM', 'KI'), geo);
		const answer = await lists.list();
		expect(CountryListResponse.parse(answer)).toEqual(answer);
		expect(answer.countries.map((one) => `${one.code} +${one.phoneCode}`)).toEqual([
			'BM +1441',
			'CW +599',
			'IN +91',
			'US +1',
		]);
		expect(answer.notOffered.map((one) => one.code)).toEqual(['KI', 'SM']);
		// Another copy with the same rows gives the same version; another list, another version.
		expect((await list(new MemoryCountries('SM', 'KI'), geo).list()).version).toBe(answer.version);
		expect((await list(new MemoryCountries('SM'), geo).list()).version).not.toBe(answer.version);
	});

	it('asks again after country data that could not be read', async () => {
		const geo = { countries: vi.fn(async () => DATA) };
		geo.countries.mockRejectedValueOnce(new Error('no file'));
		const lists = list(new MemoryCountries('SM'), geo);
		await expect(lists.list()).rejects.toThrow('no file');
		expect((await lists.list()).countries).toHaveLength(5);
	});

	it('is public, and one country answers even when it is not offered, so a saved address keeps its State', async () => {
		const geo = {
			countries: async () => DATA,
			country: async (code: string) => DATA.find((one) => one.code === code),
		};
		const lists = list(new MemoryCountries('SM'), geo);
		const controller = new GeoController(geo as never, lists);
		expect((await controller.countries()).notOffered.map((one) => one.code)).toEqual(['SM']);
		expect(await controller.country('SM')).toMatchObject({ code: 'SM' });
		expect(Reflect.getMetadata(PUBLIC_ROUTE_KEY, GeoController.prototype.countries)).toBeTruthy();
	});
});

describe('the admin routes', () => {
	const service = {
		view: vi.fn(async () => 'page'),
		add: vi.fn(async () => 'page'),
		change: vi.fn(async () => 'page'),
		remove: vi.fn(async () => 'page'),
	};
	const controller = new CountriesNotOfferedController(service as never);
	const principal = { userId: 'adm_1' } as never;

	it('reads with See Settings pages and changes with Change Settings', () => {
		const asks = (name: 'view' | 'add' | 'change' | 'remove') =>
			new Reflector().get(PERMISSIONS_KEY, CountriesNotOfferedController.prototype[name]);
		expect(asks('view')).toEqual(['setting.index']);
		for (const name of ['add', 'change', 'remove'] as const) expect(asks(name)).toEqual(['setting.edit']);
	});

	it('hands each change on with who made it', async () => {
		expect(await controller.view()).toBe('page');
		const request = { id: 'req-9' } as never;
		const write = { code: 'SM', note: '' };
		await controller.add(write, principal, request);
		await controller.change('SM', write, principal, { id: 7 } as never);
		await controller.remove('SM', principal, request);
		expect(service.add).toHaveBeenCalledWith({ userId: 'adm_1', requestId: 'req-9' }, write);
		expect(service.change).toHaveBeenCalledWith({ userId: 'adm_1', requestId: null }, 'SM', write);
		expect(service.remove).toHaveBeenCalledWith({ userId: 'adm_1', requestId: 'req-9' }, 'SM');
		expect(() => controller.remove('SM', undefined, request)).toThrow(UnauthorizedException);
	});
});
