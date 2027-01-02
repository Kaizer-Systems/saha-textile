import {
	BadRequestException,
	Body,
	Controller,
	Delete,
	Get,
	Header,
	HttpCode,
	Param,
	Patch,
	Post,
	Put,
	Query,
	Res,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
	AdminCommissionRuleSetDetail,
	AdminCommissionWhere,
	CommissionException,
	CommissionExceptionUpdate,
	CommissionExceptionWrite,
	CommissionMonthQuery,
	CommissionMonthView,
	CommissionRuleSetActivate,
	CommissionRuleSetActivateResult,
	CommissionRuleSetCreate,
	CommissionRuleSetSave,
	CommissionShopsWrite,
	CommissionStatement,
	CommissionSwitchWrite,
	CommissionTryRequest,
	CommissionTryResult,
	CounterCommissionQuery,
	CounterCommissionStatus,
	CounterSalesmenQuery,
	OrderSalesmanWrite,
} from '@saha-textile/contracts';

import type { FastifyReply } from 'fastify';

import { Principal } from '../auth/ownership';
import { Audience, RequirePermissions, type AuthenticatedPrincipal } from '../auth/session.guard';
import { Returns } from '../common/returns.decorator';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { API_TAGS } from '../openapi-tags';
import { CommissionEntriesService } from './commission-entries.service';
import { CommissionRulesService } from './commission-rules.service';
import { CommissionStatementsService, type CommissionStatementFile } from './commission-statements.service';
import { AtPlace, NotPlaceBound, PlaceNamed, WithinReach } from '../locations/place.decorator';
import { AddsOnce } from '../common/once/adds-once.decorator';

/** A printed statement goes out as a file to keep, never cached. */
function sendPdf(reply: FastifyReply, file: CommissionStatementFile): void {
	void reply
		.header('Content-Type', 'application/pdf')
		.header('Content-Disposition', `attachment; filename="${file.fileName}"`)
		.header('Cache-Control', 'no-store')
		.send(Buffer.from(file.data));
}

const actor = (principal: AuthenticatedPrincipal | undefined) => principal?.userId ?? null;

/** A delete names the revision it was asked from, so a changed rule set is never deleted unseen. */
const revisionOf = (raw: string | undefined): number => {
	const revision = Number(raw);
	if (!Number.isInteger(revision) || revision < 0) {
		throw new BadRequestException({
			issues: [{ path: 'revision', message: 'A revision is required', code: 'revision_required' }],
		});
	}
	return revision;
};

/**
 * Settings › Commission rules (Salesman and commission brief, pictures b1, b2, c1, c2, f1; decision S13): the rule
 * sets and the builder, and Where commission rules apply. Reading needs any one of the payroll permissions; a draft
 * (new, save, Try it) needs `payroll.edit` or `payroll.post`; making a version active, deleting a rule set, the Sales
 * commission switch, the shops and the exceptions need `payroll.post`.
 */
@ApiTags(API_TAGS.payroll)
@Audience('admin')
@NotPlaceBound(
	'commission rule sets, and the shops and people they apply to, are payroll settings of the whole company',
)
@Controller('admin/commission')
export class AdminCommissionController {
	constructor(private readonly rules: CommissionRulesService) {}

	@Get('rule-sets')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions(['payroll.index', 'payroll.edit', 'payroll.post'])
	@ApiOperation({
		operationId: 'listCommissionRuleSets',
		summary: 'Every commission rule set, pre-made and own, with where each is used',
	})
	list() {
		return this.rules.list();
	}

	@Post('rule-sets')
	@AddsOnce<AdminCommissionController>('commissionRuleSet', ({ rules }, { id }) => rules.detail(id))
	@HttpCode(200)
	@RequirePermissions(['payroll.edit', 'payroll.post'])
	@Returns(AdminCommissionRuleSetDetail)
	@ApiOperation({
		operationId: 'createCommissionRuleSet',
		summary: 'Start a commission rule set: blank, or a copy of another',
	})
	create(
		@Body(new ZodValidationPipe(CommissionRuleSetCreate)) body: CommissionRuleSetCreate,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.rules.create(body, actor(principal));
	}

	@Post('try')
	@HttpCode(200)
	@RequirePermissions(['payroll.edit', 'payroll.post'])
	@Returns(CommissionTryResult)
	@ApiOperation({
		operationId: 'tryCommissionRuleSet',
		summary: 'Work a rule set body out on a sale of real products, without saving anything',
	})
	tryIt(@Body(new ZodValidationPipe(CommissionTryRequest)) body: CommissionTryRequest) {
		return this.rules.tryRuleSet(body);
	}

	@Get('rule-sets/:id')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions(['payroll.index', 'payroll.edit', 'payroll.post'])
	@Returns(AdminCommissionRuleSetDetail)
	@ApiOperation({
		operationId: 'getCommissionRuleSet',
		summary: 'A commission rule set with its versions, its checks and where it is used',
	})
	detail(@Param('id') id: string) {
		return this.rules.detail(id);
	}

