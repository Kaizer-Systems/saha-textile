import { Body, Controller, Get, Header, Param, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
	IsoDate,
	Tds26qQuery,
	TdsChallanWrite,
	TdsDayQuery,
	TdsQuoteQuery,
	TdsReceivableMark,
	TdsStatementImport,
} from '@saha-textile/contracts';
import { z } from 'zod';

import { Principal } from '../auth/ownership';
import { Audience, RequirePermissions, type AuthenticatedPrincipal } from '../auth/session.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { API_TAGS } from '../openapi-tags';
import { TdsService } from './tds.service';

/** Revision 10, H7: the period Deducted from us lists. */
const ReceivableQuery = z.object({ from: IsoDate, to: IsoDate });

/** Accounts › TDS payable (brief 26 B3) and the pay pop-ups' TDS block (B2). */
@ApiTags(API_TAGS.orders)
@Audience('admin')
@Controller('admin/accounts/tds')
export class TdsController {
	constructor(private readonly tds: TdsService) {}

	@Get('choices')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({ operationId: 'tdsChoices', summary: 'The TDS sections a payment on a day can deduct under (B2)' })
	choices(@Query(new ZodValidationPipe(TdsDayQuery)) query: TdsDayQuery) {
		return this.tds.choices(query.day);
	}

	@Get('quote')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({ operationId: 'tdsQuote', summary: 'Whether TDS applies to a payment, its rate and amount (B2)' })
	quote(@Query(new ZodValidationPipe(TdsQuoteQuery)) query: TdsQuoteQuery) {
		return this.tds.quote(query);
	}

	@Get('payable')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({ operationId: 'tdsPayable', summary: 'TDS payable by month and section, with challans (B3)' })
	payable() {
		return this.tds.payable();
	}

	@Post('challans')
	@RequirePermissions('accounts.edit')
	@ApiOperation({ operationId: 'tdsChallan', summary: 'Record a challan paying a month’s TDS (B3)' })
	challan(
		@Body(new ZodValidationPipe(TdsChallanWrite)) body: TdsChallanWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.tds.challan(body, principal);
	}

	@Get('26q')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({ operationId: 'tds26q', summary: 'A quarter’s deductions for the 26Q (B3)' })
	quarter(@Query(new ZodValidationPipe(Tds26qQuery)) query: Tds26qQuery) {
		return this.tds.quarter(query.quarter);
	}

	@Get('receivable')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({ operationId: 'tdsReceivable', summary: 'TDS customers deducted from us (revision 10, H7)' })
	receivable(@Query(new ZodValidationPipe(ReceivableQuery)) query: z.infer<typeof ReceivableQuery>) {
		return this.tds.receivables(query.from, query.to);
	}

	@Post('receivable/import')
	@RequirePermissions('accounts.edit')
	@ApiOperation({ operationId: 'tdsStatementImport', summary: 'Tick "In 26AS" from a 26AS or AIS file (H7)' })
	importStatement(
		@Body(new ZodValidationPipe(TdsStatementImport)) body: TdsStatementImport,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.tds.importStatement(body, principal?.userId ?? null);
	}

	@Post('receivable/:id/26as')
	@RequirePermissions('accounts.edit')
	@ApiOperation({ operationId: 'tdsReceivableIn26as', summary: 'Tick that a deduction shows in our 26AS (H7)' })
	in26as(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(TdsReceivableMark)) body: TdsReceivableMark,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.tds.markIn26as(id, body.in26as, body.on, principal?.userId ?? null);
	}
}
