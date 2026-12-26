import { Inject, Injectable } from '@nestjs/common';
import type { PayByLawPaper, SupplierPayByLaw } from '@saha-textile/contracts';
import {
	SMALL_SUPPLIER_SET,
	istDay,
	payByLaw,
	payByLawCover,
	roundMoney,
	type PayablePaper,
	type SupplierRepository,
} from '@saha-textile/core-domain';

import { AccountsTemplatesService } from '../accounts-templates/accounts-templates.service';
import { SUPPLIER_REPOSITORY } from '../infra/tokens';
import { SupplierDues } from './supplier-dues';

/** One bill a small supplier must be paid soon, or should have been, for the Worklist. */
export interface SmallSupplierBill extends PayByLawPaper {
	supplierId: string;
	supplierName: string;
}

/**
 * The time the law gives to pay a micro or small supplier (MSMED Act 2006, section 15), read on every bill of theirs that
 * has something left to pay: the last day, counted by the dated rules of RS-MSME from the day the goods or the service
 * were taken (core `payByLaw`). It is worked out at each read and never stored, so a registration put right, or a rule
 * the CA corrects, shows at once on every bill.
 */
@Injectable()
export class SmallSuppliersService {
	constructor(
		@Inject(SUPPLIER_REPOSITORY)
		private readonly suppliers: Pick<SupplierRepository, 'registrations'>,
		@Inject(SupplierDues) private readonly dues: Pick<SupplierDues, 'of' | 'open'>,
		@Inject(AccountsTemplatesService) private readonly templates: Pick<AccountsTemplatesService, 'ruleSetEntries'>,
	) {}

	/** One supplier: whether the time limit covers them, and each unpaid bill with its last day, the first due first. */
	async ofSupplier(supplierId: string, now = new Date()): Promise<SupplierPayByLaw> {
		const today = istDay(now);
		const [registrations, rules] = await Promise.all([
			this.suppliers.registrations([supplierId]),
			this.templates.ruleSetEntries(SMALL_SUPPLIER_SET),
		]);
		const msme = registrations.get(supplierId);
		const cover = payByLawCover(rules, msme, today);
		if (!msme) return { cover, papers: [], lateINR: 0 };
		const papers = this.withLastDay((await this.dues.of(supplierId)).papers, () => msme, rules, today);
		return {
			cover,
			papers: papers.map(({ supplierId: _id, supplierName: _name, ...paper }) => paper),
			lateINR: roundMoney(papers.reduce((sum, paper) => sum + (paper.state === 'late' ? paper.leftINR : 0), 0)),
		};
	}

	/**
	 * Every small supplier's bill whose last day is near or past, the first due first, for the Worklist. `reach`: only the
	 * papers at the locations a person works for, and those with no location, as `SupplierDues.open` reads it.
	 */
	async toPaySoon(reach: readonly string[] | null, limit: number, now = new Date()): Promise<SmallSupplierBill[]> {
		const { papers } = await this.dues.open(reach);
		const [registrations, rules] = await Promise.all([
			this.suppliers.registrations([...new Set(papers.map((paper) => paper.supplierId))]),
			this.templates.ruleSetEntries(SMALL_SUPPLIER_SET),
		]);
		return this.withLastDay(papers, (id) => registrations.get(id), rules, istDay(now))
			.filter((paper) => paper.state !== 'open')
			.slice(0, limit);
	}

	private withLastDay(
		papers: readonly PayablePaper[],
		msmeOf: (supplierId: string) => Parameters<typeof payByLaw>[1],
		rules: Parameters<typeof payByLaw>[0],
		today: string,
	): SmallSupplierBill[] {
		return papers
			.flatMap(({ kind, id, number, billNumber, supplierId, supplierName, acceptedOn, leftINR }) => {
				const last = leftINR > 0 ? payByLaw(rules, msmeOf(supplierId), acceptedOn, today) : null;
				return last ? [{ ...last, kind, id, number, billNumber, leftINR, supplierId, supplierName }] : [];
			})
			.sort((a, b) => a.on.localeCompare(b.on));
	}
}
