import { Component, computed, effect, inject, input, output, signal, untracked } from '@angular/core';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { countriesFor, countriesOfCodes } from '@saha-textile/core-domain/countries';
import { addressCaseWords, titleCaseWords } from '@saha-textile/core-domain/title-case';
import { firstValueFrom } from 'rxjs';

import { GeoGateway, injectCountryList, injectGeoCountryQuery } from '@core/geo/geo.gateway';
import { countryRows } from '@shared/util/country-rows';

import type { PinLookup, PostalAddressInput } from '@saha-textile/contracts';

/** Countries English names with "the": the United Kingdom, the United States… */
const THE_COUNTRIES = new Set([
	'GB',
	'US',
	'AE',
	'NL',
	'PH',
	'BS',
	'CZ',
	'DO',
	'GM',
	'CF',
	'KM',
	'MV',
	'MH',
	'SB',
	'VA',
	'CD',
	'CG',
]);

/** The form's fields as typed; `value()` turns them into the address the API checks. */
export interface PostalAddressDraft {
	fullName: string;
	countryCode: string;
	callingCode: string;
	/** Whose flag the mobile's code picker shows (several countries share +1, +7, +44…). */
	phoneCountry: string;
	mobile: string;
	altCallingCode: string;
	altPhoneCountry: string;
	altMobile: string;
	line1: string;
	line2: string;
	landmark: string;
	postalCode: string;
	city: string;
	subdivisionCode: string;
}

export const EMPTY_ADDRESS: PostalAddressDraft = {
	fullName: '',
	countryCode: 'IN',
	callingCode: '91',
	phoneCountry: 'IN',
	mobile: '',
	altCallingCode: '91',
	altPhoneCountry: 'IN',
	altMobile: '',
	line1: '',
	line2: '',
	landmark: '',
	postalCode: '',
	city: '',
	subdivisionCode: '',
};

const digits = (text: string): string => text.replace(/\D/g, '').replace(/^0+/, '');

/**
 * One postal address with the country's rules (brief shop15, shop16, ad05, ad07; DEC-ADDRESS): the
 * country picks the State list, the phone code (still changeable) and what the postal code is called;
 * in India the PIN code fills the city and State. Only the chosen country's States are fetched. The
 * server checks the address again on save; this form only helps.
 */
@Component({
	selector: 'app-shop-address-form',
	templateUrl: './shop-address-form.html',
	imports: [TranslocoModule],
})
export class ShopAddressForm {
	private readonly geo = inject(GeoGateway);
	private readonly transloco = inject(TranslocoService);

	readonly idPrefix = input('address');
	/** The admin checkout's new address (brief ad07): no second number, area or landmark. */
	readonly compact = input(false);
	readonly initial = input<Partial<PostalAddressDraft> | null>(null);
	/** Emits the address whenever it is complete enough to send, else null. */
	readonly changed = output<PostalAddressInput | null>();

	readonly draft = signal<PostalAddressDraft>({ ...EMPTY_ADDRESS });
	readonly pinNote = signal<'found' | 'unknown' | null>(null);
	/** The PIN directory's answer, for the "Kolkata, West Bengal · couriers deliver here" line. */
	readonly pinFound = signal<PinLookup | null>(null);

