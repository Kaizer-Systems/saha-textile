import {
	Body,
	Controller,
	Delete,
	ForbiddenException,
	Get,
	Header,
	HttpCode,
	Inject,
	Param,
	Post,
	Put,
	Query,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
	BusinessAddressRemoval,
	BusinessAddressWrite,
	BusinessReceiptWrite,
	AdminCartPlaces,
	AdminCartWrite,
	AdminOrderCreate,
	AdminOrderBuyerQuery,
	AdminCardStock,
	AdminCardStockQuery,
	AdminProductCardQuery,
	AdminVariantChoiceQuery,
	CouponTryRequest,
	CustomerBuyerQuery,
	EInvoiceWrite,
	EWayBillWrite,
	InvoiceAddressWrite,
	ManualPaymentWrite,
	MarkPaymentReceivedWrite,
	OrderCommentWrite,
	PackTickWrite,
	OpenOrderAddLines,
	OpenOrderClose,
	OpenOrderRemoveLine,
	OrderListQuery,
	PaymentRequestPreviewQuery,
	PaymentRequestSendWrite,
	PaymentRequestWrite,
	ParcelStatusWrite,
	ParcelWrite,
	ShipOnOrAfterWrite,
	StatusChangeWrite,
} from '@saha-textile/contracts';

import { Principal } from '../auth/ownership';
import { Audience, RequirePermissions, type AuthenticatedPrincipal } from '../auth/session.guard';
import { seeList } from '../locations/location-reach.guard';
import { codedRefusal } from '../common/coded-refusal';
import { AddsOnce } from '../common/once/adds-once.decorator';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { Returns } from '../common/returns.decorator';
import { API_TAGS } from '../openapi-tags';
import { AdminCartService } from './admin-cart.service';
import { AdminOrderCreateService, type CheckoutRights } from './admin-order-create.service';
import { AdminOrdersService, statusStepPermission, type Actor } from './admin-orders.service';
import { BusinessAddressesService } from './business-addresses.service';
import { datePersonOf } from '../date-rules/date-person';
import { mayPostWhenClosed } from '../ledger/may-post';
import { BusinessReceiptsService } from './business-receipts.service';
import { CreditReminderRound } from './credit-reminder-round';
import { OpenOrdersService } from './open-orders.service';
import { PaymentRequestsService } from './payment-requests.service';
import { AtPlace, NotPlaceBound, PlaceNamed, WithinReach } from '../locations/place.decorator';

/**
 * Who acts, and where they may act: the service checks each location's own part against it (the pieces a parcel
 * takes, a cancel of every location's part), which the route's place mark cannot know from the path alone.
 */
export const actorOf = (principal: AuthenticatedPrincipal | undefined): Actor => ({
	id: principal?.userId ?? null,
	name: null,
	...(principal?.reach ? { act: principal.reach.act } : {}),
	mayPostWhenClosed: mayPostWhenClosed(principal),
	dates: datePersonOf(principal),
});
const rightsOf = (principal: AuthenticatedPrincipal | undefined): CheckoutRights => ({
	belowCost: principal?.permissions.includes('stock.cost') ?? false,
	creditOverride: principal?.permissions.includes('business.approve') ?? false,
	keepOpen: principal?.permissions.includes('order.open') ?? false,
});

/**
 * Admin › Orders (brief ol02–ol04, oc01–oc03, od05–od08, st01–st05): the list with search and date
 * range, the create-order cart and zone-priced cards, and the order page's actions.
 */
@ApiTags(API_TAGS.orders)
@Audience('admin')
@Controller('admin/orders')
export class AdminOrdersController {
	constructor(
		private readonly cart: AdminCartService,
		private readonly orders: AdminOrdersService,
		private readonly checkout: AdminOrderCreateService,
		private readonly paymentRequests: PaymentRequestsService,
		private readonly openOrders: OpenOrdersService,
		// Only its two hand-sent messages are used here, so a test hands in those methods.
		@Inject(CreditReminderRound)
		private readonly creditReminders: Pick<CreditReminderRound, 'sendNow' | 'sendInvoice'>,
	) {}

