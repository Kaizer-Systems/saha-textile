import type {
	Customer,
	MarketingConsent,
	MarketingConsentEvent,
	OfferChannel,
	TermsAcceptance,
} from '@saha-textile/contracts';
import {
	ConsentRecordTakenError,
	RepeatedConsentRequestError,
	type MarketingConsentRepository,
	type PageQuery,
	type TermsAcceptanceRepository,
} from '@saha-textile/core-domain';

import { MarketingConsentService } from '../src/consent/marketing-consent.service';
import { OfferLinks } from '../src/consent/offer-links';

/**
 * Test helpers for marketing consent: the consent store kept in memory with the database's rules (one record per
 * customer and per guest email, one history row per request key), and a transaction that undoes its writes when it
 * throws, as MongoDB's does.
 */
const copy = <T>(value: T): T => structuredClone(value);

export class MemoryConsents implements MarketingConsentRepository {
	records = new Map<string, MarketingConsent>();
	events = new Map<string, MarketingConsentEvent>();

	async findById(id: string) {
		const found = this.records.get(id);
		return found ? copy(found) : null;
	}

	async findByCustomer(customerId: string) {
		const found = [...this.records.values()].find((row) => row.customerId === customerId);
		return found ? copy(found) : null;
	}

	async findByGuestEmail(email: string) {
		const found = [...this.records.values()].find((row) => row.guestEmail === email);
		return found ? copy(found) : null;
	}

	async save(record: MarketingConsent, event: MarketingConsentEvent | null, isNew: boolean) {
		if (event) {
			const repeated =
				this.events.has(event.id) ||
				(event.requestKey !== null &&
					[...this.events.values()].some((row) => row.requestKey === event.requestKey));
			if (repeated) throw new RepeatedConsentRequestError(event.requestKey ?? event.id);
			this.events.set(event.id, copy(event));
		}
		if (isNew) {
			const taken = [...this.records.values()].some(
				(row) =>
					row.id === record.id ||
					(record.customerId !== null && row.customerId === record.customerId) ||
					(record.guestEmail !== null && row.guestEmail === record.guestEmail),
			);
			if (taken) throw new ConsentRecordTakenError();
		}
		this.records.set(record.id, copy(record));
	}

	async remove(id: string) {
		this.records.delete(id);
	}

	async findEvent(id: string) {
		const found = this.events.get(id);
		return found ? copy(found) : null;
	}

	async listEvents(consentId: string, page: PageQuery) {
		const rows = [...this.events.values()]
			.filter((row) => row.consentId === consentId)
			.sort((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id));
		const pageNumber = page.page ?? 1;
		const size = page.pageSize ?? 20;
		return {
			items: rows.slice((pageNumber - 1) * size, pageNumber * size).map(copy),
			total: rows.length,
			page: pageNumber,
			pageSize: size,
		};
	}

	async listOn(channel: OfferChannel, afterId: string | null, limit: number) {
		return [...this.records.values()]
			.filter((row) => row[channel].state === 'on' && (afterId === null || row.id > afterId))
			.sort((a, b) => a.id.localeCompare(b.id))
			.slice(0, limit)
			.map(copy);
	}
}

export class MemoryTerms implements TermsAcceptanceRepository {
	rows: TermsAcceptance[] = [];

	async append(row: TermsAcceptance) {
		if (this.rows.some((stored) => stored.requestKey === row.requestKey)) {
			throw new RepeatedConsentRequestError(row.requestKey);
		}
		this.rows.push(copy(row));
		return row;
	}

	async listForCustomer(customerId: string) {
		return this.rows.filter((row) => row.customerId === customerId);
	}
}

/** Runs the work; when it throws, the consent store is put back as it was (a rolled-back transaction). */
export const rollbackTransactions = (store: MemoryConsents, terms?: MemoryTerms) => ({
	withTransaction: async <T>(work: (context: object) => Promise<T>): Promise<T> => {
		const records = new Map(store.records);
		const events = new Map(store.events);
		const termRows = terms ? [...terms.rows] : [];
		try {
			return await work({});
		} catch (error) {
			store.records = records;
			store.events = events;
			if (terms) terms.rows = termRows;
			throw error;
		}
	},
});

export const customerFixture = (overrides: Partial<Customer> = {}): Customer =>
	({
		id: 'cus_1',
		email: 'riya@example.com',
		emailVerified: true,
		phone: '+919876543210',
		phoneVerified: true,
		displayName: 'Riya Sen',
		status: 'active',
		identities: [],
		addresses: [],
		contacts: [],
		savedSizes: [],
		measurementProfiles: [],
		guestCartId: null,
		...overrides,
	}) as Customer;

export class MemoryCustomers {
	rows = new Map<string, Customer>();

	add(customer: Customer) {
		this.rows.set(customer.id, customer);
		return customer;
	}

	async findById(id: string) {
		return this.rows.get(id) ?? null;
	}

	async hold(id: string) {
		const found = this.rows.get(id);
		return found && found.status !== 'deleted' ? found : null;
	}

	async findByEmail(email: string) {
		return [...this.rows.values()].find((row) => row.email === email && row.status !== 'deleted') ?? null;
	}
}

export const CONSENT_CONFIG = {
	cookies: { csrfSecret: 'consent-test-key' },
	jwt: { refreshSecret: 'consent-test-refresh' },
	media: { shopOrigin: 'https://shop.example/' },
};

/** The service on memory stores, with Terms v3 and Privacy v2 published. */
export function consentHarness(pages: { terms?: number | null; privacy?: number | null } = {}) {
	const store = new MemoryConsents();
	const terms = new MemoryTerms();
	const customers = new MemoryCustomers();
	const versions = { 'terms-conditions': pages.terms ?? 3, 'privacy-policy': pages.privacy ?? 2 };
	const legal = {
		find: async (slug: keyof typeof versions) => {
			const version = pages[slug === 'terms-conditions' ? 'terms' : 'privacy'] === null ? null : versions[slug];
			return version ? { slug, version } : null;
		},
	};
	const links = new OfferLinks(CONSENT_CONFIG as never);
	const transactions = rollbackTransactions(store, terms);
	const service = new MarketingConsentService(
		store,
		terms,
		transactions as never,
		customers as never,
		legal as never,
		CONSENT_CONFIG as never,
		links,
	);
	return { service, store, terms, customers, links, transactions };
}