	private readonly lists = injectCountryList();
	/** What a new address can pick (Settings, Countries we don't offer), plus the country this saved one has. */
	readonly countries = computed(() => countriesFor(this.lists(), [this.initial()?.countryCode]));
	/** The phone pickers' countries: the same, plus the ones behind this saved address's own phone codes. */
	readonly phoneCountries = computed(() => {
		const { countryCode, phoneCountry, altPhoneCountry, callingCode, altCallingCode } = this.initial() ?? {};
		const byCode = countriesOfCodes(this.lists(), [callingCode, altCallingCode]);
		return countriesFor(this.lists(), [countryCode, phoneCountry, altPhoneCountry, ...byCode]);
	});
	readonly country = injectGeoCountryQuery(() => this.draft().countryCode || null);
	readonly states = computed(() => this.country.data()?.subdivisions ?? []);
	readonly subdivisionLabel = computed(() => this.country.data()?.subdivisionLabel ?? 'state');
	readonly postalLabel = computed(() => this.country.data()?.postalCodeLabel ?? 'postal');
	private readonly heldCountry = computed(() => this.draft().countryCode);
	private readonly heldPhoneCountry = computed(() => this.draft().phoneCountry);
	private readonly heldCallingCode = computed(() => this.draft().callingCode);
	readonly countryRows = computed(() =>
		countryRows(this.countries(), this.lang(), {
			code: this.heldCountry(),
			callingCode: this.heldCallingCode(),
		}),
	);
	readonly phoneRows = computed(() =>
		countryRows(this.phoneCountries(), this.lang(), {
			code: this.heldPhoneCountry(),
			callingCode: this.heldCallingCode(),
		}),
	);

	/** Which flag each code picker shows: the chosen country when its code matches, else the first with that code. */
	readonly mobilePick = computed(() => this.pickFor(this.draft().phoneCountry, this.draft().callingCode));
	readonly altPick = computed(() => this.pickFor(this.draft().altPhoneCountry, this.draft().altCallingCode));

	private lang(): 'en' | 'bn' {
		return this.transloco.getActiveLang() === 'bn' ? 'bn' : 'en';
	}

	private pickFor(country: string, callingCode: string): string {
		const rows = this.phoneCountries();
		const code = digits(callingCode);
		return (
			rows.find((row) => row.code === country && row.callingCode === code)?.code ??
			rows.find((row) => row.callingCode === code)?.code ??
			country
		);
	}

	/** Under the State list (ad04, ad05): which list it is; in India, that the PIN code fills it. */
	readonly statesHelp = computed(() => {
		const d = this.draft();
		if (d.countryCode === 'IN')
			return this.transloco.translate('addr_states_help_in', { count: this.states().length });
		const [country] = this.countryRows().flatMap((row) => (row.code === d.countryCode ? [row.name] : []));
		// "Only the United Kingdom’s counties are listed." (ad05): English names a few countries with "the".
		return this.transloco.translate(
			THE_COUNTRIES.has(d.countryCode) ? 'addr_states_help_the' : 'addr_states_help',
			{
				country,
				kind: this.transloco.translate(`addr_sub_plural_${this.subdivisionLabel()}`),
			},
		);
	});

	readonly value = computed<PostalAddressInput | null>(() => {
		const d = this.draft();
		const mobile = digits(d.mobile);
		if (!d.fullName.trim() || !d.line1.trim() || !d.city.trim() || !d.countryCode || mobile.length < 4) return null;
		const listed = this.states().length > 0;
		if (listed && !d.subdivisionCode) return null;
		const state = this.states().find((row) => row.code === d.subdivisionCode);
		const alt = digits(d.altMobile);
		return {
			fullName: d.fullName.trim(),
			line1: d.line1.trim(),
			...(d.line2.trim() ? { line2: d.line2.trim() } : {}),
			...(d.landmark.trim() ? { landmark: d.landmark.trim() } : {}),
			city: d.city.trim(),
			...(state ? { state: state.name, subdivisionCode: state.code } : {}),
			// A saved State, before the country's list is here to name it: the server names it from the code.
			...(!listed && d.subdivisionCode ? { subdivisionCode: d.subdivisionCode } : {}),
			postalCode: d.postalCode.trim(),
			countryCode: d.countryCode,
			mobile: { countryCallingCode: digits(d.callingCode) || '91', number: mobile },
			...(alt ? { altMobile: { countryCallingCode: digits(d.altCallingCode) || '91', number: alt } } : {}),
		} as PostalAddressInput;
	});

	/**
	 * The phone code the form opens with: an address without one gets its country's, as a country picked here does. On its
	 * own, so the countries read again while the form is open never undo what the shopper has typed.
	 */
	private readonly startCode = computed(() => {
		const { callingCode, countryCode = EMPTY_ADDRESS.countryCode }: Partial<PostalAddressDraft> = {
			...this.initial(),
		};
		const row = this.countries().find((country) => country.code === countryCode);
		return callingCode ?? row?.callingCode ?? EMPTY_ADDRESS.callingCode;
	});