	@WithinReach('see')
	@Get()
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('order.index')
	@ApiOperation({
		operationId: 'listAdminOrders',
		summary: 'Orders with search, filters, date range and the four tiles',
	})
	list(
		@Query(new ZodValidationPipe(OrderListQuery)) query: OrderListQuery,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		// V-19 and Users and Roles round 3: the orders of the locations the person may see, look-only ones included.
		return this.orders.list(query, new Date(), seeList(principal));
	}

	@NotPlaceBound('prices a cart for Create order: products, buyers and prices are the same at every location')
	@Post('cart')
	@HttpCode(200)
	@RequirePermissions('order.create')
	@ApiOperation({
		operationId: 'priceAdminCart',
		summary: 'Price the create-order cart for the chosen buyer and currency (zone prices for businesses)',
	})
	priceCart(@Body(new ZodValidationPipe(AdminCartWrite)) body: AdminCartWrite) {
		return this.cart.price(body);
	}

	@NotPlaceBound(
		'says where a Create order cart would go from and writes nothing: routing reads the free stock of every location that ships online orders, whichever location the reader works at, and the order’s own plan is made when it is placed',
	)
	@Post('cart/places')
	@HttpCode(200)
	@RequirePermissions('order.create')
	@Returns(AdminCartPlaces)
	@ApiOperation({
		operationId: 'adminCartPlaces',
		summary:
			'Where each line of the create-order cart would go from now, by Settings › Order routing (Order to Invoice brief, picture 11)',
	})
	cartPlaces(@Body(new ZodValidationPipe(AdminCartWrite)) body: AdminCartWrite) {
		return this.checkout.cartPlaces(body);
	}

	@PlaceNamed('act', 'query', 'at', { required: false })
	@Get('cards')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('order.create')
	@ApiOperation({
		operationId: 'listAdminProductCards',
		summary: 'Product cards priced for the buyer; a product the zone does not price is greyed',
	})
	cards(
		@Query(new ZodValidationPipe(AdminProductCardQuery)) query: AdminProductCardQuery,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.cart.cards(query, new Date(), principal);
	}

	@PlaceNamed('act', 'query', 'at', { required: false })
	@Get('cards/:productId/stock')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('order.create')
	@Returns(AdminCardStock)
	@ApiOperation({
		operationId: 'adminCardStock',
		summary: 'A card’s stock in every location, read-only: free, held and in orders',
	})
	cardStock(
		@Param('productId') productId: string,
		@Query(new ZodValidationPipe(AdminCardStockQuery)) query: AdminCardStockQuery,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.cart.cardStock(productId, query.at ?? null, principal);
	}

	@PlaceNamed('act', 'query', 'at', { required: false })
	@Get('cards/:productId/variants')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('order.create')
	@ApiOperation({
		operationId: 'listAdminVariantChoices',
		summary: 'A product’s variants priced for the buyer, for the variant picker on Create order',
	})
	variantChoices(
		@Param('productId') productId: string,
		@Query(new ZodValidationPipe(AdminVariantChoiceQuery)) query: AdminVariantChoiceQuery,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.cart.variantChoices(productId, query, new Date(), principal);
	}

	@NotPlaceBound(
		'searches buyers for Create order: customers and businesses belong to the company, not to a location',
	)
	@Get('customers')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('order.create')
	@ApiOperation({
		operationId: 'searchOrderCustomers',
		summary:
			'Shop customers for the Create order picker, by name, phone or email, or the names of saved ones by ids',
	})
	searchCustomers(@Query(new ZodValidationPipe(CustomerBuyerQuery)) query: CustomerBuyerQuery) {
		return 'ids' in query
			? this.checkout.customerNames(query.ids)
			: this.checkout.searchCustomers(query.q, query.limit);
	}

	@NotPlaceBound('a buyer’s saved addresses: buyers belong to the company, not to a location')
	@Get('buyer-addresses')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('order.create')
	@ApiOperation({
		operationId: 'listOrderBuyerAddresses',
		summary: 'The chosen buyer’s saved addresses, for the checkout',
	})
	buyerAddresses(@Query(new ZodValidationPipe(AdminOrderBuyerQuery)) query: AdminOrderBuyerQuery) {
		return this.checkout.buyerAddresses(
			query.kind === 'person'
				? { kind: 'person', customerId: query.id }
				: { kind: 'business', businessId: query.id },
		);
	}

