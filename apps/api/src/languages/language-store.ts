import { Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import type { LanguageRecord } from '@saha-textile/contracts';
import {
	type LanguageRepository,
	type LanguageSets,
	languageSets,
	seedLanguages,
	setLocalePrefixTest,
	withEnglishFixed,
} from '@saha-textile/core-domain';

import type { AppConfig } from '../config/app-config';
import { type ChangeSignals, type SignalledCache, SignalledValue } from '../infra/cluster/change-signals';
import { errorText } from '../infra/cluster/cluster-config';

/** The change record every API copy follows for Settings › Languages. */
export const LANGUAGES_TOPIC = 'languages';
/** The longest a copy (or the worker) keeps an old list, even if every change signal were lost. */
export const LANGUAGES_MAX_AGE_MS = 30_000;
const SEED_TIME = '1970-01-01T00:00:00.000Z';

/**
 * The stored languages (Settings › Languages), read once and kept in memory, so every reader asks
 * synchronously: `shop()` for what the shop shows (Go Live, sitemaps, search, messages), `content()`
 * for what forms show (drafts included), `admin()` for the admin's own words, and `redirect()` for
 * languages whose addresses answer 301.
 *
 * Until the first read, and if the list is ever empty, the languages come from `ACTIVE_LOCALES`,
 * which seeds an empty list once. From then on the database decides; `ACTIVE_LOCALES` is only the
 * first-run seed.
 *
 * With any number of copies: a change saved in one API copy raises the change record `languages`,
 * and every copy reads the list again at once; a copy (or the worker, which follows no signals)
 * reads it again behind the first read after `LANGUAGES_MAX_AGE_MS`. Reads stay synchronous, so the
 * store keeps the last list beside the signalled, single-flight read.
 *
 * Bound in the persistence module by a factory (its repository and `ACTIVE_LOCALES`), and injected
 * everywhere else by this class.
 */
export class LanguageStore implements OnApplicationBootstrap, OnModuleDestroy {
	private readonly logger = new Logger(LanguageStore.name);
	private stored: LanguageRecord[];
	private current: LanguageSets;
	/** One read at a time, dropped by the change record, never older than its maximum age; none without a repository. */
	private readonly loads: SignalledCache<LanguageRecord[]> | null;
	/** The rows the current lists were worked out from, so an unchanged read changes nothing. */
	private source: readonly LanguageRecord[] | null = null;
	private readonly unsubscribe: () => void;

	constructor(
		private readonly repository: LanguageRepository | null,
		private readonly config: Pick<AppConfig, 'locales'>,
		private readonly signals: ChangeSignals | null = null,
	) {
		this.stored = seedLanguages(config.locales, SEED_TIME);
		this.current = languageSets(this.stored);
		// Saved redirects strip a language prefix before comparing addresses: every language whose
		// addresses the shop serves or once served.
		setLocalePrefixTest(
			(segment) => this.current.shop.includes(segment) || this.current.redirect.includes(segment),
		);
		const read = repository ? () => this.read(repository) : null;
		this.loads = !read
			? null
			: signals
				? signals.cache(LANGUAGES_TOPIC, read, { maxAgeMs: LANGUAGES_MAX_AGE_MS })
				: new SignalledValue(read, LANGUAGES_MAX_AGE_MS);
		// Another copy saved a change: read the list again now, not on the next read.
		this.unsubscribe = signals?.onChange(LANGUAGES_TOPIC, () => void this.remember()) ?? (() => undefined);
	}

	/** A store fixed to some languages, all on in both apps: tests and one-off scripts. */
	static fixed(locales: readonly string[]): LanguageStore {
		return new LanguageStore(null, { locales: [...locales] });
	}

	/** The languages the shop shows, English first. */
	shop(): string[] {
		this.touch();
		return this.current.shop;
	}

	/** Every language that is not deleted: forms show each one, drafts included. */
	content(): string[] {
		this.touch();
		return this.current.content;
	}

	/** The languages staff may turn the admin into. */
	admin(): string[] {
		this.touch();
		return this.current.admin;
	}

	/** Languages the shop showed once and does not show now. */
	redirect(): string[] {
		this.touch();
		return this.current.redirect;
	}

	/** Every stored row, deleted ones included, English first. */
	records(): LanguageRecord[] {
		this.touch();
		return this.stored;
	}

	/** Reads the list again now. A failed read throws and keeps the last list. */
	async refresh(): Promise<void> {
		if (!this.loads) return;
		this.loads.invalidate();
		this.use(await this.loads.get());
	}

	/** After a change saved in this copy: read the list here and tell every other copy. */
	async changed(): Promise<void> {
		await this.refresh();
		await this.signals?.bump(LANGUAGES_TOPIC);
	}

	/** Uses rows already read (a change just saved), without another read. */
	apply(records: readonly LanguageRecord[]): void {
		this.stored = [...records];
		this.current = languageSets(this.stored);
	}

	onApplicationBootstrap(): void {
		if (!this.repository || process.env.SAHA_TEXTILE_DOCUMENTATION_BUILD === '1') return;
		this.start();
	}

	/** First read now; from then on every read keeps the list within its age. A failed read keeps the last list. */
	start(): void {
		void this.remember();
	}

	onModuleDestroy(): void {
		this.unsubscribe();
	}

	private async read(repository: LanguageRepository): Promise<LanguageRecord[]> {
		const now = new Date().toISOString();
		await repository.seedIfEmpty(seedLanguages(this.config.locales, now));
		return withEnglishFixed(await repository.list(), now);
	}

	/** Reads behind a synchronous read: nothing while the list is fresh, the list again once past its age. */
	private touch(): void {
		void this.remember();
	}

	private async remember(): Promise<void> {
		if (!this.loads) return;
		try {
			this.use(await this.loads.get());
		} catch (error) {
			this.logger.warn(`Could not read the languages (${errorText(error)}); keeping the last list.`);
		}
	}

	private use(records: readonly LanguageRecord[]): void {
		if (records === this.source) return;
		this.source = records;
		this.apply(records);
	}
}