	constructor() {
		effect(() => {
			const start = this.initial();
			if (!start) return;
			const countryCode = start.countryCode ?? EMPTY_ADDRESS.countryCode;
			const callingCode = this.startCode();
			this.draft.set({
				...EMPTY_ADDRESS,
				phoneCountry: countryCode,
				altPhoneCountry: countryCode,
				callingCode,
				altCallingCode: callingCode,
				...start,
			});
			// Nothing the lookup reads may run this again: it would undo what the shopper has changed since.
			untracked(() => void this.lookUpPin(false));
		});
		effect(() => this.changed.emit(this.value()));
	}

	set<K extends keyof PostalAddressDraft>(field: K, value: PostalAddressDraft[K]): void {
		this.draft.update((d) => ({ ...d, [field]: value }));
	}

	/**
	 * Brief 26 B10: a name or address field starts each word with a capital when it is left. NC (owner, 5 Dec 2026): the
	 * address lines keep their linking words small ("near City Centre Mall"); the name keeps B10.
	 */
	capitalise(field: 'fullName' | 'line1' | 'landmark' | 'city'): void {
		const rule = field === 'fullName' ? titleCaseWords : addressCaseWords;
		this.draft.update((d) => ({ ...d, [field]: rule(d[field]) }));
	}

	/** A new country brings its own phone code and State list; the old State no longer applies. */
	setCountry(code: string): void {
		const row = this.countries().find((country) => country.code === code);
		this.draft.update((d) => ({
			...d,
			countryCode: code,
			callingCode: row?.callingCode ?? d.callingCode,
			phoneCountry: row ? code : d.phoneCountry,
			altCallingCode: row?.callingCode ?? d.altCallingCode,
			altPhoneCountry: row ? code : d.altPhoneCountry,
			subdivisionCode: '',
		}));
		this.pinNote.set(null);
		this.pinFound.set(null);
	}

	/** The code picker beside a phone number: "The code follows the country; you can change it for the phone only." */
	setPhoneCountry(which: 'mobile' | 'alt', code: string): void {
		const row = this.phoneCountries().find((country) => country.code === code);
		if (!row) return;
		this.draft.update((d) =>
			which === 'mobile'
				? { ...d, phoneCountry: code, callingCode: row.callingCode }
				: { ...d, altPhoneCountry: code, altCallingCode: row.callingCode },
		);
	}

	/** In India a full PIN code fills the city and State from India Post's directory. */
	async setPostalCode(text: string): Promise<void> {
		this.set('postalCode', text);
		await this.lookUpPin(true);
	}

	/**
	 * What India Post's directory says of the PIN code. A PIN just typed brings its State with it. One that came with a
	 * saved address (`typed` false) only fills a State the address lacks: where the two disagree the line under the PIN
	 * says which place the PIN is, and the shopper decides which of them is wrong.
	 */
	private async lookUpPin(typed: boolean): Promise<void> {
		this.pinNote.set(null);
		this.pinFound.set(null);
		const { countryCode, postalCode } = this.draft();
		const pin = postalCode.trim();
		if (countryCode !== 'IN' || !/^\d{6}$/.test(pin)) return;
		try {
			const found = await firstValueFrom(this.geo.pin(pin));
			const now = this.draft();
			if (now.countryCode !== 'IN' || pin !== now.postalCode.trim() || !found) return;
			if (!found.found) {
				this.pinNote.set('unknown');
				return;
			}
			this.draft.update((d) => ({
				...d,
				subdivisionCode: (typed || !d.subdivisionCode ? found.subdivisionCode : null) ?? d.subdivisionCode,
				city: d.city.trim() ? d.city : (found.city ?? d.city),
			}));
			this.pinNote.set('found');
			this.pinFound.set(found);
		} catch {
			// The lookup only helps; the server checks the PIN on save.
		}
	}
}
