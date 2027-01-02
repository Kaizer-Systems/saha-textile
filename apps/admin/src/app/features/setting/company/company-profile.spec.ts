import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { provideTanStackQuery, QueryClient } from '@tanstack/angular-query-experimental';
import { NEVER, type Observable, ReplaySubject, Subject, defer, map, of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { AccountsTemplatesGateway } from '@core/accounts/accounts-templates.gateway';
import { refused, speak } from '@core/accounts/cash-short.testing';
import { refusedStep } from '@core/accounts/refused-screen.testing';
import { CompanyGateway } from '@core/company/company.gateway';
import { dayLimits } from '@core/date-rules/day-limits.testing';
import { setDateLanguage } from '@core/i18n/date-language';
import { LocationsGateway } from '@core/locations/locations.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { DetailChanges } from '@shared/components/detail-change/detail-changes';

import { CompanyProfileSettings } from './company-profile';

import type { BooksStartState, CompanyProfile, LocationChip, TemplatesOpen } from '@saha-textile/contracts';

const profile = (patch: Partial<CompanyProfile> = {}): CompanyProfile => ({
	kind: 'proprietorship',
	legalName: 'K.R. Marketing',
	tradeName: 'Saha Textile',
	pan: 'DBYPS6736R',
	tan: null,
	cin: null,
	llpin: null,
	udyam: null,
	financialYearStartMonth: 4,
	booksStartOn: '2026-04-01',
	homeCurrency: 'INR',
	proprietor: null,
	otherBusinesses: [],
	partners: [],
	partnersCapital: 'fixed_with_current',
	deedFrom: null,
	interestBasis: 'daily',
	lossYearCharges: false,
	earlierDeeds: [],
	directors: [],
	shareholders: [],
	authorisedCapitalINR: 0,
	paidUpCapitalINR: 0,
	faceValueINR: 10,
	nomineeName: null,
	revision: 1,
	updatedAt: '2026-11-23T10:00:00.000Z',
	updatedBy: null,
	...patch,
});

/** The day the books start, set and confirmed. */
const started: BooksStartState = {
	booksStartOn: '2026-04-01',
	confirmedAt: '2026-11-23T10:00:00.000Z',
	proposed: null,
	basis: 'set',
	earliestEntryOn: '2026-04-05',
	openingBalancesOn: '2026-03-31',
};
/** The same day, set before anything stands in the books. */
const empty: BooksStartState = { ...started, earliestEntryOn: null, openingBalancesOn: null };

const GARIAHAT = { id: 'loc_gar', name: 'Gariahat', shortCode: 'GAR' };
const BARASAT = { id: 'loc_bar', name: 'Barasat', shortCode: 'BAR' };
/** Somebody who works at every location. */
const everywhere: LocationChip = {
	current: null,
	allLocations: true,
	choices: [GARIAHAT, BARASAT],
	elsewhere: [],
	lookOnly: [],
	maySwitch: true,
	maySeeAll: true,
};

function setup(
	current: CompanyProfile | null,
	permissions = ['setting.index', 'company.edit'],
	options: {
		booksSetUp?: boolean;
		failSave?: boolean;
		saveError?: string;
		start?: BooksStartState;
		confirmError?: unknown;
		partnerPay?: TemplatesOpen['partnerPay'];
		/** The header's answer about locations; one still on its way, or that couldn't be read. */
		places?: Observable<LocationChip>;
		/** The page's other reads, when they come later than the company or fail. */
		opensRead?: (opens: TemplatesOpen) => Observable<TemplatesOpen>;
		startRead?: Observable<BooksStartState>;
		/** How often a read that failed is tried again. */
		retry?: number;
		administrator?: boolean;
	} = {},
) {
	const gateway = {
		profile: vi.fn(() => (current ? of(current) : NEVER)),
		names: () => of({ since: null, rows: [] }),
		booksStart: vi.fn(() => options.startRead ?? of(options.start ?? started)),
		turnover: () =>
			of({
				financialYear: '2025-26',
				readIn: '2026-27',
				record: null,
				years: [],
				rows: [],
				earlier: [],
				updatedAt: null,
			}),
		confirmBooksStart: vi.fn(() => (options.confirmError ? throwError(() => options.confirmError) : of(started))),
		saveProfile: vi.fn(() => (options.failSave ? throwError(() => new Error('down')) : of(current))),
		saveWithBooks: vi.fn(() =>
			options.saveError
				? throwError(() => ({ error: { issues: [{ message: options.saveError }] } }))
				: of(current),
		),
	};
	const opens: TemplatesOpen = {
		charts: [
			{ code: 'CH-COMMON', name: 'Shared chart', version: 2 },
			{ code: 'CH-PROP', name: 'Proprietor', version: 1 },
		],
		taxRules: [{ code: 'RS-RCM', name: 'Reverse-charge list', version: 1, entries: 4 }],
		reports: [],
		locked: 4,
		booksSetUp: options.booksSetUp ?? false,
		partnerPay: options.partnerPay ?? null,
	};
	const templates = { opens: vi.fn(() => options.opensRead?.(opens) ?? of(opens)) };
	const notifier = { showSuccess: vi.fn(), showError: vi.fn() };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			CompanyProfileSettings,
			TranslocoTestingModule.forRoot({
				langs: { en: {} },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			provideRouter([]),
			provideTanStackQuery(
				new QueryClient({ defaultOptions: { queries: { retry: options.retry ?? false, retryDelay: 0 } } }),
			),
			{ provide: CompanyGateway, useValue: gateway },
			{ provide: AccountsTemplatesGateway, useValue: templates },
			{ provide: LocationsGateway, useValue: { chip: () => options.places ?? of(everywhere) } },
			dayLimits('2026-12-26').provider,
			{
				provide: AuthStore,
				useValue: {
					permissions: signal(permissions),
					administrator: signal(options.administrator ?? false),
				},
			},
			{ provide: NotificationService, useValue: notifier },
		],
	});
	const fixture = TestBed.createComponent(CompanyProfileSettings);
	return { fixture, page: fixture.componentInstance, gateway, templates, notifier };
}
const settle = async (fixture: ReturnType<typeof setup>['fixture']) => {
	for (let i = 0; i < 4; i++) {
		await new Promise((r) => setTimeout(r, 0));
		fixture.detectChanges();
	}
};

