import { randomUUID } from 'node:crypto';

import { BadRequestException, Inject, Injectable, NotFoundException, Optional } from '@nestjs/common';
import type {
	AuditLog,
	CountriesNotOfferedResponse,
	CountryNotOfferedRecord,
	CountryNotOfferedWrite,
	GeoCountry,
} from '@saha-textile/contracts';
import {
	type AuditLogRepository,
	type CountryNotOfferedRepository,
	type CountryUseRepository,
	type GeoDataPort,
	type PhoneNumbersPort,
	type ShippingRuleRepository,
	type TransactionManagerPort,
	changedCopies,
	countryUse,
	isShopsOwnCountry,
} from '@saha-textile/core-domain';

import { domainRefusal } from '../auth/domain-refusal';
import { codedRefusal } from '../common/coded-refusal';
import { ChangeSignals } from '../infra/cluster/change-signals';
import {
	AUDIT_LOG_REPOSITORY,
	COUNTRY_NOT_OFFERED_REPOSITORY,
	COUNTRY_USE_REPOSITORY,
	GEO_DATA_PORT,
	PHONE_NUMBERS_PORT,
	SHIPPING_RULE_REPOSITORY,
	TRANSACTION_MANAGER,
} from '../infra/tokens';
import { homeCountryOf } from '../shipping/home-country';
import { COUNTRIES_NOT_OFFERED_TOPIC } from './country-offer';

export interface CountryListActor {
	userId: string;
	requestId: string | null;
}

/**
 * Settings › Countries we don't offer (owner, 24 Dec 2026). Staff pick a country of the shop's country data; its name
 * and calling code are copied from there, never typed, and the timed job `countries-not-offered-names` writes them
 * again when that data is republished. A change and its audit row are saved together, then every API copy is told.
 */
@Injectable()
export class CountriesNotOfferedService {
	constructor(
		@Inject(COUNTRY_NOT_OFFERED_REPOSITORY) private readonly countries: CountryNotOfferedRepository,
		@Inject(COUNTRY_USE_REPOSITORY) private readonly records: CountryUseRepository,
		@Inject(GEO_DATA_PORT) private readonly geo: GeoDataPort,
		@Inject(PHONE_NUMBERS_PORT) private readonly phones: PhoneNumbersPort,
		@Inject(SHIPPING_RULE_REPOSITORY) private readonly shipping: Pick<ShippingRuleRepository, 'getSettings'>,
		@Inject(AUDIT_LOG_REPOSITORY) private readonly audit: AuditLogRepository,
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort,
		@Optional() @Inject(ChangeSignals) private readonly signals: ChangeSignals | null = null,
	) {}

	/** The page: the countries by name, each with what uses it today, read from the database each time. */
	async view(): Promise<CountriesNotOfferedResponse> {
		const listed = await this.countries.listed();
		const use = await countryUse(listed, this.records, this.phones);
		return {
			rows: listed
				.map(({ code, name, callingCode, note }) => ({ code, name, callingCode, note, inUse: use.of(code) }))
				.sort((a, b) => a.name.localeCompare(b.name, 'en')),
			inUse: use.all,
		};
	}

	async add(actor: CountryListActor, write: CountryNotOfferedWrite): Promise<CountriesNotOfferedResponse> {
		const country = await this.listable(write.code);
		await this.transactions.withTransaction(() => this.putOn(actor, country, write.note));
		return this.changed();
	}

	/** Changes a row's note, or the country itself: the old one is offered again and the new one is not, together. */
	async change(
		actor: CountryListActor,
		code: string,
		write: CountryNotOfferedWrite,
	): Promise<CountriesNotOfferedResponse> {
		const row = await this.rowOf(code);
		if (write.code === code) {
			// Saving the note it has writes nothing and records nothing.
			if (write.note === row.note) return this.view();
			await this.transactions.withTransaction(async () => {
				const at = new Date().toISOString();
				if (!(await this.countries.changeNote(code, write.note, actor.userId, at))) throw notListed();
				await this.record(actor, 'country.not_offered.change', row, [
					{ field: 'note', before: row.note, after: write.note },
				]);
			});
			return this.changed();
		}
		const country = await this.listable(write.code);
		await this.transactions.withTransaction(async () => {
			await this.takeOff(actor, row);
			await this.putOn(actor, country, write.note);
		});
		return this.changed();
	}

