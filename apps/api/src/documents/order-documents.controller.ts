import { Controller, Get, Inject, NotFoundException, Param, Res } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
	type DocumentNumberingRepository,
	type OrderPaymentRepository,
	type OrderRepository,
	type ShipmentRepository,
	istDay,
	renderChildNumber,
} from '@saha-textile/core-domain';
import type { FastifyReply } from 'fastify';

import { Audience, RequirePermissions } from '../auth/session.guard';
import {
	DOCUMENT_NUMBERING_REPOSITORY,
	ORDER_PAYMENT_REPOSITORY,
	ORDER_REPOSITORY,
	SHIPMENT_REPOSITORY,
} from '../infra/tokens';
import { API_TAGS } from '../openapi-tags';
import { accountsRefusal } from '../ledger/accounts-refusal';
import { longDate } from '../purchasing/purchase-order-document';
import { deliveryChallanData } from './delivery-challan-print';
import { DocumentFormatsService } from './document-formats.service';
import { packingSlipData } from './packing-slip';
import { orderReceiptData } from './record-prints';
import { AtPlace } from '../locations/place.decorator';

/** An order's printed documents on their active formats (bundle builder brief E08 / F-PARCEL, approved 2026-11-22). */
@ApiTags(API_TAGS.orders)
@Audience('admin')
@Controller('admin/orders')
export class OrderDocumentsController {
	constructor(
		private readonly formats: DocumentFormatsService,
		@Inject(ORDER_REPOSITORY) private readonly orders: OrderRepository,
		@Inject(DOCUMENT_NUMBERING_REPOSITORY) private readonly numbering: DocumentNumberingRepository,
		@Inject(ORDER_PAYMENT_REPOSITORY) private readonly payments: OrderPaymentRepository,
		@Inject(SHIPMENT_REPOSITORY) private readonly shipments: Pick<ShipmentRepository, 'listByOrder'>,
	) {}

	@AtPlace('order', 'see')
	@Get(':id/delivery-challans/:challanId')
	@RequirePermissions('order.index')
	@ApiOperation({
		operationId: 'orderDeliveryChallan',
		summary: 'A parcel’s delivery challan: its share of the tax invoice it is part of, parcel n of N (PDF)',
	})
	async deliveryChallan(@Param('id') id: string, @Param('challanId') challanId: string, @Res() reply: FastifyReply) {
		const order = await this.orders.findById(id);
		if (!order) throw new NotFoundException(accountsRefusal('order_not_found'));
		const shipment = (await this.shipments.listByOrder(order.id)).find((parcel) =>
			parcel.challans.some((challan) => challan.id === challanId),
		);
		const challan = shipment?.challans.find((row) => row.id === challanId);
		if (!shipment || !challan) throw new NotFoundException(accountsRefusal('delivery_challan_not_found'));
		// Order to Invoice brief, papers note 23: the place the parcel left from heads it, never the printer's.
		const seller = await this.formats.sellerOf({
			doc: 'deliveryChallan',
			id: challan.id,
			locationId: challan.locationId,
			registrationId: challan.gstRegistrationId,
			issuedAt: shipment.createdAt,
		});
		const pdf = await this.formats.renderActive('deliveryChallan', deliveryChallanData(shipment, challan, seller));
		void reply
			.header('Content-Type', 'application/pdf')
			.header(
				'Content-Disposition',
				`inline; filename="${challan.number.replace(/\//g, '-')} delivery challan.pdf"`,
			)
			.header('Cache-Control', 'no-store')
			.send(Buffer.from(pdf));
	}

	@AtPlace('order', 'see')
	@Get(':id/payments/:paymentId/receipt')
	@RequirePermissions('order.index')
	@ApiOperation({
		operationId: 'orderPaymentReceipt',
		summary: 'The receipt voucher (RC) of money received against an order (PDF)',
	})
	async receipt(@Param('id') id: string, @Param('paymentId') paymentId: string, @Res() reply: FastifyReply) {
		const order = await this.orders.findById(id);
		if (!order) throw new NotFoundException(accountsRefusal('order_not_found'));
		const payment = (await this.payments.listByOrder(order.id)).find((row) => row.id === paymentId);
		if (!payment?.receiptNumber) throw new NotFoundException(accountsRefusal('receipt_not_issued'));
		// Locations brief §9b: the order's ship-from location (a counter sale's store), never the printer's.
		const seller = await this.formats.sellerOf({
			doc: 'receipt',
			id: payment.id,
			locationId: order.shipsFromLocationId ?? null,
			issuedAt: payment.recordedAt,
		});
		// The paper (receipt voucher or money receipt) and the day it was issued, from the register of issued numbers.
		const issued = await this.formats.issuedReceipt(payment.receiptNumber, payment.id);
		const homeCountry = await this.formats.homeCountry();
		const pdf = await this.formats.renderActive(
			'receipt',
			orderReceiptData(order, payment, seller, homeCountry, issued),
		);
		void reply
			.header('Content-Type', 'application/pdf')
			.header(
				'Content-Disposition',
				`inline; filename="${payment.receiptNumber.replace(/\//g, '-')} receipt.pdf"`,
			)
			.header('Cache-Control', 'no-store')
			.send(Buffer.from(pdf));
	}

	@AtPlace('order', 'see')
	@Get(':id/packing-slip')
	@RequirePermissions('order.index')
	@ApiOperation({
		operationId: 'orderPackingSlip',
		summary: 'Print pack list: every piece flat with a tick box and where it came from, no prices (PDF)',
	})
	async packingSlip(@Param('id') id: string, @Res() reply: FastifyReply) {
		const order = await this.orders.findById(id);
		if (!order) throw new NotFoundException(accountsRefusal('order_not_found'));
		const settings = await this.numbering.get();
		// One parcel per order today; a split order will number each of its parcels.
		const parcelNo = renderChildNumber(order.orderNumber, settings.parcel, 1);
		const seller = await this.formats.sellerOf({
			doc: 'packingSlip',
			id: order.id,
			locationId: order.shipsFromLocationId ?? null,
			// It goes with the parcel being packed now, under today's number and date: no issued paper to keep as it was.
			issuedAt: null,
		});
		const data = packingSlipData(order, seller, { parcelNo, date: longDate(istDay(new Date())) });
		const pdf = await this.formats.renderActive('packingSlip', data);
		void reply
			.header('Content-Type', 'application/pdf')
			.header('Content-Disposition', `inline; filename="${parcelNo.replace(/\//g, '-')} packing slip.pdf"`)
			.header('Cache-Control', 'no-store')
			.send(Buffer.from(pdf));
	}
}
