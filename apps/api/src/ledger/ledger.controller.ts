import { Body, Controller, Delete, Get, Header, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
	AccountGroupWrite,
	AccountStatementSearch,
	BalancesQuery,
	DocumentLockTarget,
	GstReturnFilingTakeBack,
	GstReturnFilingWrite,
	JournalVoucherWrite,
	LedgerUpdate,
	LedgerWrite,
	PeriodChecksQuery,
	PeriodLockWrite,
	VoucherDraftWrite,
	VoucherEdit,
	VoucherListQuery,
	VouchersBeforeBooksQuery,
	VoucherReverse,
	VoucherTaxRateQuery,
	type PersonChart,
} from '@saha-textile/contracts';
import type { z } from 'zod';

import { Principal } from '../auth/ownership';
import { Audience, RequirePermissions, type AuthenticatedPrincipal } from '../auth/session.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { API_TAGS } from '../openapi-tags';
import { LedgerService } from './ledger.service';
import { seesBooks } from './may-post';
import { AtPlace, EveryPlaceOnly, NotPlaceBound, WithinReach } from '../locations/place.decorator';
import { AddsOnce } from '../common/once/adds-once.decorator';

const by = (principal: AuthenticatedPrincipal | undefined): string | null => principal?.userId ?? null;

/** Accounts › Chart of accounts, vouchers, ledgers, periods (accounts brief Q1–Q3, T1–T2). */
@ApiTags(API_TAGS.accounts)
@Audience('admin')
@Controller('admin/accounts')
export class LedgerController {
	constructor(readonly ledger: LedgerService) {}

	@NotPlaceBound('the chart of accounts is one for the whole company; it holds names, not figures')
	@Get('chart')
	@Header('Cache-Control', 'no-store')
	// The books' own pages read it whole. The pay forms of payroll (runs, advances, statutory returns), the Pay pop-up
	// of an expense bill and the pop-ups that give a buyer's money back list the banks and the cash they pay from: See
	// payroll, Record payments made to suppliers or Give money back opens it too, and those people are answered with
	// the cash, bank and overdraft ledgers only.
	@RequirePermissions([
		'accounts.index',
		'payroll.index',
		'purchase.payment',
		'purchase_return.settle',
		'refund.action',
	])
	@ApiOperation({ operationId: 'chartOfAccounts', summary: 'Groups and ledgers, made for the kind of business' })
	async chart(@Principal() principal?: AuthenticatedPrincipal): Promise<PersonChart> {
		const chart = await (seesBooks(principal) ? this.ledger.chart() : this.ledger.payingChart());
		// R4-18: a pop-up that pays money back lists no cash box of a location the person doesn't work at.
		return { ...chart, othersCashBoxes: await this.ledger.othersCashBoxes(principal) };
	}

	@EveryPlaceOnly('act')
	@Post('templates/set-up-books')
	@HttpCode(200)
	@RequirePermissions('accounts_template.edit')
	@ApiOperation({ operationId: 'setUpBooks', summary: 'Install the books from the templates the kind unlocks' })
	setUpBooks(@Principal() principal?: AuthenticatedPrincipal) {
		return this.ledger.setUpBooks(by(principal));
	}

	@NotPlaceBound('the chart of accounts is one for the whole company')
	@Post('chart/groups')
	@AddsOnce<LedgerController>('accountGroup', ({ ledger }, { id }) => ledger.group(id))
	@RequirePermissions('accounts.edit')
	@ApiOperation({ operationId: 'addAccountGroup', summary: 'Add a group under another' })
	addGroup(
		@Body(new ZodValidationPipe(AccountGroupWrite)) body: AccountGroupWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.ledger.addGroup(body, by(principal));
	}

	@NotPlaceBound('the chart of accounts is one for the whole company')
	@Post('chart/ledgers')
	@AddsOnce<LedgerController>('ledger', ({ ledger }, { id }) => ledger.one(id))
	@RequirePermissions('accounts.edit')
	@ApiOperation({ operationId: 'addLedger', summary: 'Add a ledger to a group' })
	addLedger(
		@Body(new ZodValidationPipe(LedgerWrite)) body: LedgerWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.ledger.addLedger(body, by(principal));
	}

