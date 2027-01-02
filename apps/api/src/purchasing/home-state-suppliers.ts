import { randomUUID } from 'node:crypto';

import { Inject, Injectable } from '@nestjs/common';
import { AuditLog, type Supplier, gstStateName } from '@saha-textile/contracts';
import {
	type AdminUserRepository,
	type AuditLogRepository,
	type CashRepository,
	type SupplierRepository,
	type TransactionContext,
	purchaseTaxType,
} from '@saha-textile/core-domain';

import { ADMIN_USER_REPOSITORY, AUDIT_LOG_REPOSITORY, CASH_REPOSITORY, SUPPLIER_REPOSITORY } from '../infra/tokens';
import { HOME_STATE_TURN } from './purchasing-support';

const PAGE = 200;

/** A State's name, or its code when the GST list doesn't know it. */
export const stateName = (code: string): string => gstStateName(code) ?? code;

const charge = (count: number) => `${count} ${count === 1 ? 'supplier now charges' : 'suppliers now charge'}`;

/** The suppliers a new home State moves, by the tax their bills carry from then on. */
export interface TaxMoves {
	toIntraState: Supplier[];
	toInterState: Supplier[];
}

/**
 * The tax type of the suppliers under the home State (the State of the home registration's GSTIN): CGST + SGST from one
 * in the same State, IGST from another.
 */
@Injectable()
export class HomeStateSuppliers {
	constructor(
		@Inject(SUPPLIER_REPOSITORY) private readonly suppliers: Pick<SupplierRepository, 'list' | 'save'>,
		@Inject(CASH_REPOSITORY) private readonly turns: Pick<CashRepository, 'takeTurns'>,
		@Inject(AUDIT_LOG_REPOSITORY) private readonly log: Pick<AuditLogRepository, 'append'>,
		@Inject(ADMIN_USER_REPOSITORY) private readonly admins: Pick<AdminUserRepository, 'namesOf'>,
	) {}

	/**
	 * Every supplier's tax type against the new home State, in the step of the new GSTIN; only those that change are
	 * saved. The tax type is a copy of what the two States give: it follows the shop's State here, and the supplier's own
	 * at the supplier's save.
	 */
	async follow(from: string | null, to: string, actor: string | null, context: TransactionContext): Promise<void> {
		// A supplier saved in this moment reads this State, or makes this step list again and finds that supplier.
		await this.turns.takeTurns([HOME_STATE_TURN], null, context);
		const moves = await this.moves(to, context);
		const now = new Date().toISOString();
		// Listed in this step: a supplier somebody else saves meanwhile makes the step run again on that save.
		for (const supplier of [...moves.toIntraState, ...moves.toInterState]) {
			const taxType = purchaseTaxType(supplier.kind, supplier.stateCode, to);
			await this.suppliers.save({ ...supplier, taxType, updatedAt: now }, context);
		}
		if (!moves.toIntraState.length && !moves.toInterState.length) return;
		const name = (await this.admins.namesOf(actor ? [actor] : [], context)).get(actor ?? '') ?? 'Someone';
		await this.log.append(
			AuditLog.parse({
				id: `audit_${randomUUID()}`,
				actorUserId: actor,
				audience: 'admin',
				action: 'shop_details.suppliers_retaxed',
				entityType: 'shop_details',
				entityId: 'shop',
				retentionTier: 'financial_security',
				diffs: [],
				metadata: {
					text: `${name}'s new GSTIN ${from ? `moved the home State from ${stateName(from)} to` : 'set the home State to'} ${stateName(to)}: ${charge(moves.toIntraState.length)} CGST + SGST, ${charge(moves.toInterState.length)} IGST. Draft entries take this on their next save; posted entries keep their tax.`,
					toIntraState: moves.toIntraState.map((supplier) => supplier.id),
					toInterState: moves.toInterState.map((supplier) => supplier.id),
				},
				createdAt: now,
			}),
			context,
		);
	}

	/**
	 * Registered suppliers whose tax type changes under the new home State: the tax each carries now against the one
	 * the new State gives. Read from the record, so it holds when there was no home State before (MC-05). Composition
	 * and unregistered suppliers carry no GST whatever the State.
	 */
	async moves(to: string, context?: TransactionContext): Promise<TaxMoves> {
		const toIntraState: Supplier[] = [];
		const toInterState: Supplier[] = [];
		for (let page = 1; ; page += 1) {
			const listed = await this.suppliers.list({ filter: 'all', page, pageSize: PAGE }, new Map(), context);
			for (const supplier of listed.items) {
				if (supplier.kind !== 'regular') continue;
				const before = supplier.taxType;
				const after = purchaseTaxType(supplier.kind, supplier.stateCode, to);
				if (before === after) continue;
				(after === 'intra_state' ? toIntraState : toInterState).push(supplier);
			}
			if (listed.items.length < PAGE) break;
		}
		return { toIntraState, toInterState };
	}
}
