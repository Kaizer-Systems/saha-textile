import { DateRulesSettings } from '@saha-textile/contracts';
import type { DateRulesRepository, TransactionContext } from '@saha-textile/core-domain';

import { SiteSettingModel, type SiteSettingDoc } from '../models/index';
import { writeSetting } from './write-setting';

/** Settings › Date rules, one typed site setting saved over the revision it was read at. */
export class MongoDateRulesRepository implements DateRulesRepository {
	async get(): Promise<DateRulesSettings> {
		const doc = await SiteSettingModel.findById('company.dateRules').lean<SiteSettingDoc>().exec();
		return DateRulesSettings.parse(doc?.value ?? {});
	}

	async save(
		settings: DateRulesSettings,
		expectedRevision: number,
		context?: TransactionContext,
	): Promise<DateRulesSettings> {
		return writeSetting('company.dateRules', DateRulesSettings.parse(settings), expectedRevision, context);
	}
}