	@NotPlaceBound('the chart of accounts is one for the whole company')
	@Put('chart/ledgers/:id')
	@RequirePermissions('accounts.edit')
	@ApiOperation({ operationId: 'saveLedger', summary: 'Rename, move or switch off a ledger over the copy read' })
	saveLedger(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(LedgerUpdate)) body: LedgerUpdate,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.ledger.saveLedger(id, body, by(principal));
	}

	@WithinReach('see')
	@Get('balances')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({ operationId: 'ledgerBalances', summary: 'Every ledger’s balance on a day, debit positive' })
	balances(
		@Query(new ZodValidationPipe(BalancesQuery)) query: BalancesQuery,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.ledger.balances(query.on, principal);
	}

	@WithinReach('see')
	@Get('ledgers/:id/statement')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({ operationId: 'ledgerStatement', summary: 'Opening, entries with a running balance, closing' })
	statement(
		@Param('id') id: string,
		@Query(new ZodValidationPipe(AccountStatementSearch)) query: z.infer<typeof AccountStatementSearch>,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.ledger.statement(id, query, principal);
	}

	@EveryPlaceOnly('see')
	@Get('vouchers')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({ operationId: 'listVouchers', summary: 'Vouchers in a period, newest first' })
	vouchers(@Query(new ZodValidationPipe(VoucherListQuery)) query: VoucherListQuery) {
		return this.ledger.vouchers(query);
	}

	@EveryPlaceOnly('see')
	@Get('vouchers/drafts')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.post')
	@ApiOperation({ operationId: 'listVoucherDrafts', summary: 'Vouchers saved as drafts, newest first' })
	drafts() {
		return this.ledger.drafts();
	}

	@EveryPlaceOnly('see')
	@Get('vouchers/drafts/:id')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.post')
	@ApiOperation({ operationId: 'getVoucherDraft', summary: 'One draft voucher' })
	draft(@Param('id') id: string) {
		return this.ledger.draft(id);
	}

	@EveryPlaceOnly('act')
	@Post('vouchers/drafts')
	@AddsOnce<LedgerController>('voucherDraft', ({ ledger }, { id }) => ledger.draft(id))
	@RequirePermissions('accounts.post')
	@ApiOperation({ operationId: 'createVoucherDraft', summary: 'Save a voucher as a draft (no number yet)' })
	createDraft(
		@Body(new ZodValidationPipe(VoucherDraftWrite)) body: VoucherDraftWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.ledger.saveDraft(null, body, principal);
	}

	@EveryPlaceOnly('act')
	@Put('vouchers/drafts/:id')
	@RequirePermissions('accounts.post')
	@ApiOperation({ operationId: 'saveVoucherDraft', summary: 'Save a draft over the copy read' })
	saveDraft(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(VoucherDraftWrite)) body: VoucherDraftWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.ledger.saveDraft(id, body, principal);
	}

	@EveryPlaceOnly('act')
	@Delete('vouchers/drafts/:id')
	@HttpCode(204)
	@RequirePermissions('accounts.post')
	@ApiOperation({ operationId: 'deleteVoucherDraft', summary: 'Throw a draft away (it was never posted)' })
	async deleteDraft(@Param('id') id: string, @Principal() principal?: AuthenticatedPrincipal): Promise<void> {
		await this.ledger.deleteDraft(id, principal);
	}

	@EveryPlaceOnly('see')
	@Get('vouchers/before-books')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({
		operationId: 'listVouchersBeforeBooks',
		summary: 'Entries dated before the books start that still stand, newest first',
	})
	beforeBooks(@Query(new ZodValidationPipe(VouchersBeforeBooksQuery)) query: VouchersBeforeBooksQuery) {
		return this.ledger.vouchersBeforeBooks(query);
	}

	@AtPlace('voucher', 'see')
	@Get('vouchers/:id')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({ operationId: 'getVoucher', summary: 'One voucher with its lines' })
	voucher(@Param('id') id: string) {
		return this.ledger.voucher(id);
	}

	@AtPlace('voucher', 'see')
	@Get('vouchers/:id/history')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({ operationId: 'voucherHistory', summary: 'Every version and step of a voucher, oldest first' })
	history(@Param('id') id: string) {
		return this.ledger.history(id);
	}

	@AtPlace('voucher', 'see')
	@Get('vouchers/:id/tax-rate')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.post')
	@ApiOperation({
		operationId: 'voucherTaxRate',
		summary: 'The GST rate an entry’s tax lines are worked out at on Edit, for a date',
	})
	taxRate(@Param('id') id: string, @Query(new ZodValidationPipe(VoucherTaxRateQuery)) query: VoucherTaxRateQuery) {
		return this.ledger.taxRate(id, query.date);
	}

	@AtPlace('voucher', 'actEvery')
	@Put('vouchers/:id')
	@RequirePermissions('accounts.post')
	@ApiOperation({
		operationId: 'editVoucher',
		summary: 'Edit a posted voucher into its next version, same number, with a reason',
	})
	edit(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(VoucherEdit)) body: VoucherEdit,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.ledger.edit(id, body, principal);
	}

	@WithinReach('act')
	@Post('vouchers')
	@RequirePermissions('accounts.post')
	@ApiOperation({ operationId: 'postVoucher', summary: 'Post a journal, receipt, payment or contra typed by hand' })
	post(
		@Body(new ZodValidationPipe(JournalVoucherWrite)) body: JournalVoucherWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.ledger.postByHand(body, principal);
	}

	@AtPlace('voucher', 'actEvery')
	@Post('vouchers/:id/reverse')
	@HttpCode(200)
	@RequirePermissions('accounts.post')
	@ApiOperation({
		operationId: 'reverseVoucher',
		summary: 'Undo a posted voucher on a date (super admin; an entry a document posted is changed there)',
	})
	reverse(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(VoucherReverse)) body: VoucherReverse,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.ledger.reverseEntry(id, body, principal);
	}

	@NotPlaceBound('which months are open, closed or locked is the whole company’s calendar; it holds no figure')
	@Get('periods')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.index')
	@ApiOperation({ operationId: 'periodGrid', summary: 'Months of this year and the last, each part’s state' })
	periods() {
		return this.ledger.periodGrid();
	}

	@EveryPlaceOnly('act')
	@Post('gst-filings')
	@RequirePermissions('accounts.lock')
	@ApiOperation({
		operationId: 'markGstReturnFiled',
		summary: 'Mark a GST return filed with its ARN; locks that month',
	})
	markFiled(
		@Body(new ZodValidationPipe(GstReturnFilingWrite)) body: GstReturnFilingWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.ledger.markFiled(body, principal);
	}

	@EveryPlaceOnly('act')
	@Post('gst-filings/take-back')
	@HttpCode(200)
	@RequirePermissions('accounts.lock')
	@ApiOperation({
		operationId: 'takeBackGstReturnFiling',
		summary: 'Take back a GST filing marked by mistake, the latest first (Administrator); opens its months again',
	})
	takeBackFiling(
		@Body(new ZodValidationPipe(GstReturnFilingTakeBack)) body: GstReturnFilingTakeBack,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.ledger.takeBackFiling(body, principal);
	}

	@EveryPlaceOnly('see')
	@Get('periods/checks')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('accounts.lock')
	@ApiOperation({ operationId: 'periodChecks', summary: 'What still needs doing in a month before it is locked' })
	periodChecks(@Query(new ZodValidationPipe(PeriodChecksQuery)) query: z.infer<typeof PeriodChecksQuery>) {
		return this.ledger.periodChecks(query.month);
	}

	@EveryPlaceOnly('act')
	@Post('periods')
	@HttpCode(200)
	@RequirePermissions('accounts.lock')
	@ApiOperation({ operationId: 'lockPeriods', summary: 'Close or lock months, part by part, with a reason' })
	lock(
		@Body(new ZodValidationPipe(PeriodLockWrite)) body: PeriodLockWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.ledger.lockByHand(body, principal);
	}
}