	@NotPlaceBound('lists the coupons a cart may use: coupons are the same at every location')
	@Post('checkout/coupons')
	@HttpCode(200)
	@RequirePermissions('order.create')
	@ApiOperation({
		operationId: 'listCheckoutCoupons',
		summary: 'Coupons this order can use, with what each would take off or why it cannot be used',
	})
	checkoutCoupons(
		@Body(new ZodValidationPipe(AdminOrderCreate)) body: AdminOrderCreate,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.checkout.couponOptions(body, rightsOf(principal));
	}

	@NotPlaceBound(
		'prices a cart and writes nothing: the order’s location is decided by the routing rules when it is made',
	)
	@Post('checkout/quote')
	@HttpCode(200)
	@RequirePermissions('order.create')
	@ApiOperation({
		operationId: 'quoteAdminCheckout',
		summary: 'The checkout summary before placing: totals, shipping with its reason, coupons, credit, methods off',
	})
	quote(
		@Body(new ZodValidationPipe(AdminOrderCreate)) body: AdminOrderCreate,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.checkout.quote(body, rightsOf(principal));
	}

	@WithinReach('act')
	@Post()
	@RequirePermissions('order.create')
	@ApiOperation({
		operationId: 'createAdminOrder',
		summary: 'Place an order for a shop customer or a business (its pieces are kept from now on)',
	})
	async create(
		@Body(new ZodValidationPipe(AdminOrderCreate)) body: AdminOrderCreate,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		const order = await this.checkout.create(body, actorOf(principal), rightsOf(principal));
		return this.orders.detail(order.id);
	}

	@AtPlace('order', 'see')
	@Get(':id')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('order.index')
	@ApiOperation({ operationId: 'getAdminOrder', summary: 'Everything the order page shows, in one read' })
	detail(@Param('id') id: string, @Principal() principal?: AuthenticatedPrincipal) {
		// The reader goes with the read: what the page says of another order follows the reader's own locations.
		return this.orders.detail(id, new Date(), principal);
	}