	async remove(actor: CountryListActor, code: string): Promise<CountriesNotOfferedResponse> {
		const row = await this.rowOf(code);
		await this.transactions.withTransaction(() => this.takeOff(actor, row));
		return this.changed();
	}

	/**
	 * The queued refresh behind the copied names and calling codes: compares each listed country with the country data
	 * as it is now and writes what differs. Returns what it changed, or nothing.
	 */
	async refreshCopies(): Promise<string | undefined> {
		const changed = changedCopies(await this.countries.listed(), await this.geo.countries());
		if (!changed.length || !(await this.countries.refreshCopies(changed))) return undefined;
		await this.signals?.bump(COUNTRIES_NOT_OFFERED_TOPIC);
		return `Countries we don’t offer: ${changed.map((row) => row.name).join(', ')} follow the country data`;
	}

	private async changed(): Promise<CountriesNotOfferedResponse> {
		await this.signals?.bump(COUNTRIES_NOT_OFFERED_TOPIC);
		return this.view();
	}

	private async rowOf(code: string): Promise<CountryNotOfferedRecord> {
		const row = (await this.countries.listed()).find((one) => one.code === code);
		if (!row) throw notListed();
		return row;
	}

	/** The country as the country data has it, unless it can't be listed: the shop's own country always stays offered. */
	private async listable(code: string): Promise<GeoCountry> {
		const country = await this.geo.country(code);
		if (!country) throw domainRefusal('unknown_country', 'Unknown country');
		if (isShopsOwnCountry(code, await homeCountryOf(this.shipping))) {
			throw refusal(
				'country_is_the_shops_own',
				`${country.name} is the shop's own country: its locations, GST registrations and address are there.`,
				country,
			);
		}
		return country;
	}

	private async putOn(actor: CountryListActor, country: GeoCountry, note: string): Promise<void> {
		const row: CountryNotOfferedRecord = {
			code: country.code,
			name: country.name,
			callingCode: country.callingCode,
			note,
			addedAt: new Date().toISOString(),
			addedBy: actor.userId,
			changedAt: null,
			changedBy: null,
			removedAt: null,
			removedBy: null,
		};
		if (!(await this.countries.add(row))) {
			throw refusal('country_already_listed', `${country.name} is on the list already.`, country);
		}
		await this.record(actor, 'country.not_offered.add', row, [
			{ field: 'country', before: null, after: country.name },
			{ field: 'note', before: null, after: note || null },
		]);
	}

	private async takeOff(actor: CountryListActor, row: CountryNotOfferedRecord): Promise<void> {
		if (!(await this.countries.remove(row.code, actor.userId, new Date().toISOString()))) throw notListed();
		await this.record(actor, 'country.not_offered.remove', row, [
			{ field: 'country', before: row.name, after: null },
		]);
	}

	private async record(
		actor: CountryListActor,
		action: `country.not_offered.${'add' | 'change' | 'remove'}`,
		row: CountryNotOfferedRecord,
		diffs: AuditLog['diffs'],
	): Promise<void> {
		await this.audit.append({
			id: `audit_${randomUUID()}`,
			actorUserId: actor.userId,
			targetUserId: null,
			audience: 'admin',
			action,
			entityType: 'country_not_offered',
			entityId: row.code,
			severity: 'info',
			retentionTier: 'catalog_admin',
			diffs,
			// The country's name as it was that day, kept as issued on purpose: the trail never changes.
			metadata: { country: row.name, callingCode: row.callingCode },
			requestId: actor.requestId,
			ipHash: null,
			userAgentHash: null,
			createdAt: new Date().toISOString(),
		});
	}
}

const notListed = () =>
	new NotFoundException(codedRefusal('country_not_listed', 'This country is not on the list', 'code'));

const refusal = (code: string, message: string, country: GeoCountry) =>
	new BadRequestException(codedRefusal(code, message, 'code', { country: country.name, countryCode: country.code }));
