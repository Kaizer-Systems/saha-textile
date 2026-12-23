import { DocumentNumberingSettings, NumberedDocumentType } from '@saha-textile/contracts';

import { SiteSettingModel } from '../models/index';
import { IssuedNumberModel } from '../models/issued-number.model';

/**
 * Migration 0053 (numbering review, 23 Dec 2026, chunk N6; audit GL-3). A series whose count starts again each year
 * and whose number carries no year would print this year's numbers again next year. Saving such a format is refused
 * since chunk N1, and the register of issued numbers refuses the repeat itself (`number_already_issued`), so no
 * number can be printed twice; but a series saved that way before the rule, and already used, is locked and would
 * stop issuing at its first number of the next year. This step lists every such series that has issued a number, so
 * the owner hears of it before the year turns. It changes nothing: no format, no lock, no counter, no paper.
 *
 * Safe to run twice: it only reads.
 */
export async function listNumberSeriesThatRepeat(): Promise<string> {
	const stored = await SiteSettingModel.findById('orders.numbering').lean<{ value?: unknown }>().exec();
	if (!stored?.value) return 'no number formats were ever saved: every series carries its year';
	const settings = DocumentNumberingSettings.safeParse(stored.value);
	// A saved record that no longer reads is left for a person; numbers are refused until it does.
	if (!settings.success) return 'the saved numbering settings cannot be read; nothing listed';
	const repeating = NumberedDocumentType.options.filter((type) => {
		const format = settings.data.series[type];
		return format.reset === 'fy' && !format.includeFinancialYear;
	});
	const used: string[] = [];
	for (const type of repeating) {
		const issued = await IssuedNumberModel.countDocuments({ series: type }).exec();
		if (issued > 0 || settings.data.lockedTypes.includes(type))
			used.push(`${type} (${settings.data.series[type].prefix}, ${issued} issued)`);
	}
	if (!repeating.length) return 'no series starts again each year without the year in its number';
	if (!used.length)
		return `${repeating.join(', ')} would repeat each year but issued nothing yet: add the year in Settings › Document numbering`;
	return `FOR THE OWNER: these series start again each year with no year in the number and have already issued, so next year's first number would repeat and be refused: ${used.join('; ')}. Nothing was changed`;
}