	@AtPlace('order', 'act')
	@Post(':id/status')
	@HttpCode(200)
	// OS-27 (Users and Roles round 2): one route serves every step, so the step's own permission is checked by its
	// target below: Shipped, Out for delivery and Delivered need Order › Ship; Cancelled needs Order › Cancel; the
	// other steps Order › Update. Cancelling changes every location's part, so the service asks for all of them.
	@RequirePermissions(['order.update', 'order.ship', 'order.cancel'])
	@ApiOperation({ operationId: 'changeAdminOrderStatus', summary: 'Move the order one step on the status machine' })
	changeStatus(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(StatusChangeWrite)) body: StatusChangeWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		const needed = statusStepPermission(body.to);
		if (!principal?.permissions.includes(needed))
			throw new ForbiddenException(
				codedRefusal('status_step_not_allowed', 'You may not make this step', 'to', { permission: needed }),
			);
		// Copy check 5: the menu's step refuses a cancel whose money or tax invoice still stands.
		return this.orders.changeStatusFromMenu(id, body, actorOf(principal));
	}

	@AtPlace('order', 'act')
	@Post(':id/parcels')
	@AddsOnce<AdminOrdersController>('orderParcel', ({ orders }, { params }) => orders.detail(String(params.id)))
	@HttpCode(200)
	@RequirePermissions('order.ship')
	@ApiOperation({
		operationId: 'addAdminOrderParcel',
		summary: 'Send another parcel with pieces still at the shop',
	})
	addParcel(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(ParcelWrite)) body: ParcelWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.orders.addParcel(id, body, actorOf(principal));
	}

	@AtPlace('order', 'act')
	@Post(':id/parcels/:shipmentId/status')
	@HttpCode(200)
	@RequirePermissions('order.ship')
	@ApiOperation({
		operationId: 'moveAdminOrderParcel',
		summary: 'Mark one parcel out for delivery or delivered',
	})
	moveParcel(
		@Param('id') id: string,
		@Param('shipmentId') shipmentId: string,
		@Body(new ZodValidationPipe(ParcelStatusWrite)) body: ParcelStatusWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.orders.moveParcel(id, shipmentId, body, actorOf(principal));
	}

	@AtPlace('order', 'act')
	@Post(':id/comments')
	@AddsOnce<AdminOrdersController>('orderComment', ({ orders }, { params }) => orders.detail(String(params.id)))
	@HttpCode(200)
	@RequirePermissions('order.edit')
	@ApiOperation({ operationId: 'commentOnAdminOrder', summary: 'Add a staff comment to the order history' })
	comment(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(OrderCommentWrite)) body: OrderCommentWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.orders.comment(id, body.comment, body.revision, actorOf(principal));
	}

	@AtPlace('order', 'act')
	@Put(':id/ship-on-or-after')
	@RequirePermissions('order.edit')
	@ApiOperation({
		operationId: 'setOrderShipOnOrAfter',
		summary: 'Set or clear the day the customer asked to have the order shipped on or after',
	})
	shipOnOrAfter(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(ShipOnOrAfterWrite)) body: ShipOnOrAfterWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.orders.setShipOnOrAfter(id, body, actorOf(principal));
	}

	@AtPlace('order', 'act')
	@Put(':id/pack-ticks')
	@HttpCode(200)
	// Users and Roles round 2: the older pack ticks are checking pieces, like the stock-out note's marks.
	@RequirePermissions('order.check')
	@ApiOperation({ operationId: 'tickAdminOrderPackList', summary: 'Tick or untick one piece on the Pack list' })
	packTick(@Param('id') id: string, @Body(new ZodValidationPipe(PackTickWrite)) body: PackTickWrite) {
		return this.orders.packTick(id, body);
	}

	@AtPlace('order', 'act')
	@Put(':id/invoice-address')
	@RequirePermissions('order.address')
	@ApiOperation({
		operationId: 'setOrderInvoiceAddress',
		summary: 'Add the staff-only Indian invoice address (od04)',
	})
	invoiceAddress(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(InvoiceAddressWrite)) body: InvoiceAddressWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.orders.setInvoiceAddress(id, body, actorOf(principal));
	}

	@AtPlace('order', 'see')
	@Get(':id/payments/prefill')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('order.payment')
	@ApiOperation({
		operationId: 'adminPaymentPrefill',
		summary: 'The amount the Record payment popup opens with (amount due now)',
	})
	prefill(@Param('id') id: string) {
		return this.orders.paymentPrefill(id);
	}

	@AtPlace('order', 'act')
	@Post(':id/payments')
	@AddsOnce<AdminOrdersController>('orderPayment', ({ orders }, { params }) => orders.detail(String(params.id)))
	@HttpCode(200)
	@RequirePermissions('order.payment')
	@ApiOperation({
		operationId: 'recordAdminPayment',
		summary: 'Record a payment typed by hand (UPI, bank transfer, cash on delivery)',
	})
	recordPayment(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(ManualPaymentWrite)) body: ManualPaymentWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.orders.recordPayment(id, body, actorOf(principal));
	}

	@AtPlace('order', 'act')
	@Post(':id/payments/:paymentId/received')
	@HttpCode(200)
	@RequirePermissions('order.payment')
	@ApiOperation({
		operationId: 'markAdminPaymentReceived',
		summary: 'Mark a bank transfer that has now arrived as received',
	})
	markReceived(
		@Param('id') id: string,
		@Param('paymentId') paymentId: string,
		@Body(new ZodValidationPipe(MarkPaymentReceivedWrite)) body: MarkPaymentReceivedWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.orders.markReceived(id, paymentId, body, actorOf(principal));
	}

	@AtPlace('order', 'see')
	@Get(':id/requests/preview')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('order.send')
	@ApiOperation({
		operationId: 'previewPaymentRequest',
		summary: 'What a payment request would be if sent now: gateway, rate, recipient, and why it cannot go',
	})
	previewRequest(
		@Param('id') id: string,
		@Query(new ZodValidationPipe(PaymentRequestPreviewQuery)) query: PaymentRequestPreviewQuery,
	) {
		return this.paymentRequests.preview(id, query);
	}

	@AtPlace('order', 'act')
	@Post(':id/requests')
	@RequirePermissions('order.send')
	@ApiOperation({
		operationId: 'createPaymentRequest',
		summary: 'Ask the gateway to send its payment request (never more than is due)',
	})
	createRequest(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(PaymentRequestWrite)) body: PaymentRequestWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.paymentRequests.create(id, body, actorOf(principal));
	}

	@AtPlace('order', 'act')
	@Post(':id/requests/:requestId/check')
	@HttpCode(200)
	@RequirePermissions('order.payment')
	@ApiOperation({ operationId: 'checkPaymentRequest', summary: 'Check payment status with the gateway now' })
	checkRequest(
		@Param('id') id: string,
		@Param('requestId') requestId: string,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.paymentRequests.check(id, requestId, actorOf(principal));
	}

	@AtPlace('order', 'act')
	@Post(':id/requests/:requestId/cancel')
	@HttpCode(200)
	@RequirePermissions('order.send')
	@ApiOperation({
		operationId: 'cancelPaymentRequest',
		summary: 'Cancel the payment request (the link stops working)',
	})
	cancelRequest(
		@Param('id') id: string,
		@Param('requestId') requestId: string,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.paymentRequests.cancel(id, requestId, actorOf(principal));
	}

	@AtPlace('order', 'act')
	@Post(':id/invoices/:invoiceId/reminders')
	@HttpCode(200)
	@RequirePermissions('order.send')
	@ApiOperation({
		operationId: 'sendPaymentReminder',
		summary: 'Send a payment reminder for a tax invoice on credit now (one a day for an invoice)',
	})
	sendReminder(
		@Param('id') id: string,
		@Param('invoiceId') invoiceId: string,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.creditReminders.sendNow(id, invoiceId, actorOf(principal));
	}

	@AtPlace('order', 'act')
	@Post(':id/invoices/:invoiceId/send')
	@HttpCode(200)
	@RequirePermissions('order.send')
	@ApiOperation({
		operationId: 'sendTaxInvoice',
		summary: 'Email a tax invoice to its buyer as a PDF (one message a day for an invoice)',
	})
	sendTaxInvoice(
		@Param('id') id: string,
		@Param('invoiceId') invoiceId: string,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.creditReminders.sendInvoice(id, invoiceId, actorOf(principal));
	}

	@AtPlace('order', 'see')
	@Get(':id/requests/:requestId/message')
	@RequirePermissions('order.send')
	@ApiOperation({
		operationId: 'previewPaymentRequestMessage',
		summary: 'The exact SMS or email before Send as SMS / Send as email (and why it can’t go)',
	})
	previewRequestMessage(
		@Param('id') id: string,
		@Param('requestId') requestId: string,
		@Query(new ZodValidationPipe(PaymentRequestSendWrite)) query: PaymentRequestSendWrite,
	) {
		return this.paymentRequests.messagePreview(id, requestId, query.channel);
	}

	@AtPlace('order', 'act')
	@Post(':id/requests/:requestId/send')
	@AddsOnce<AdminOrdersController>('paymentRequestMessage', ({ paymentRequests }, { id, params, body }) =>
		paymentRequests.messageSent(
			String(params.id),
			String(params.requestId),
			(body as PaymentRequestSendWrite).channel,
			id,
		),
	)
	@HttpCode(200)
	@RequirePermissions('order.send')
	@ApiOperation({
		operationId: 'sendPaymentRequestMessage',
		summary: 'Send our own SMS or email about the request (only when pressed; never automatic)',
	})
	sendRequestMessage(
		@Param('id') id: string,
		@Param('requestId') requestId: string,
		@Body(new ZodValidationPipe(PaymentRequestSendWrite)) body: PaymentRequestSendWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.paymentRequests.sendMessage(id, requestId, body.channel, actorOf(principal));
	}

	@AtPlace('order', 'act')
	@Post(':id/open/lines')
	@AddsOnce<AdminOrdersController>('openOrderLines', ({ orders }, { params }) => orders.detail(String(params.id)))
	@HttpCode(200)
	@RequirePermissions('order.open')
	@ApiOperation({ operationId: 'addOpenOrderLines', summary: 'Add pieces to an open order (kept from now on)' })
	addOpenLines(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(OpenOrderAddLines)) body: OpenOrderAddLines,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.openOrders.addLines(id, body, actorOf(principal), rightsOf(principal));
	}

	@AtPlace('order', 'act')
	@Post(':id/open/remove-line')
	@HttpCode(200)
	@RequirePermissions('order.open')
	@ApiOperation({
		operationId: 'removeOpenOrderLine',
		summary: 'Remove a line from an open order (its pieces go back on sale)',
	})
	removeOpenLine(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(OpenOrderRemoveLine)) body: OpenOrderRemoveLine,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.openOrders.removeLine(id, body, actorOf(principal));
	}

	@AtPlace('order', 'see')
	@Get(':id/open/close-preview')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('order.open')
	@ApiOperation({
		operationId: 'previewOpenOrderClose',
		summary: 'What closing an open order would do: one parcel’s shipping and what is due',
	})
	closeOpenPreview(@Param('id') id: string) {
		return this.openOrders.closePreview(id);
	}

	@AtPlace('order', 'act')
	@Post(':id/open/close')
	@HttpCode(200)
	@RequirePermissions('order.open')
	@ApiOperation({
		operationId: 'closeOpenOrder',
		summary: 'Close an open order: shipping for one parcel, then what is due',
	})
	closeOpen(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(OpenOrderClose)) body: OpenOrderClose,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.openOrders.close(id, body, actorOf(principal));
	}

	@AtPlace('order', 'act')
	@Post(':id/e-invoice/raise')
	@HttpCode(200)
	// Users and Roles round 2: an order's e-invoice and e-way bill need Make e-invoices and e-way bills.
	@RequirePermissions('edocs.generate')
	@ApiOperation({
		operationId: 'raiseOrderEInvoice',
		summary: 'Raise the e-invoice (not connected: type it by hand)',
	})
	raiseEInvoice(@Param('id') id: string, @Principal() principal?: AuthenticatedPrincipal) {
		return this.orders.raise(id, 'eInvoice', actorOf(principal));
	}

	@AtPlace('order', 'act')
	@Put(':id/e-invoice')
	// Users and Roles round 2: an order's e-invoice and e-way bill need Make e-invoices and e-way bills.
	@RequirePermissions('edocs.generate')
	@ApiOperation({ operationId: 'setOrderEInvoice', summary: 'Type the e-invoice IRN, Ack No and date by hand' })
	setEInvoice(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(EInvoiceWrite)) body: EInvoiceWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.orders.setEInvoice(id, body, actorOf(principal));
	}

	@AtPlace('order', 'act')
	@Post(':id/e-way-bill/raise')
	@HttpCode(200)
	// Users and Roles round 2: an order's e-invoice and e-way bill need Make e-invoices and e-way bills.
	@RequirePermissions('edocs.generate')
	@ApiOperation({
		operationId: 'raiseOrderEWayBill',
		summary: 'Raise the e-way bill (not connected: type it by hand)',
	})
	raiseEWayBill(@Param('id') id: string, @Principal() principal?: AuthenticatedPrincipal) {
		return this.orders.raise(id, 'eWayBill', actorOf(principal));
	}

	@AtPlace('order', 'act')
	@Put(':id/e-way-bill')
	// Users and Roles round 2: an order's e-invoice and e-way bill need Make e-invoices and e-way bills.
	@RequirePermissions('edocs.generate')
	@ApiOperation({ operationId: 'setOrderEWayBill', summary: 'Type the e-way bill details by hand' })
	setEWayBill(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(EWayBillWrite)) body: EWayBillWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.orders.setEWayBill(id, body, actorOf(principal));
	}
}

