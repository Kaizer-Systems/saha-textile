import { Inject, Injectable } from '@nestjs/common';
import { GST_NUMBER_MAX_LENGTH, type GstRegistration, type TaxRuleEntry } from '@saha-textile/contracts';
import {
	assetNumbers,
	assetSupplies,
	COMPANY_NUMBER_SCOPE,
	gstYearOf,
	istDay,
	typedNumberProblem,
	type AssetSupplies,
	type DocumentNumberingRepository,
	type FixedAssetRepository,
	type HeldNumber,
	type NumberAllocatorPort,
} from '@saha-textile/core-domain';

import { AccountsTemplatesService } from '../accounts-templates/accounts-templates.service';
import { DOCUMENT_NUMBERING_REPOSITORY, FIXED_ASSET_REPOSITORY, NUMBER_ALLOCATOR } from '../infra/tokens';

import { gstLaw } from './gst-law-entries';

/**
 * The fixed assets a GST registration sold, for its returns (core `assetSupplies`): read from the asset register with
 * the amounts each sale was posted with, and each invoice or credit note number checked against the register of issued
 * numbers, so one the shop already gave another buyer shows on the return.
 */
@Injectable()
export class AssetSales {
	constructor(
		@Inject(FIXED_ASSET_REPOSITORY) private readonly assets: Pick<FixedAssetRepository, 'soldUnder'>,
		@Inject(NUMBER_ALLOCATOR) private readonly register: Pick<NumberAllocatorPort, 'findIssued'>,
		@Inject(DOCUMENT_NUMBERING_REPOSITORY) private readonly numbering: Pick<DocumentNumberingRepository, 'get'>,
		@Inject(AccountsTemplatesService) private readonly templates: Pick<AccountsTemplatesService, 'ruleSetEntries'>,
	) {}

	/** What the register holds of some printed numbers, under the registration or the company. */
	private async heldOf(
		registrationId: string,
		numbers: readonly Pick<HeldNumber, 'series' | 'number'>[],
	): Promise<HeldNumber[]> {
		const held: HeldNumber[] = [];
		for (const { series, number } of numbers)
			for (const line of await this.register.findIssued([series], number.trim().toUpperCase()))
				if (line.scope === registrationId || line.scope === COMPANY_NUMBER_SCOPE)
					held.push({
						series,
						number: line.number,
						day: line.day ?? istDay(line.issuedAt),
						assetId: line.holder?.kind === 'fixedAsset' ? line.holder.id : null,
					});
		return held;
	}

	/**
	 * Why a number typed for a sale's invoice or its credit note can't stand (core `typedNumberProblem`), or null. Asked
	 * before the entry is posted, since a number wrong on a filed or closed day has no way back. Two people typing one
	 * number at the same moment both pass here; the return then shows it as repeated.
	 */
	async numberProblem(
		registrationId: string,
		paper: Pick<HeldNumber, 'series' | 'number' | 'day'>,
	): Promise<ReturnType<typeof typedNumberProblem>> {
		const [assets, held, numbering, law] = await Promise.all([
			this.assets.soldUnder(registrationId),
			this.heldOf(registrationId, [paper]),
			this.numbering.get(),
			gstLaw(this.templates),
		]);
		return typedNumberProblem({
			paper,
			assets,
			gstRegistrationId: registrationId,
			held,
			ownPrefix: numbering.series[paper.series].prefix,
			maxNumberLength: GST_NUMBER_MAX_LENGTH,
			yearOf: (day) => gstYearOf(law, day)?.label ?? '',
		});
	}

	/** The sales and credit notes the books carry between two days. `law`: RS-GST's and RS-YEARS' entries. */
	async between(
		registration: Pick<GstRegistration, 'id' | 'stateCode'>,
		from: string,
		to: string,
		law: readonly TaxRuleEntry[],
	): Promise<AssetSupplies> {
		const assets = await this.assets.soldUnder(registration.id);
		const held = await this.heldOf(registration.id, assetNumbers(assets, registration.id, from, to));
		return assetSupplies({
			assets,
			gstRegistrationId: registration.id,
			stateCode: registration.stateCode,
			from,
			to,
			held,
			maxNumberLength: GST_NUMBER_MAX_LENGTH,
			yearOf: (day) => gstYearOf(law, day)?.label ?? '',
		});
	}
}