	@Put('rule-sets/:id')
	@RequirePermissions(['payroll.edit', 'payroll.post'])
	@Returns(AdminCommissionRuleSetDetail)
	@ApiOperation({
		operationId: 'saveCommissionRuleSet',
		summary: 'Save a commission rule set’s working copy; the active version keeps working',
	})
	save(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(CommissionRuleSetSave)) body: CommissionRuleSetSave,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.rules.save(id, body, actor(principal));
	}

	@Post('rule-sets/:id/activate')
	@HttpCode(200)
	@RequirePermissions('payroll.post')
	@Returns(CommissionRuleSetActivateResult)
	@ApiOperation({
		operationId: 'activateCommissionRuleSet',
		summary: 'Make the saved working copy the next active version, after the checks and test sales',
	})
	activate(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(CommissionRuleSetActivate)) body: CommissionRuleSetActivate,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.rules.activate(id, body, actor(principal));
	}

	@Delete('rule-sets/:id')
	@HttpCode(200)
	@RequirePermissions('payroll.post')
	@ApiOperation({
		operationId: 'deleteCommissionRuleSet',
		summary: 'Delete a commission rule set that no shop or exception uses',
	})
	async remove(
		@Param('id') id: string,
		@Query('revision') revision: string | undefined,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		await this.rules.remove(id, revisionOf(revision), actor(principal));
		return { ok: true };
	}

	@Get('where')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions(['payroll.index', 'payroll.edit', 'payroll.post'])
	@Returns(AdminCommissionWhere)
	@ApiOperation({
		operationId: 'getCommissionWhere',
		summary: 'Where commission rules apply: the Sales commission switch, each shop, the exceptions',
	})
	where() {
		return this.rules.where();
	}

	@Put('switch')
	@RequirePermissions('payroll.post')
	@Returns(AdminCommissionWhere)
	@ApiOperation({
		operationId: 'setCommissionSwitch',
		summary: 'Turn Sales commission on or off for the whole business',
	})
	setSwitch(
		@Body(new ZodValidationPipe(CommissionSwitchWrite)) body: CommissionSwitchWrite,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.rules.setSwitch(body, actor(principal));
	}

	@Put('shops')
	@RequirePermissions('payroll.post')
	@Returns(AdminCommissionWhere)
	@ApiOperation({ operationId: 'saveCommissionShops', summary: 'Save each shop’s own switch and rule set' })
	saveShops(
		@Body(new ZodValidationPipe(CommissionShopsWrite)) body: CommissionShopsWrite,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.rules.saveShops(body, actor(principal));
	}

	@Post('exceptions')
	@AddsOnce<AdminCommissionController>('commissionException', ({ rules }, { id }) => rules.exception(id))
	@HttpCode(200)
	@RequirePermissions('payroll.post')
	@Returns(CommissionException)
	@ApiOperation({
		operationId: 'createCommissionException',
		summary: 'Give a person or a designation their own rule set, or no commission',
	})
	createException(
		@Body(new ZodValidationPipe(CommissionExceptionWrite)) body: CommissionExceptionWrite,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.rules.saveException(null, body, actor(principal));
	}

	@Put('exceptions/:id')
	@RequirePermissions('payroll.post')
	@Returns(CommissionException)
	@ApiOperation({ operationId: 'saveCommissionException', summary: 'Change a commission exception' })
	saveException(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(CommissionExceptionUpdate))
		{ expectedUpdatedAt, ...body }: CommissionExceptionUpdate,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.rules.saveException(id, body, actor(principal), expectedUpdatedAt);
	}

	@Delete('exceptions/:id')
	@HttpCode(200)
	@RequirePermissions('payroll.post')
	@ApiOperation({ operationId: 'deleteCommissionException', summary: 'Remove a commission exception' })
	async removeException(@Param('id') id: string, @Principal() principal: AuthenticatedPrincipal | undefined) {
		await this.rules.removeException(id, actor(principal));
		return { ok: true };
	}
}

/**
 * The counter's Sold by card (pictures a1, a2, f2): the shop's own staff to pick from, and the help line saying
 * whether commission is worked out here. Behind the counter's own permission, as the rest of counter mode.
 */
@ApiTags(API_TAGS.orders)
@Audience('admin')
@Controller('admin/counter')
export class CounterCommissionController {
	constructor(private readonly rules: CommissionRulesService) {}

	// Either one: the counter's Sold by (the cash sheet), or Change salesman on a counter bill's order page (Edit
	// orders, what `PATCH /admin/orders/:orderId/salesman` asks), so that change needs no cash sheet permission.
	@PlaceNamed('act', 'query', 'locationId')
	@Get('salesmen')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions(['cash.count', 'order.edit'])
	@ApiOperation({
		operationId: 'counterSalesmen',
		summary: 'The Sold by list: this shop’s own staff, by name or employee code',
	})
	salesmen(
		@Query(new ZodValidationPipe(CounterSalesmenQuery)) query: CounterSalesmenQuery,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.rules.salesmen(query, principal);
	}

