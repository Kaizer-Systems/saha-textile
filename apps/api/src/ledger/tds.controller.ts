import { Body, Controller, Get, Header, Param, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
	DocumentUndo,
	Id,
	PeriodQuery,
	Tds26qQuery,
	TdsChallanWrite,
	TdsDayQuery,
	TdsFilingQuery,
	TdsFilingWrite,
	TdsQuoteQuery,
	TdsReceivableMark,
	TdsStatementImport,
} from '@saha-textile/contracts';
import type { z } from 'zod';

import { Principal } from '../auth/ownership';
import { Audience, RequirePermissions, type AuthenticatedPrincipal } from '../auth/session.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { API_TAGS } from '../openapi-tags';
import { seesBooks } from './may-post';
import { TdsFilingService } from './tds-filing.service';
import { TdsService, quoteWithoutTurnover } from './tds.service';
import { EveryPlaceOnly, NotPlaceBound } from '../locations/place.decorator';

/** Accounts › TDS payable (brief 26 B3) and the pay pop-ups' TDS block (B2). */
@ApiTags(API_TAGS.accounts)
@Audience('admin')
@Controller('admin/accounts/tds')
export class TdsController {
	constructor(
		private readonly tds: TdsService,
		private readonly filing: TdsFilingService,
	) {}

	@NotPlaceBound('the TDS sections and rates are rule data of the whole company')
	@Get('choices')
	@Header('Cache-Control', 'no-store')
	// The pay pop-ups' "Deduct TDS" block reads it: Record payments made to suppliers is enough.
	@RequirePermissions(['accounts.index', 'purchase.payment'])
	@ApiOperation({ operationId: 'tdsChoices', summary: 'The TDS sections a payment on a day can deduct under' })
	choices(@Query(new ZodValidationPipe(TdsDayQuery)) query: TdsDayQuery) {
		return this.tds.choices(query.day);
	}

	@NotPlaceBound('the TDS sections are rule data of the whole company')
	@Get('from-us')
	@Header('Cache-Control', 'no-store')
	// A receipt and a set-off read it: recording either is enough.
	@RequirePermissions(['accounts.index', 'order.payment', 'business.settle'])
	@ApiOperation({
		operationId: 'tdsSectionsFromUs',
		summary: 'The TDS sections a customer can have deducted under from what it paid us on a day',
	})
	fromUs(@Query(new ZodValidationPipe(TdsDayQuery)) query: TdsDayQuery) {
		return this.tds.sectionsFromUs(query.day);
	}

	@NotPlaceBound('works out the TDS on an amount from the rule data; nothing of a location is read')
	@Get('quote')
	@Header('Cache-Control', 'no-store')
	// As the choices above: the person paying is told what this payment's TDS is, without the company's turnover.
	@RequirePermissions(['accounts.index', 'purchase.payment'])
	@ApiOperation({ operationId: 'tdsQuote', summary: 'Whether TDS applies to a payment, its rate and amount' })
	async quote(
		@Query(new ZodValidationPipe(TdsQuoteQuery)) query: TdsQuoteQuery,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		const quote = await this.tds.quote(query);
		return seesBooks(principal) ? quote : quoteWithoutTurnover(quote);
	}

	@EveryPlaceOnly('see')
	@Get('payable')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({ operationId: 'tdsPayable', summary: 'TDS payable by month and section, with challans' })
	payable() {
		return this.tds.payable();
	}

	@EveryPlaceOnly('act')
	@Post('challans')
	@RequirePermissions('accounts.edit')
	@ApiOperation({ operationId: 'tdsChallan', summary: 'Record a challan paying a month’s TDS' })
	challan(
		@Body(new ZodValidationPipe(TdsChallanWrite)) body: TdsChallanWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.tds.challan(body, principal);
	}

	@EveryPlaceOnly('act')
	@Post('challans/:id/undo')
	@RequirePermissions('accounts.edit')
	@ApiOperation({
		operationId: 'tdsChallanUndo',
		summary: 'Undo a challan recorded wrongly: its entry is turned round and its deductions are free again',
	})
	undoChallan(
		@Param('id', new ZodValidationPipe(Id)) id: string,
		@Body(new ZodValidationPipe(DocumentUndo)) body: DocumentUndo,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.tds.undoChallan(id, body, principal);
	}

	@EveryPlaceOnly('see')
	@Get('26q')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({ operationId: 'tds26q', summary: 'A quarter’s deductions for the 26Q' })
	quarter(@Query(new ZodValidationPipe(Tds26qQuery)) query: Tds26qQuery) {
		return this.tds.quarter(query.quarter);
	}

	@EveryPlaceOnly('see')
	@Get('filings')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({
		operationId: 'tdsFiling',
		summary: 'Where a quarter’s TDS return stands: what one filed on a day holds, and what came after the last one',
	})
	filed(@Query(new ZodValidationPipe(TdsFilingQuery)) query: TdsFilingQuery) {
		return this.filing.state(query);
	}

	@EveryPlaceOnly('act')
	@Post('filings')
	@RequirePermissions('accounts.edit')
	@ApiOperation({
		operationId: 'tdsFilingMark',
		summary: 'Mark a quarter’s TDS return, or a correction of it, as filed on the income-tax portal',
	})
	markFiled(
		@Body(new ZodValidationPipe(TdsFilingWrite)) body: TdsFilingWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.filing.mark(body, principal);
	}

	@NotPlaceBound('the interest rates on late TDS are rule data of the whole company')
	@Get('interest-rates')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({
		operationId: 'tdsInterestRates',
		summary: 'The interest rates on TDS deducted or paid late in force on a day',
	})
	interestRates(@Query(new ZodValidationPipe(TdsDayQuery)) query: TdsDayQuery) {
		return this.tds.interestRates(query.day);
	}

	@NotPlaceBound('the TDS return periods are rule data of the whole company')
	@Get('quarters')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({
		operationId: 'tdsQuarters',
		summary: 'The TDS return periods of this income-tax year and the one before, each with its days',
	})
	quarters() {
		return this.tds.quarters();
	}

	@EveryPlaceOnly('see')
	@Get('receivable')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({ operationId: 'tdsReceivable', summary: 'TDS customers deducted from us (revision 10, H7)' })
	receivable(@Query(new ZodValidationPipe(PeriodQuery)) query: z.infer<typeof PeriodQuery>) {
		return this.tds.receivables(query.from, query.to);
	}

	@EveryPlaceOnly('act')
	@Post('receivable/import')
	@RequirePermissions('accounts.edit')
	@ApiOperation({ operationId: 'tdsStatementImport', summary: 'Tick "In 26AS" from a 26AS or AIS file' })
	importStatement(
		@Body(new ZodValidationPipe(TdsStatementImport)) body: TdsStatementImport,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.tds.importStatement(body, principal?.userId ?? null);
	}

	@EveryPlaceOnly('act')
	@Post('receivable/:id/26as')
	@RequirePermissions('accounts.edit')
	@ApiOperation({ operationId: 'tdsReceivableIn26as', summary: 'Tick that a deduction shows in our 26AS' })
	in26as(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(TdsReceivableMark)) body: TdsReceivableMark,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.tds.markIn26as(id, body, principal);
	}
}
