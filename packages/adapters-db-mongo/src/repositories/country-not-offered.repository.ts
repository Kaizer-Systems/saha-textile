import { CountryNotOfferedRecord, CustomerStatus } from '@saha-textile/contracts';
import type {
	CountriesInRecords,
	CountryNotOfferedRepository,
	CountryUseRepository,
	NotOfferedCountry,
} from '@saha-textile/core-domain';

import {
	type CountryNotOfferedDoc,
	CountryNotOfferedModel,
	CustomerModel,
	OrderModel,
	SupplierModel,
} from '../models/index';
import { sessionFrom } from '../transaction-manager';

const iso = (value: Date | null | undefined): string | null => (value ? new Date(value).toISOString() : null);
const date = (value: string | null): Date | null => (value ? new Date(value) : null);

const toRecord = (doc: CountryNotOfferedDoc): CountryNotOfferedRecord =>
	CountryNotOfferedRecord.parse({
		code: doc._id,
		name: doc.name,
		callingCode: doc.callingCode,
		note: doc.note,
		addedAt: iso(doc.addedAt),
		addedBy: doc.addedBy,
		changedAt: iso(doc.changedAt),
		changedBy: doc.changedBy,
		removedAt: iso(doc.removedAt),
		removedBy: doc.removedBy,
	});

/** Joins the transaction the caller has open, if any (a row changed to another country is two writes together). */
const session = () => ({ session: sessionFrom() });

export class MongoCountryNotOfferedRepository implements CountryNotOfferedRepository {
	async listed(): Promise<CountryNotOfferedRecord[]> {
		const docs = await CountryNotOfferedModel.find({ removedAt: null }, null, session())
			.sort({ _id: 1 })
			.lean<CountryNotOfferedDoc[]>()
			.exec();
		return docs.map(toRecord);
	}

	async add(record: CountryNotOfferedRecord): Promise<boolean> {
		const row = CountryNotOfferedRecord.parse(record);
		try {
			// A row on the list doesn't match, so the write tries a second row of the same key and is refused.
			await CountryNotOfferedModel.updateOne(
				{ _id: row.code, removedAt: { $ne: null } },
				{
					$set: {
						name: row.name,
						callingCode: row.callingCode,
						note: row.note,
						addedAt: date(row.addedAt),
						addedBy: row.addedBy,
						changedAt: null,
						changedBy: null,
						removedAt: null,
						removedBy: null,
					},
				},
				{ upsert: true, ...session() },
			).exec();
			return true;
		} catch (error) {
			if ((error as { code?: number }).code === 11000) return false;
			throw error;
		}
	}

	async changeNote(code: string, note: string, by: string | null, at: string): Promise<boolean> {
		const result = await CountryNotOfferedModel.updateOne(
			{ _id: code, removedAt: null },
			{ $set: { note, changedBy: by, changedAt: new Date(at) } },
			session(),
		).exec();
		return result.matchedCount === 1;
	}

	async remove(code: string, by: string | null, at: string): Promise<boolean> {
		const result = await CountryNotOfferedModel.updateOne(
			{ _id: code, removedAt: null },
			{ $set: { removedBy: by, removedAt: new Date(at) } },
			session(),
		).exec();
		return result.matchedCount === 1;
	}

	async refreshCopies(countries: readonly NotOfferedCountry[]): Promise<number> {
		let changed = 0;
		for (const { code, name, callingCode } of countries) {
			const result = await CountryNotOfferedModel.updateOne(
				{ _id: code, removedAt: null },
				{ $set: { name, callingCode } },
			).exec();
			changed += result.modifiedCount;
		}
		return changed;
	}
}

const plus = (counts: Map<string, number>, code: string): void => {
	counts.set(code, (counts.get(code) ?? 0) + 1);
};

type KeptAddress = { countryCode?: unknown; country?: unknown } | null | undefined;

/** Reads whole collections behind a filter: asked only when staff open the page or change the list. */
export class MongoCountryUseRepository implements CountryUseRepository {
	async inRecords(countries: readonly NotOfferedCountry[]): Promise<CountriesInRecords> {
		const addresses = new Map<string, number>();
		const orders = new Map<string, number>();
		if (!countries.length) return { addresses, orders, ordersInAny: 0 };

		const codeOf = new Map(countries.flatMap(({ code, name }) => [[code, code] as const, [name, code] as const]));
		const kept = { $in: [...codeOf.keys()] };
		const listedIn = (address: KeptAddress): string | undefined =>
			codeOf.get(String(address?.countryCode)) ?? codeOf.get(String(address?.country));
		const at = (path: string) => [{ [`${path}.countryCode`]: kept }, { [`${path}.country`]: kept }];

		for (const model of [CustomerModel, SupplierModel] as const) {
			const rows = await model.collection
				.find(
					{ deletedAt: null, $or: [...at('addresses'), { 'abroad.countryCode': kept }] },
					{ projection: { 'addresses.countryCode': 1, 'addresses.country': 1, 'abroad.countryCode': 1 } },
				)
				.toArray();
			for (const row of rows) {
				// A supplier abroad keeps its country beside its registered address.
				for (const address of [...((row.addresses as KeptAddress[]) ?? []), row.abroad as KeptAddress]) {
					const code = listedIn(address);
					if (code) plus(addresses, code);
				}
			}
		}

		const placed = ['addresses.delivery', 'addresses.billing', 'addresses.invoice.address'];
		const rows = await OrderModel.collection
			.find(
				{ $or: [{ deliveryCountry: kept }, ...placed.flatMap(at)] },
				{ projection: { deliveryCountry: 1, ...Object.fromEntries(placed.map((path) => [path, 1])) } },
			)
			.toArray();
		for (const row of rows) {
			const its = row.addresses as
				{ delivery?: KeptAddress; billing?: KeptAddress; invoice?: { address?: KeptAddress } } | undefined;
			const codes = [
				codeOf.get(String(row.deliveryCountry)),
				listedIn(its?.delivery),
				listedIn(its?.billing),
				listedIn(its?.invoice?.address),
			];
			for (const code of new Set(codes)) if (code) plus(orders, code);
		}
		return { addresses, orders, ordersInAny: rows.length };
	}

	async *accountMobiles(callingCodes: readonly string[]): AsyncIterable<string> {
		if (!callingCodes.length) return;
		const cursor = CustomerModel.collection.find(
			{
				phone: { $regex: `^\\+(?:${callingCodes.join('|')})` },
				status: { $in: CustomerStatus.options.filter((status) => status !== 'deleted') },
			},
			{ projection: { phone: 1 } },
		);
		for await (const row of cursor) yield String(row.phone);
	}
}
