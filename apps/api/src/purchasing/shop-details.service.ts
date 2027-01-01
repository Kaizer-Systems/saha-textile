import { Inject, Injectable } from '@nestjs/common';
import {
	EMPTY_SHOP_DETAILS,
	type ShopDetailsImpact,
	type ShopDetailsView,
	type ShopDetailsWrite,
	gstStateName,
	gstinProblem,
	homeGstStateOf,
	panFromGstin,
	shopDetailsMissing,
	shopPan,
} from '@saha-textile/contracts';
import type { ShopDetailsRepository } from '@saha-textile/core-domain';

import { SHOP_DETAILS_REPOSITORY } from '../infra/tokens';
import { HomeStateSuppliers, stateName } from './home-state-suppliers';
import { PurchaseOrderDocument } from './purchase-order-document';
import { PurchasingSupport, notAllowed } from './purchasing-support';

/** What is typed on this page and nowhere else, as an audit sentence says it. */
const TYPED_HERE = [
	['phone', 'phone on documents'],
	['email', 'email on documents'],
] as const;

/**
 * Settings › Shop details (X04–X04D, purchases brief R3-1; owner round 2026-11-18, S1 A and S2 A).
 * Anyone with Settings access reads it; only `shop_details.edit` changes it, and a refused change
 * is audited. Only the phone and the email are typed here: the names come from Settings › Company,
 * the GSTIN from the home registration and the address from the principal place of business, each as
 * it is at the moment of reading ("When a detail changes", approved 31 Dec 2026). The GSTIN's State
 * is the home State for purchase tax; the registration's own save moves the suppliers with it
 * (`HomeStateSuppliers`). Until there is a GSTIN there is no home State (audit MC-05).
 */
@Injectable()
export class ShopDetailsService {
	constructor(
		@Inject(SHOP_DETAILS_REPOSITORY) private readonly repository: ShopDetailsRepository,
		@Inject(HomeStateSuppliers) private readonly suppliers: Pick<HomeStateSuppliers, 'moves'>,
		private readonly document: PurchaseOrderDocument,
		private readonly support: PurchasingSupport,
	) {}

	async view(canEdit: boolean): Promise<ShopDetailsView> {
		const [details, brand] = await Promise.all([this.support.shopDetails(), this.document.brandFacts()]);
		const stateCode = details.gstin ? details.gstin.slice(0, 2) : null;
		const home = homeGstStateOf(details);
		return {
			...details,
			stateCode,
			stateName: stateCode ? gstStateName(stateCode) : null,
			pan: shopPan(details),
			homeStateCode: home,
			homeStateName: home ? stateName(home) : null,
			missing: shopDetailsMissing(details),
			canEdit,
			updatedByName: details.updatedBy ? await this.support.nameOf(details.updatedBy) : null,
			logoUrl: brand.logoUrl,
			brandShopName: brand.shopName,
		};
	}

	/**
	 * X04B: a GSTIN typed for the home registration, checked here (format, State code, check digit with the right last
	 * character), and when it reads, the State before and after and the suppliers that would move.
	 */
	async impact(gstin: string): Promise<ShopDetailsImpact> {
		const value = gstin.replace(/\s+/g, '').toUpperCase();
		const from = await this.support.homeState();
		const stateFrom = from ? { code: from, name: stateName(from) } : null;
		const problem = gstinProblem(value);
		if (problem) {
			return {
				problem: problem.problem,
				expectedLastCharacter: problem.expected ?? null,
				pan: null,
				stateFrom,
				stateTo: null,
				stateChanges: false,
				toIntraState: [],
				toInterState: [],
			};
		}
		const to = value.slice(0, 2);
		const moves = from === to ? { toIntraState: [], toInterState: [] } : await this.suppliers.moves(to);
		return {
			problem: null,
			expectedLastCharacter: null,
			pan: panFromGstin(value),
			stateFrom,
			stateTo: { code: to, name: stateName(to) },
			stateChanges: from !== to,
			toIntraState: moves.toIntraState.map((supplier) => ({ id: supplier.id, name: supplier.legalName })),
			toInterState: moves.toInterState.map((supplier) => ({ id: supplier.id, name: supplier.legalName })),
		};
	}

	async update(body: ShopDetailsWrite, actor: string | null, options: { canEdit: boolean }): Promise<void> {
		const name = await this.support.nameOf(actor);
		if (!options.canEdit) {
			await this.support.record({
				actor,
				action: 'shop_details.refused',
				entityType: 'shop_details',
				entityId: 'shop',
				text: `${name} tried to change the shop details without Edit shop details.`,
			});
			throw notAllowed('shop_details_edit_only', 'Only people with Edit shop details can change these.');
		}
		const typed = { phone: body.phone, email: body.email };
		await this.support.guardStale(() =>
			this.support.inTransaction(async (context) => {
				const before = (await this.repository.get(context)) ?? EMPTY_SHOP_DETAILS;
				const changes = TYPED_HERE.filter(([field]) => before[field] !== typed[field]).map(
					([field, words]) => ({
						field,
						words,
						from: before[field],
						to: typed[field],
					}),
				);
				await this.repository.save(
					{ ...typed, updatedAt: new Date().toISOString(), updatedBy: actor },
					body.expectedUpdatedAt,
					context,
				);
				if (!changes.length) return;
				const said = changes.map(
					({ words, from, to }) =>
						`the shop's ${words} from ${from ? `"${from}"` : 'empty'} to ${to ? `"${to}"` : 'empty'}`,
				);
				await this.support.record(
					{
						actor,
						action: 'shop_details.update',
						entityType: 'shop_details',
						entityId: 'shop',
						text: `${name} changed ${said.join('; ')}.`,
						facts: { changes: changes.map(({ field, from, to }) => ({ field, from, to })) },
					},
					context,
				);
			}),
		);
	}
}
