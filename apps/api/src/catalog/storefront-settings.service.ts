import { Inject, Injectable } from '@nestjs/common';
import type { StorefrontSettingsView, StorefrontSettingsWrite } from '@saha-textile/contracts';
import type { SiteSettingsRepository, TransactionContext, TransactionManagerPort } from '@saha-textile/core-domain';

import { refuseOlderCopy } from '../common/coded-refusal';
import { SITE_SETTINGS_REPOSITORY, TRANSACTION_MANAGER } from '../infra/tokens';
import { BrandService } from '../media/brand.service';
import { YouTubeService } from '../media/youtube.service';
import { SearchTermsService } from './search-terms.service';
import { ShareSettingsService } from './share-settings.service';

/**
 * Store Front › Storefront settings: one page of three tabs (Search, YouTube, Sharing) with one Save, so the three are
 * read together and saved in one step, each by the service that keeps it and with its own line in the edit log.
 */
@Injectable()
export class StorefrontSettingsService {
	constructor(
		@Inject(SITE_SETTINGS_REPOSITORY) private readonly settings: Pick<SiteSettingsRepository, 'stored'>,
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort,
		private readonly terms: SearchTermsService,
		private readonly youtube: YouTubeService,
		private readonly share: ShareSettingsService,
		private readonly brand: BrandService,
	) {}

	/**
	 * The three tabs, and the copy their Save names. The copy is read first: a save that lands while the tabs are read
	 * makes it an older one, which is refused, never a newer one than what the form shows.
	 */
	async view(context?: TransactionContext): Promise<StorefrontSettingsView> {
		const updatedAt = await this.copy(context);
		const search = await this.terms.getSearchSettings(context);
		const { channelHandle, displayCount, railPlacements } = await this.youtube.getSettings(context);
		const share = await this.share.get(context);
		return { search, youtube: { channelHandle, displayCount, railPlacements }, share, updatedAt };
	}

	/** One press of Save: all three tabs or none, and only from the page as it stands. */
	async save(write: StorefrontSettingsWrite, by: string | null): Promise<StorefrontSettingsView> {
		const showFirst = await this.terms.newShowFirst(write.search);
		const saved = await this.transactions.withTransaction(async (context) => {
			refuseOlderCopy(write.expectedUpdatedAt, await this.copy(context));
			if (showFirst) await this.terms.saveShowFirst(showFirst, by, context);
			await this.youtube.updateSettings(write.youtube, by);
			await this.share.save(write.share, by);
			return this.view(context);
		});
		if (showFirst) this.terms.showFirstSaved();
		// The X account is the Brand Kit's, which the shop's footer and pages read.
		await this.brand.changed();
		return saved;
	}

	/**
	 * When the page was last saved: every Save writes the Sharing tab, so its `updatedAt` stands for all three. The X
	 * account on it is the Brand Kit's, so a later save of that counts as well. The daily refresh keeps the channel's own
	 * ids beside the YouTube tab, which the form doesn't show, so that is no newer copy.
	 */
	private async copy(context?: TransactionContext): Promise<string | null> {
		const share = (await this.settings.stored('storefront.share', context)).updatedAt;
		const brand = (await this.settings.stored('brand', context)).updatedAt;
		return share && brand ? (share > brand ? share : brand) : (share ?? brand);
	}
}