/** Who is editing a document (D10): open to every admin user; the page reports in every 20 seconds. */
@ApiTags(API_TAGS.accounts)
@Audience('admin')
@NotPlaceBound('an editing lock on a document the person has open; the document’s own routes judge its location')
@Controller('admin/document-locks')
export class DocumentLocksController {
	constructor(private readonly ledger: LedgerService) {}

	@Post()
	@HttpCode(200)
	@ApiOperation({ operationId: 'lockDocument', summary: 'Take a document for editing, or learn who holds it' })
	lock(
		@Body(new ZodValidationPipe(DocumentLockTarget)) body: DocumentLockTarget,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.ledger.lockDocument(body.documentType, body.documentId, principal);
	}

	@Post('heartbeat')
	@HttpCode(200)
	@ApiOperation({ operationId: 'touchDocumentLock', summary: 'Keep a held document lock alive' })
	touch(
		@Body(new ZodValidationPipe(DocumentLockTarget)) body: DocumentLockTarget,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.ledger.touchDocument(body.documentType, body.documentId, principal);
	}

	@Post('take-over')
	@HttpCode(200)
	@ApiOperation({ operationId: 'takeOverDocumentLock', summary: 'Take a document from its holder (super admin)' })
	takeOver(
		@Body(new ZodValidationPipe(DocumentLockTarget)) body: DocumentLockTarget,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.ledger.takeOverDocument(body.documentType, body.documentId, principal);
	}

	@Delete(':documentType/:documentId')
	@HttpCode(204)
	@ApiOperation({ operationId: 'releaseDocumentLock', summary: 'Let a held document go' })
	async release(
		@Param('documentType') documentType: string,
		@Param('documentId') documentId: string,
		@Principal() principal?: AuthenticatedPrincipal,
	): Promise<void> {
		await this.ledger.releaseDocument(documentType, documentId, principal);
	}
}