/** Try it on the coupon builder (cp02): an unsaved coupon on a real cart at shop prices. */
@ApiTags(API_TAGS.promotions)
@Audience('admin')
@NotPlaceBound('tries an unsaved coupon on a cart at shop prices: coupons are the same at every location')
@Controller('admin/coupons')
export class AdminCouponTryController {
	constructor(private readonly checkout: AdminOrderCreateService) {}

	@Post('try')
	@HttpCode(200)
	@RequirePermissions('coupon.index')
	@ApiOperation({
		operationId: 'tryCoupon',
		summary: 'What an unsaved coupon takes off a real cart, line by line, and why',
	})
	tryCoupon(@Body(new ZodValidationPipe(CouponTryRequest)) body: CouponTryRequest) {
		return this.checkout.couponTry(body);
	}
}

/**
 * A business's receipts on account (brief bz06), here because a receipt settles orders: the open
 * orders it can pay (oldest first) and recording it with its split.
 */
@ApiTags(API_TAGS.customers)
@Audience('admin')
@NotPlaceBound(
	'a business’s account is with the company: a receipt on account settles its oldest open orders, whichever location they went from',
)
@Controller('admin/businesses')
export class AdminBusinessReceiptsController {
	constructor(private readonly receipts: BusinessReceiptsService) {}