describe('Settings › Company (accounts brief J1, CT1–CT6)', () => {
	it('offers five kinds with public limited switched off, and says what the kind sets', async () => {
		const { fixture, page } = setup(profile());
		await settle(fixture);
		const el: HTMLElement = fixture.nativeElement;
		expect(el.querySelectorAll('input[name="co_kind"]').length).toBe(5);
		expect(page.effects()?.incomeTaxReturn).toBe('ITR-3');
		expect(page.problems()).toEqual(['proprietor_needed']);
		expect((el.querySelector('#co_save') as HTMLButtonElement).disabled).toBe(true);
	});

	it('a partnership needs two partners whose shares make 100%, then saves with the copy read', async () => {
		const { fixture, page, gateway } = setup(profile(), undefined, { start: empty });
		await settle(fixture);
		page.pickKind('partnership');
		page.addPartner();
		page.addPartner();
		const [a, b] = page.form()!.partners;
		page.patchPartner(a!.id, { name: 'Partner A', pan: 'ABCDE1234F', profitSharePercent: 60 });
		page.patchPartner(b!.id, { name: 'Partner B', pan: 'ABCDE1235F', profitSharePercent: 30 });
		expect(page.problems()).toContain('partner_shares_total_100');
		page.patchPartner(b!.id, { profitSharePercent: 40 });
		expect(page.problems()).toEqual([]);
		await page.save();
		expect(gateway.saveProfile).toHaveBeenCalledWith(
			expect.objectContaining({ kind: 'partnership' }),
			'2026-11-23T10:00:00.000Z',
			null,
		);
	});

	it('asks what kind of change a new name is, and keeps what was typed when that window is left', async () => {
		const ask = vi.spyOn(DetailChanges.prototype, 'save');
		const { fixture, page, gateway, notifier } = setup(profile(), undefined, { start: empty });
		await settle(fixture);
		page.setProprietor({ name: 'Owner', pan: 'ABCPS1234D', openingCapitalINR: 0 });
		page.set('legalName', 'K.R. Marketing House');
		ask.mockResolvedValueOnce(null);
		await page.save();
		expect([notifier.showSuccess.mock.calls.length, page.form()?.legalName, page.saving()]).toEqual([
			0,
			'K.R. Marketing House',
			false,
		]);
		const change = { kind: 'day', on: '2026-12-26' } as never;
		ask.mockImplementationOnce(async (_question, save) => ({ saved: await save(change), change }));
		await page.save();
		expect(ask.mock.lastCall?.[0]).toEqual({
			subject: { kind: 'company', id: 'company' },
			was: { name: 'K.R. Marketing', tradeName: 'Saha Textile', pan: 'DBYPS6736R' },
			is: { name: 'K.R. Marketing House', tradeName: 'Saha Textile', pan: 'DBYPS6736R' },
		});
		expect(gateway.saveProfile).toHaveBeenLastCalledWith(
			expect.objectContaining({ legalName: 'K.R. Marketing House' }),
			'2026-11-23T10:00:00.000Z',
			change,
		);
		expect(notifier.showSuccess).toHaveBeenCalledTimes(1);
		ask.mockRestore();
	});

	it('is read-only without company.edit', async () => {
		const { fixture } = setup(profile(), ['setting.index']);
		await settle(fixture);
		expect(fixture.nativeElement.querySelector('#co_save')).toBeNull();
	});

	it('names each tax rule the kind opens, with a comma straight after all but the last', async () => {
		const { fixture } = setup(profile(), undefined, {
			opensRead: (opens) =>
				of({ ...opens, taxRules: [...opens.taxRules, { ...opens.taxRules[0], code: 'RS-LIMITS' }] }),
		});
		await settle(fixture);
		const line = fixture.nativeElement.querySelector('#co_opens')?.textContent.replace(/\s+/g, ' ');
		expect(line).toContain('co_opens_tax_rules: co_opens_rule, co_opens_rule co_opens_locked');
	});

	it('says what the kind opens, sets up the books with the first save, then keeps the kind (AT1)', async () => {
		const owner = { proprietor: { name: 'Owner', pan: 'ABCPS1234D', openingCapitalINR: 0 } };
		const fresh = setup(profile(owner), ['setting.index', 'company.edit', 'accounts_template.edit']);
		expect(fresh.page.booksSetUp()).toBe(false);
		await settle(fresh.fixture);
		expect(fresh.fixture.nativeElement.querySelector('#co_opens')?.textContent).toContain('Shared chart v2');
		const read = fresh.templates.opens.mock.calls.length;
		await fresh.page.save();
		// One request saves the company and sets up its books; what the kind opens is then read again.
		expect(fresh.gateway.saveWithBooks.mock.calls).toEqual([
			[expect.objectContaining({ kind: 'proprietorship' }), '2026-11-23T10:00:00.000Z', null],
		]);
		expect(fresh.gateway.saveProfile).not.toHaveBeenCalled();
		await settle(fresh.fixture);
		expect(fresh.templates.opens.mock.calls.length).toBeGreaterThan(read);
		expect(fresh.notifier.showSuccess).toHaveBeenCalledWith('company_saved');
		const noRight = setup(profile(owner));
		await settle(noRight.fixture);
		await noRight.page.save();
		expect([noRight.gateway.saveWithBooks.mock.calls, noRight.gateway.saveProfile.mock.calls.length]).toEqual([
			[],
			1,
		]);
		const set = setup(profile(owner), ['setting.index', 'company.edit', 'accounts_template.edit'], {
			booksSetUp: true,
		});
		await settle(set.fixture);
		expect(set.page.booksSetUp()).toBe(true);
		set.page.pickKind('llp');
		expect(set.page.form()?.kind).toBe('proprietorship');
		await set.page.save();
		expect([set.gateway.saveWithBooks.mock.calls, set.gateway.saveProfile.mock.calls.length]).toEqual([[], 1]);
		// Refused, nothing is saved and nothing read again: the form keeps what was typed.
		const late = setup(profile(owner), ['setting.index', 'company.edit', 'accounts_template.edit'], {
			saveError: 'company_profile_changed',
		});
		await settle(late.fixture);
		late.page.set('tradeName', 'Typed here');
		await late.page.save();
		expect(late.notifier.showError).toHaveBeenCalledWith('co_problem_company_profile_changed');
		expect([late.page.form()?.tradeName, late.gateway.profile.mock.calls.length]).toEqual(['Typed here', 1]);
		const refused = setup(profile(owner), ['setting.index', 'company.edit'], { failSave: true });
		await settle(refused.fixture);
		await refused.page.save();
		expect(refused.notifier.showError).toHaveBeenCalled();
		expect(refused.page.saving()).toBe(false);
	});

	describe('the books belong to the whole company', () => {
		const owned = profile({ proprietor: { name: 'Owner', pan: 'ABCPS1234D', openingCapitalINR: 0 } });
		const noTemplates = ['setting.index', 'company.edit'];
		const rights = [...noTemplates, 'accounts_template.edit'];
		const atOne: LocationChip = { ...everywhere, choices: [GARIAHAT], elsewhere: [BARASAT], maySeeAll: false };
		const button = (fixture: ReturnType<typeof setup>['fixture']) =>
			fixture.nativeElement.querySelector('#co_save') as HTMLButtonElement;
		/** What the button says, and what one press of it sends: the company with its books, or the company by itself. */
		const pressed = async (permissions: string[], options: Parameters<typeof setup>[2]) => {
			const { fixture, gateway, notifier } = setup(owned, permissions, options);
			await settle(fixture);
			const says = button(fixture).textContent?.trim();
			button(fixture).click();
			await settle(fixture);
			expect(notifier.showSuccess).toHaveBeenCalledExactlyOnceWith('company_saved');
			return [says, gateway.saveWithBooks.mock.calls.length, gateway.saveProfile.mock.calls.length];
		};
		const both = ['co_save_set_up', 1, 0];
		const alone = ['save', 0, 1];

		it('offers them to somebody who works at every location and may change the templates', async () => {
			expect(await pressed(rights, { places: of(everywhere) })).toEqual(both);
			// Every location by name, and a company that has none open yet.
			expect(await pressed(rights, { places: of({ ...everywhere, maySeeAll: false }) })).toEqual(both);
			expect(await pressed(rights, { places: of({ ...everywhere, choices: [], maySeeAll: false }) })).toEqual(
				both,
			);
		});

		it('says Save, and saves the company by itself, without the templates right or without every location', async () => {
			expect(await pressed(noTemplates, { places: of(everywhere) })).toEqual(alone);
			expect(await pressed(rights, { places: of(atOne) })).toEqual(alone);
			// A location they can only look at is not one they work at.
			const looksAt = { ...atOne, elsewhere: [], lookOnly: [BARASAT] };
			expect(await pressed(rights, { places: of(looksAt) })).toEqual(alone);
		});

		/** Every text the button shows from now on, each once, in order; what the page shows before it has opened is null. */
		const watched = async (fixture: ReturnType<typeof setup>['fixture'], ...steps: (() => void)[]) => {
			const seen: (string | null)[] = [];
			for (const step of [() => undefined, ...steps]) {
				step();
				for (let i = 0; i < 6; i++) {
					await new Promise((r) => setTimeout(r, 0));
					fixture.detectChanges();
					const says = button(fixture)?.textContent?.trim() ?? null;
					expect(!!fixture.nativeElement.querySelector('#co_legal')).toBe(says !== null);
					if (!seen.length || seen.at(-1) !== says) seen.push(says);
				}
			}
			return seen;
		};

		it('stays loading until where the person works is read, last of all, then shows the right button once', async () => {
			for (const [answer, says, saves] of [
				[everywhere, 'co_save_set_up', [1, 0]],
				[atOne, 'save', [0, 1]],
			] as const) {
				const places = new Subject<LocationChip>();
				// Kept for the save, which reads the page again.
				const startRead = new ReplaySubject<BooksStartState>(1);
				const { fixture, page, gateway } = setup(owned, rights, { places, startRead });
				expect(await watched(fixture, () => startRead.next(started))).toEqual([null]);
				expect(await watched(fixture, () => places.next(answer))).toEqual([null, says]);
				expect(gateway.profile).toHaveBeenCalledTimes(1);
				await page.save();
				expect([gateway.saveWithBooks.mock.calls.length, gateway.saveProfile.mock.calls.length]).toEqual(saves);
			}
		});

		it('doesn’t let one lost try decide the button: only a read that failed for good leaves Save', async () => {
			/** Fails this many times, then answers. */
			const lost = <T>(times: number, answer: T) => {
				let tries = 0;
				return defer(() => (tries++ < times ? throwError(() => new Error('down')) : of(answer)));
			};
			for (const [times, says] of [
				[1, 'co_save_set_up'],
				[2, 'save'],
			] as const) {
				const places = setup(owned, rights, { retry: 1, places: lost(times, everywhere) });
				expect(await watched(places.fixture)).toEqual([null, says]);
				let opensRead: Observable<TemplatesOpen> | undefined;
				const opened = setup(owned, rights, {
					retry: 1,
					opensRead: (opens) => (opensRead ??= lost(times, opens)),
				});
				expect(await watched(opened.fixture)).toEqual([null, says]);
			}
		});

		it('never offers books that are set up, and doesn’t know it while what the kind opens is unread', async () => {
			const answered = new Subject<void>();
			const late = setup(owned, rights, {
				booksSetUp: true,
				opensRead: (opens) => answered.pipe(map(() => opens)),
			});
			expect(await watched(late.fixture, () => answered.next())).toEqual([null, 'save']);
		});

		it('says Save once the books are set up with the company', async () => {
			const { fixture, page, gateway } = setup(owned, rights);
			expect((await watched(fixture)).at(-1)).toBe('co_save_set_up');
			await page.save();
			expect(await watched(fixture)).toEqual(['save']);
			await page.save();
			expect([gateway.saveWithBooks.mock.calls.length, gateway.saveProfile.mock.calls.length]).toEqual([1, 1]);
		});

		it('says Save when where the person works couldn’t be read, and stays loading while no answer comes', async () => {
			const unread = throwError(() => new Error('down'));
			expect(await pressed(rights, { places: unread })).toEqual(alone);
			expect(await watched(setup(owned, rights, { places: NEVER }).fixture)).toEqual([null]);
			for (const places of [unread, NEVER]) {
				// An Administrator works everywhere, which the sign-in says by itself, and without the templates right
				// nobody sets up the books: neither waits for the answer.
				expect(await pressed(rights, { places, administrator: true })).toEqual(both);
				expect(await pressed(noTemplates, { places })).toEqual(alone);
			}
		});

		it.each([
			[
				'en',
				'Setting up the books covers the whole company, so it needs someone who works at every location. Nothing was saved. Press Save to save the company by itself.',
				'Save',
			],
			[
				'bn',
				'হিসাবের খাতা তৈরি করা গোটা কোম্পানির কাজ, তাই এমন কাউকে লাগবে যিনি সব লোকেশনে কাজ করেন। কিছু সেভ হয়নি। শুধু কোম্পানির তথ্য সেভ করতে “সেভ করুন” চাপুন।',
				'সেভ করুন',
			],
		] as const)(
			'refused after a location was taken away, in %s: says why, keeps what was typed, then saves the company',
			async (lang, said, save) => {
				const { fixture, page, gateway, notifier } = setup(owned, rights);
				speak(lang);
				await settle(fixture);
				page.set('tradeName', 'Typed here');
				page.setProprietor({ openingCapitalINR: 25_000 });
				const typed = structuredClone(page.form());
				// As the API's place guard answers: its code, beside a sentence in English.
				gateway.saveWithBooks.mockReturnValue(
					throwError(() => refusedStep('location_out_of_scope', { every: 1 })),
				);
				button(fixture).click();
				await settle(fixture);
				expect(notifier.showError).toHaveBeenCalledExactlyOnceWith(said);
				expect([page.form(), gateway.saveProfile.mock.calls.length]).toEqual([typed, 0]);
				expect([button(fixture).textContent?.trim(), button(fixture).disabled]).toEqual([save, false]);
				button(fixture).click();
				await settle(fixture);
				expect(gateway.saveWithBooks).toHaveBeenCalledTimes(1);
				expect(gateway.saveProfile).toHaveBeenCalledExactlyOnceWith(
					expect.objectContaining({ tradeName: 'Typed here', proprietor: typed?.proprietor }),
					'2026-11-23T10:00:00.000Z',
					null,
				);
			},
		);
	});

	it('keeps the kind once the books are set up or an entry stands in them, and says what to do instead', async () => {
		/** Whether another kind can be picked, how many boxes can't be ticked, and whether the page says why. */
		const picked = async (current: CompanyProfile, options: { booksSetUp?: boolean; start?: BooksStartState }) => {
			const { fixture, page } = setup(current, undefined, options);
			await settle(fixture);
			const el: HTMLElement = fixture.nativeElement;
			const off = [...el.querySelectorAll<HTMLInputElement>('input[name="co_kind"]')].filter(
				(box) => box.disabled,
			);
			page.pickKind('llp');
			return [
				page.form()?.kind,
				off.length,
				el.querySelector('#co_opens')?.textContent?.includes('co_kind_locked'),
			];
		};
		const stays = ['proprietorship', 5, true];
		const free = ['llp', 0, false];
		expect(await picked(profile(), { start: empty })).toEqual(free);
		expect(await picked(profile(), { start: empty, booksSetUp: true })).toEqual(stays);
		expect(await picked(profile(), { start: { ...empty, earliestEntryOn: '2026-04-05' } })).toEqual(stays);
		expect(await picked(profile(), { start: { ...empty, openingBalancesOn: '2026-03-31' } })).toEqual(stays);
		// Nobody has said the kind yet: the first choice is free whatever stands in the books.
		expect(await picked(profile({ updatedAt: null }), { start: started })).toEqual(free);
	});

	it('edits owners, directors, shareholders and other businesses, and does nothing before the profile is read', async () => {
		const { page, gateway } = setup(null);
		expect([page.effects(), page.problems(), page.shareTotal(), page.totalShares()]).toEqual([null, [], 0, 0]);
		page.addPartner();
		page.patchPartner('x', {});
		page.removePartner('x');
		page.addDirector();
		page.patchDirector('x', {});
		page.removeDirector('x');
		page.addShareholder();
		page.patchShareholder('x', {});
		page.removeShareholder('x');
		page.addOtherBusiness();
		page.patchOtherBusiness(0, {});
		page.removeOtherBusiness(0);
		page.setProprietor({ name: 'A' });
		await page.save();
		expect([page.form(), gateway.saveProfile.mock.calls.length]).toEqual([null, 0]);
		// Read before the profile arrives: the copy on the form decides which save it is over.
		page.form.set(
			profile({ updatedAt: null, proprietor: { name: 'Owner', pan: 'ABCPS1234D', openingCapitalINR: 0 } }),
		);
		await page.save();
		expect(gateway.saveProfile).toHaveBeenLastCalledWith(expect.anything(), null, null);
		page.form.set(profile({ proprietor: { name: 'Owner', pan: 'ABCPS1234D', openingCapitalINR: 0 } }));
		await page.save();
		expect(gateway.saveProfile).toHaveBeenLastCalledWith(expect.anything(), '2026-11-23T10:00:00.000Z', null);
		page.setProprietor({ openingCapitalINR: 5 });
		expect(page.form()?.proprietor).toMatchObject({ name: 'Owner', openingCapitalINR: 5 });
		page.form.set(profile());
		page.setProprietor({ name: 'New' });
		expect(page.form()?.proprietor?.name).toBe('New');
		page.addDirector();
		page.addDirector();
		const [d1, d2] = page.form()!.directors;
		page.patchDirector(d1!.id, { name: 'Director One' });
		expect(page.form()!.directors.map((d) => d.name)).toEqual(['Director One', '']);
		page.removeDirector(d2!.id);
		page.addShareholder();
		page.addShareholder();
		const [h1, h2] = page.form()!.shareholders;
		page.patchShareholder(h1!.id, { shares: 9 });
		expect(page.totalShares()).toBe(10);
		page.removeShareholder(h2!.id);
		page.addPartner();
		page.addPartner();
		const [p1, p2] = page.form()!.partners;
		page.patchPartner(p1!.id, { profitSharePercent: 70 });
		expect(page.shareTotal()).toBe(70);
		page.removePartner(p2!.id);
		page.addOtherBusiness();
		page.addOtherBusiness();
		page.patchOtherBusiness(1, { tradeName: 'Second' });
		expect(page.form()!.otherBusinesses.map((b) => b.tradeName)).toEqual(['', 'Second']);
		page.removeOtherBusiness(0);
		expect(page.form()!.otherBusinesses).toHaveLength(1);
		expect([page.text('  ab1 '), page.text('  ')]).toEqual(['AB1', null]);
		expect([page.num('5'), page.num('x'), page.num(-1)]).toEqual([5, 0, 0]);
		expect([
			page.isCompany('private_limited_opc'),
			page.isCompany('llp'),
			page.isFirm('llp'),
			page.isFirm('private_limited'),
		]).toEqual([true, false, true, false]);
	});

	it('asks for the day the books start when none is set and the books give none (DT-03)', async () => {
		const owner = { name: 'Owner', pan: 'ABCPS1234D', openingCapitalINR: 0 };
		const noDay = { ...started, booksStartOn: null, confirmedAt: null, basis: 'none' as const };
		const asked = setup(profile({ proprietor: owner, booksStartOn: null }), undefined, { start: noDay });
		await settle(asked.fixture);
		expect(asked.page.problems()).toEqual(['books_start_needed']);
		await asked.page.save();
		expect(asked.gateway.saveProfile).not.toHaveBeenCalled();
		asked.page.set('booksStartOn', '2026-04-01');
		expect(asked.page.problems()).toEqual([]);
		// A day the books give is proposed under the box, and is enough to save.
		const proposed = setup(profile({ proprietor: owner, booksStartOn: null }), undefined, {
			start: { ...noDay, proposed: '2026-04-01', basis: 'opening_balances' },
		});
		await settle(proposed.fixture);
		expect(proposed.fixture.nativeElement.querySelector('#co_books_start_proposed')).not.toBeNull();
		expect(proposed.page.problems()).toEqual([]);
	});

	it('confirms a day nobody has confirmed, once nothing else is being changed, or says what stops it', async () => {
		const start = { ...started, confirmedAt: null, fromBooks: '2026-05-01' };
		const button = (fixture: ReturnType<typeof setup>['fixture']) =>
			fixture.nativeElement.querySelector('#co_books_start_confirm') as HTMLButtonElement | null;
		const open = setup(profile(), undefined, { start });
		await settle(open.fixture);
		button(open.fixture)!.click();
		await settle(open.fixture);
		expect(open.gateway.confirmBooksStart).toHaveBeenCalledExactlyOnceWith(
			'2026-04-01',
			'2026-11-23T10:00:00.000Z',
		);
		expect(open.notifier.showSuccess).toHaveBeenCalledWith('co_books_start_confirmed');
		// A form with something not saved yet waits: confirming reads the page again and would lose it.
		open.page.set('tradeName', 'Another name');
		await settle(open.fixture);
		expect(button(open.fixture)?.disabled).toBe(true);
		await open.page.confirmStart();
		expect(open.gateway.confirmBooksStart).toHaveBeenCalledTimes(1);
		const late = setup(profile(), undefined, {
			start,
			confirmError: {
				error: { issues: [{ message: 'books_start_after_first_entry', params: { first: '2026-03-20' } }] },
			},
		});
		await settle(late.fixture);
		await late.page.confirmStart();
		expect(late.notifier.showError).toHaveBeenCalledWith('co_problem_books_start_after_first_entry');
		const reader = setup(profile(), ['setting.index'], { start });
		await settle(reader.fixture);
		expect(reader.fixture.nativeElement.querySelector('#co_books_start_unconfirmed')).not.toBeNull();
		expect(button(reader.fixture)).toBeNull();
	});

	it('confirms over a profile never saved before, and says a refusal with no day, or any other, in its own words', async () => {
		const start = { ...started, confirmedAt: null };
		const first = setup(profile({ updatedAt: null }), undefined, { start });
		await settle(first.fixture);
		await first.page.confirmStart();
		expect(first.gateway.confirmBooksStart).toHaveBeenCalledWith('2026-04-01', null);
		for (const [message, words] of [
			['company_profile_changed', 'co_problem_company_profile_changed'],
			['company_profile_needed', 'co_problem_company_profile_needed'],
			['company_edit_needed', 'co_problem_company_edit_needed'],
			['kind_locked_books_exist', 'co_problem_kind_locked_books_exist'],
			['something_else', 'company_save_failed'],
		]) {
			const refused = setup(profile(), undefined, { start, confirmError: { error: { issues: [{ message }] } } });
			await settle(refused.fixture);
			await refused.page.confirmStart();
			expect(refused.notifier.showError).toHaveBeenCalledWith(words);
		}
	});

	it('confirms no day while the profile it would be saved over is still being read', async () => {
		const { page, fixture, gateway } = setup(null, undefined, { start: { ...started, confirmedAt: null } });
		page.form.set(profile());
		await settle(fixture);
		expect([page.startToConfirm()?.booksStartOn, page.edited()]).toEqual(['2026-04-01', true]);
		await page.confirmStart();
		expect(gateway.confirmBooksStart).not.toHaveBeenCalled();
	});

	it('works the partners’ most remuneration out from the year’s own rule, and says nothing without one', async () => {
		// Made-up figures: 60% of the first ₹4,00,000 and 40% of the other ₹6,00,000 of the example.
		const partnerPay = {
			interestCapPercent: 9,
			leastINR: 100_000,
			firstPartINR: 400_000,
			firstPercent: 60,
			restPercent: 40,
		};
		const firm = setup(profile({ kind: 'partnership' }), undefined, { partnerPay });
		await settle(firm.fixture);
		expect(firm.page.partnerPay()).toEqual({ percent: 9, limit: '4,80,000' });
		const alone = setup(profile());
		await settle(alone.fixture);
		expect(alone.page.partnerPay()).toBeNull();
	});

	it('says how many opening stock rows hold a start back, and which day it was', async () => {
		const start = { ...started, confirmedAt: null };
		const held = setup(profile(), undefined, {
			start,
			confirmError: refused('books_start_opening_received', { count: 3, from: '2026-02-10' }),
		});
		await settle(held.fixture);
		for (const [lang, said] of [
			[
				'en',
				'The books can’t start on 10 Feb 2026: opening stock has goods that came on or after that day (rows: 3).',
			],
			['bn', 'খাতা 10 ফেব 2026 তারিখে শুরু হতে পারে না: ওপেনিং স্টকে সেদিন বা তার পরে আসা মাল আছে (3টা সারিতে)।'],
		] as const) {
			speak(lang);
			await held.page.confirmStart();
			expect(held.notifier.showError).toHaveBeenLastCalledWith(said);
		}
		setDateLanguage('en');
	});

	it('does not change the kind without company.edit', async () => {
		const { fixture, page } = setup(profile(), ['setting.index']);
		await settle(fixture);
		page.pickKind('llp');
		expect(page.form()?.kind).toBe('proprietorship');
		await page.save();
	});
});