	@PlaceNamed('act', 'query', 'locationId')
	@Get('commission')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('cash.count')
	@Returns(CounterCommissionStatus)
	@ApiOperation({
		operationId: 'counterCommissionStatus',
		summary: 'Whether commission is worked out at this shop now, and by which rule set (never an amount)',
	})
	status(
		@Query(new ZodValidationPipe(CounterCommissionQuery)) query: CounterCommissionQuery,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.rules.status(query.locationId, principal);
	}
}

/** Changing a counter bill's salesman (decision S13): `order.edit`, with a reason kept in the order's history. */
@ApiTags(API_TAGS.orders)
@Audience('admin')
@Controller('admin/orders')
export class OrderSalesmanController {
	constructor(private readonly entries: CommissionEntriesService) {}

	@AtPlace('order', 'act', 'orderId')
	@Patch(':orderId/salesman')
	@RequirePermissions('order.edit')
	@ApiOperation({
		operationId: 'changeOrderSalesman',
		summary: 'Change a counter bill’s salesman; its commission moves with it',
	})
	change(
		@Param('orderId') orderId: string,
		@Body(new ZodValidationPipe(OrderSalesmanWrite)) body: OrderSalesmanWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.entries.changeSalesman(orderId, body, principal);
	}
}

/**
 * Payroll › Sales commission (pictures d1, d2) and My commission (S12). The statements need `payroll.index` and show
 * the reader's own shops' people; My commission is for anyone who uses My attendance, and shows only their own.
 */
@ApiTags(API_TAGS.payroll)
@Audience('admin')
@Controller('admin/payroll/commission')
export class PayrollCommissionController {
	constructor(private readonly statements: CommissionStatementsService) {}

	@WithinReach('see')
	@Get()
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('payroll.index')
	@Returns(CommissionMonthView)
	@ApiOperation({
		operationId: 'commissionMonth',
		summary: 'Each person’s commission for a payroll month: earned, on hold, due, paid, taken back',
	})
	month(
		@Query(new ZodValidationPipe(CommissionMonthQuery)) query: CommissionMonthQuery,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.statements.month(query.month, principal);
	}

	@NotPlaceBound('the reader’s own commission statement')
	@Get('mine')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('attendance.use')
	@Returns(CommissionStatement)
	@ApiOperation({ operationId: 'myCommission', summary: 'The signed-in person’s own commission statement' })
	mine(
		@Query(new ZodValidationPipe(CommissionMonthQuery)) query: CommissionMonthQuery,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.statements.mine(query.month, principal);
	}

	@WithinReach('see')
	@Get('statements.pdf')
	@RequirePermissions('payroll.index')
	@ApiOperation({
		operationId: 'commissionStatementsPdf',
		summary: 'The commission statement of everyone the month lists, each from a new page, as a PDF',
	})
	async statementsPdf(
		@Query(new ZodValidationPipe(CommissionMonthQuery)) query: CommissionMonthQuery,
		@Res() reply: FastifyReply,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		sendPdf(reply, await this.statements.statementsPdf(query.month, principal));
	}

	@NotPlaceBound('the reader’s own commission statement')
	@Get('mine/statement.pdf')
	@RequirePermissions('attendance.use')
	@ApiOperation({
		operationId: 'myCommissionPdf',
		summary: 'The signed-in person’s own commission statement, as a PDF',
	})
	async minePdf(
		@Query(new ZodValidationPipe(CommissionMonthQuery)) query: CommissionMonthQuery,
		@Res() reply: FastifyReply,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		sendPdf(reply, await this.statements.minePdf(query.month, principal));
	}

	@AtPlace('employee', 'see', 'employeeId')
	@Get(':employeeId')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('payroll.index')
	@Returns(CommissionStatement)
	@ApiOperation({ operationId: 'commissionStatement', summary: 'One person’s commission, sale by sale' })
	statement(
		@Param('employeeId') employeeId: string,
		@Query(new ZodValidationPipe(CommissionMonthQuery)) query: CommissionMonthQuery,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.statements.statement(employeeId, query.month, principal);
	}

	@AtPlace('employee', 'see', 'employeeId')
	@Get(':employeeId/statement.pdf')
	@RequirePermissions('payroll.index')
	@ApiOperation({ operationId: 'commissionStatementPdf', summary: 'One person’s commission statement, as a PDF' })
	async statementPdf(
		@Param('employeeId') employeeId: string,
		@Query(new ZodValidationPipe(CommissionMonthQuery)) query: CommissionMonthQuery,
		@Res() reply: FastifyReply,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		sendPdf(reply, await this.statements.statementPdf(employeeId, query.month, principal));
	}
}