	@Get(':id/open-orders')
	@RequirePermissions('order.payment')
	@ApiOperation({
		operationId: 'listBusinessOpenOrders',
		summary: 'Orders on account that still owe money, oldest first (the receipt’s Settles table)',
	})
	openOrders(@Param('id') id: string) {
		return this.receipts.openOrders(id);
	}

	@Post(':id/receipts')
	@AddsOnce<AdminBusinessReceiptsController>('businessReceipt', ({ receipts }, { id }) => receipts.recorded(id))
	@RequirePermissions('order.payment')
	@ApiOperation({
		operationId: 'recordBusinessReceipt',
		summary: 'Record a receipt on account (RC number) and settle the orders it pays',
	})
	receipt(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(BusinessReceiptWrite)) body: BusinessReceiptWrite,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		return this.receipts.record(id, body, actorOf(principal));
	}
}

/** A business's delivery addresses (bz02), checked against the country rules like a customer's. */
@ApiTags(API_TAGS.customers)
@Audience('admin')
@NotPlaceBound('a business’s delivery addresses: businesses belong to the company, not to a location')
@Controller('admin/businesses')
export class AdminBusinessAddressesController {
	constructor(private readonly addresses: BusinessAddressesService) {}

	@Post(':id/addresses')
	@AddsOnce<AdminBusinessAddressesController>('businessAddress', ({ addresses }, { id, params }) =>
		addresses.withAddress(String(params.id), id),
	)
	@RequirePermissions('business.edit')
	@ApiOperation({ operationId: 'addBusinessAddress', summary: 'Add a delivery address to a business' })
	add(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(BusinessAddressWrite)) body: BusinessAddressWrite,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.addresses.add(id, body, actorOf(principal).id);
	}

	@Put(':id/addresses/:addressId')
	@RequirePermissions('business.edit')
	@ApiOperation({ operationId: 'replaceBusinessAddress', summary: 'Change one of a business’s delivery addresses' })
	replace(
		@Param('id') id: string,
		@Param('addressId') addressId: string,
		@Body(new ZodValidationPipe(BusinessAddressWrite)) body: BusinessAddressWrite,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.addresses.replace(id, addressId, body, actorOf(principal).id);
	}

	@Delete(':id/addresses/:addressId')
	@RequirePermissions('business.edit')
	@ApiOperation({ operationId: 'removeBusinessAddress', summary: 'Remove one of a business’s delivery addresses' })
	remove(
		@Param('id') id: string,
		@Param('addressId') addressId: string,
		@Query(new ZodValidationPipe(BusinessAddressRemoval)) { revision }: BusinessAddressRemoval,
		@Principal() principal: AuthenticatedPrincipal | undefined,
	) {
		return this.addresses.remove(id, addressId, revision, actorOf(principal).id);
	}
}
