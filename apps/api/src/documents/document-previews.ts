import { renderSVG } from 'uqr';
import type { DocumentKind } from '@saha-textile/contracts';

import { GST_NOT_REDUCED } from './credit-note-print';
import { payslipData } from './payslip-print';
import { commissionStatementData, type CommissionStatementLine } from './commission-statement-print';
import { form16Data } from './form16-print';
import { revisionLetterData } from './revision-letter';
import type { DocumentData, DocumentRow } from './document-data';

/**
 * What the format builder and the eye button preview with (bundle builder brief F05): one worked example per
 * document, in the shape a real one prints. The tax invoice is the brief's own example — a set with a free item on a
 * piece and an extra, then a saree with two free items. HSN codes, rates and the GSTIN are examples until the CA
 * settles them (DEC-TAX-HSN).
 */

const SELLER = {
	name: 'Saha Textile',
	lines: [
		'No. 29, KB Basu Road, Champadali, Haritala, Barasat, Kolkata 700124, West Bengal',
		'GSTIN 19ABCDE1234F1Z5 · State West Bengal (19)',
	],
	phone: '+91 98366 63137',
	email: 'wecare@sahatextile.com',
};
const BUYER = ['Ananya Iyer', 'B-702 Sea Breeze, Bandra West', 'Mumbai 400050, Maharashtra (27)', '+91 98200 55441'];
const SUPPLIER = ['Bishnupur Weavers Co-operative', 'Station Road, Bishnupur, Bankura 722122', 'GSTIN 19AAAAB1234C1Z2'];
const TODAY = '22 Nov 2026';

const line = (over: Partial<DocumentRow> & { cells: Record<string, string> }): DocumentRow => ({
	kind: 'line',
	depth: 0,
	...over,
});

const INVOICE_ROWS: DocumentRow[] = [
	line({
		kind: 'set',
		cells: { index: '1', item: 'Wedding saree set' },
		sku: 'BND-0003',
		sub: 'pieces added up, 10% off: set price ₹16,425 + extra ₹250',
	}),
	line({
		kind: 'piece',
		depth: 1,
		cells: {
			item: '1. Bottle Green Phekwa Buti Wedding Banarasi Saree',
			hsn: '5007',
			qty: '1 pc',
			rate: '₹14,760.00',
			taxable: '₹14,057.14',
			gstRate: '5%',
			tax: '₹702.86',
			amount: '₹14,760.00',
		},
		sku: 'ST-1082',
		sub: 'share of set',
	}),
	line({
		kind: 'free',
		depth: 2,
		cells: {
			item: 'Cotton petticoat · black',
			hsn: '6208',
			qty: '1 pc',
			rate: '₹0.00',
			taxable: '₹0.00',
			gstRate: '5%',
			tax: '₹0.00',
			amount: '₹0.00',
		},
		sku: 'ST-PET-002',
		sub: 'free with piece 1',
		struck: '₹799.00',
	}),
	line({
		kind: 'piece',
		depth: 1,
		cells: {
			item: '2. Silk blouse piece',
			hsn: '5007',
			qty: '1 pc',
			rate: '₹1,080.00',
			taxable: '₹1,028.57',
			gstRate: '5%',
			tax: '₹51.43',
			amount: '₹1,080.00',
		},
		sku: 'ST-BLP-001',
		sub: 'share of set',
	}),
	line({
		kind: 'piece',
		depth: 1,
		cells: {
			item: '3. Cotton petticoat · cream',
			hsn: '6208',
			qty: '1 pc',
			rate: '₹585.00',
			taxable: '₹557.14',
			gstRate: '5%',
			tax: '₹27.86',
			amount: '₹585.00',
		},
		sku: 'ST-PET-001',
		sub: 'share of set',
	}),
	line({
		kind: 'extra',
		depth: 1,
		cells: {
			item: 'Gift box',
			hsn: '4819',
			qty: '1 pc',
			rate: '₹250.00',
			taxable: '₹211.86',
			gstRate: '18%',
			tax: '₹38.14',
			amount: '₹250.00',
		},
		sku: 'ST-BOX-001',
	}),
	line({
		cells: {
			index: '2',
			item: 'Peacock Blue Korvai Border Kanchipuram Saree',
			hsn: '5007',
			qty: '1 pc',
			rate: '₹35,800.00',
			taxable: '₹34,095.24',
			gstRate: '5%',
			tax: '₹1,704.76',
			amount: '₹35,800.00',
		},
		sku: 'ST-933',
	}),
	line({
		kind: 'free',
		depth: 1,
		cells: {
			item: 'Cotton petticoat · cream',
			hsn: '6208',
			qty: '1 pc',
			rate: '₹0.00',
			taxable: '₹0.00',
			gstRate: '5%',
			tax: '₹0.00',
			amount: '₹0.00',
		},
		sku: 'ST-PET-001',
		sub: 'free with the Peacock Blue saree',
		struck: '₹799.00',
	}),
	line({
		kind: 'free',
		depth: 1,
		cells: {
			item: 'Saree cover bag',
			hsn: '4202',
			qty: '1 pc',
			rate: '₹0.00',
			taxable: '₹0.00',
			gstRate: '5%',
			tax: '₹0.00',
			amount: '₹0.00',
		},
		sku: 'ST-BAG-001',
		sub: 'free with the Peacock Blue saree',
		struck: '₹350.00',
	}),
];

const simpleRows = (rows: Array<Record<string, string>>): DocumentRow[] =>
	rows.map((cells, at) => line({ cells: { index: String(at + 1), ...cells } }));

const EXAMPLE_IRN = '16249c4dea9e9ad1f40245b8d7cf6f48e0a6233a694ee112d578da7e22e24e34';
const exampleB64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
const EXAMPLE_SIGNED_QR = [
	exampleB64({ alg: 'RS256', typ: 'JWT', kid: 'EXAMPLE' }),
	exampleB64({ data: JSON.stringify({ DocNo: 'TI/26-27/000125', DocTyp: 'INV', Irn: EXAMPLE_IRN, Example: true }) }),
	'example',
].join('.');

export function previewDocument(doc: DocumentKind): DocumentData {
	const base = { doc, date: TODAY, seller: SELLER, values: {}, parties: {} } as const;
	switch (doc) {
		case 'taxInvoice':
			return {
				...base,
				title: 'Tax invoice',
				number: 'TI/26-27/000125',
				// The e-invoice band's example QR (addendum 2, EI8): drawn from an example, unsigned payload.
				qrSvg: renderSVG(EXAMPLE_SIGNED_QR, { ecc: 'M', border: 1 }),
				values: {
					copyLabel: 'Original for recipient',
					invoiceNo: 'TI/26-27/000125',
					invoiceDate: TODAY,
					orderNo: 'ST-2611-482207',
					orderDate: TODAY,
					salesman: 'Sohini Pal',
					placeOfSupply: 'Maharashtra (27)',
					reverseCharge: 'No',
					irn: EXAMPLE_IRN,
					ackNo: '112410123456789',
					ackDate: TODAY,
					ewayBill: '3410 1234 5678',
					payment: 'Paid in full · card via CCAvenue · ref 3104 2211 9012',
					amountInWords: 'Rupees Fifty Two Thousand Four Hundred Seventy Five Only',
				},
				parties: {
					billTo: { heading: 'Billed to', lines: BUYER },
					shipTo: { heading: 'Shipped to', lines: BUYER },
				},
				taxHeading: 'IGST',
				rows: INVOICE_ROWS,
				hsnSummary: [
					{ hsn: '5007', taxable: '₹49,180.95', rate: '5%', tax: '₹2,459.05' },
					{ hsn: '6208', taxable: '₹557.14', rate: '5%', tax: '₹27.86' },
					{ hsn: '4819', taxable: '₹211.86', rate: '18%', tax: '₹38.14' },
					{ hsn: '4202', taxable: '₹0.00', rate: '5%', tax: '₹0.00' },
				],
				totals: {
					totals: [
						{ label: 'Taxable value', value: '₹49,949.95' },
						{ label: 'IGST', value: '₹2,525.05' },
						{ label: 'Total', value: '₹52,475.00' },
					],
					roundOff: [{ label: 'Round off', value: '₹0.00' }],
				},
				signatures: {
					declaration:
						'We declare that this document shows the actual price of the goods described and that all particulars are true and correct.',
				},
			};
		case 'creditNote':
			return {
				...base,
				title: 'Credit note',
				number: 'CN/26-27/000004',
				values: {
					noteNo: 'CN/26-27/000004',
					noteDate: TODAY,
					originalInvoiceNo: 'TI/26-27/000125',
					originalInvoiceDate: '18 Nov 2026',
					placeOfSupply: 'Maharashtra (27)',
					reason: 'One piece of the set returned unused (return ST-2611-482207/R1).',
					refundTo: 'The card it was paid with · within 7 working days',
					amountInWords: 'Rupees One Thousand Eighty Only',
				},
				parties: { billTo: { heading: 'Billed to', lines: BUYER } },
				taxHeading: 'IGST',
				rows: [
					line({
						kind: 'set',
						cells: { index: '1', item: 'Wedding saree set' },
						sku: 'BND-0003',
						sub: 'the set stays; one piece returned',
					}),
					INVOICE_ROWS[3]!,
				],
				hsnSummary: [{ hsn: '5007', taxable: '₹1,028.57', rate: '5%', tax: '₹51.43' }],
				totals: {
					totals: [
						{ label: 'Taxable value', value: '₹1,028.57' },
						{ label: 'IGST', value: '₹51.43' },
						{ label: 'Credited', value: '₹1,080.00' },
					],
				},
			};
		case 'debitNote':
			return {
				...base,
				title: 'Debit note',
				number: 'DN/26-27/000002',
				values: {
					noteNo: 'DN/26-27/000002',
					noteDate: TODAY,
					originalInvoiceNo: 'BW/1182',
					reason: 'Two sarees sent back: weaving fault.',
				},
				parties: { party: { heading: 'To', lines: SUPPLIER } },
				taxHeading: 'CGST + SGST',
				rows: simpleRows([
					{
						item: 'Baluchari Silk Saree · maroon',
						hsn: '5007',
						qty: '2 pc',
						rate: '₹6,200.00',
						taxable: '₹12,400.00',
						gstRate: '5%',
						tax: '₹620.00',
						amount: '₹13,020.00',
					},
				]),
				totals: {
					totals: [
						{ label: 'Taxable value', value: '₹12,400.00' },
						{ label: 'CGST + SGST', value: '₹620.00' },
						{ label: 'Total', value: '₹13,020.00' },
					],
				},
			};
		// Date rules, QG: a saree sold in March that came back in December, after the last day to lower its GST.
		case 'commercialNote':
			return {
				...base,
				title: 'Commercial credit note',
				number: 'CC/26-27/000001',
				values: {
					noteNo: 'CC/26-27/000001',
					noteDate: TODAY,
					originalInvoiceNo: 'TI/25-26/000412',
					originalInvoiceDate: '10 Mar 2026',
					gstNote: GST_NOT_REDUCED,
					reason: 'Damaged on arrival',
					refundTo: 'A bank transfer to the customer',
					amountInWords: 'Rupees Five Thousand Two Hundred Fifty Only',
				},
				parties: { billTo: { heading: 'To', lines: BUYER } },
				rows: simpleRows([
					{ item: 'Tant Saree · red border', qty: '1 pc', rate: '₹5,250.00', amount: '₹5,250.00' },
				]),
				totals: { totals: [{ label: 'Credited', value: '₹5,250.00' }] },
			};
		case 'supplementaryInvoice': {
			// Order to Invoice brief, picture 24: a later parcel's extra delivery, on the tax invoice its pieces went on.
			const kab = ['Kaberi Dutta', '9 Salt Lake Sector I, Kolkata, 700064', 'West Bengal (19)'];
			return {
				...base,
				title: 'Supplementary invoice',
				number: 'DN/26-27/000001',
				values: {
					copyLabel: 'Original for recipient',
					invoiceNo: 'DN/26-27/000001',
					invoiceDate: TODAY,
					orderNo: 'ST-2612-531483',
					forTaxInvoice: 'TI/26-27/000005 of 21 Nov 2026',
					placeOfSupply: 'West Bengal (19)',
					reverseCharge: 'No',
					payment: 'Paid · UPI · ref 425519904417',
					amountInWords: 'Rupees Eighty Only',
				},
				parties: {
					billTo: { heading: 'Billed to', lines: kab },
					shipTo: { heading: 'Shipped to', lines: kab },
				},
				taxHeading: 'CGST + SGST',
				rows: simpleRows([
					{
						item: 'Extra delivery for parcel ST-2612-531483/P2',
						hsn: '996812',
						qty: '1',
						rate: '₹80.00',
						taxable: '₹76.20',
						gstRate: '5%',
						tax: '₹3.80',
						amount: '₹80.00',
					},
				]),
				hsnSummary: [{ hsn: '996812', taxable: '₹76.20', rate: '5%', tax: '₹3.80' }],
				totals: {
					totals: [
						{ label: 'Taxable value', value: '₹76.20' },
						{ label: 'CGST', value: '₹1.90' },
						{ label: 'SGST', value: '₹1.90' },
						{ label: 'Total', value: '₹80.00' },
					],
				},
				signatures: {
					declaration:
						'We declare that this document shows the actual price of the goods described and that all particulars are true and correct.',
				},
			};
		}
		case 'receipt':
			return {
				...base,
				title: 'Receipt voucher',
				number: 'RC/26-27/000011',
				values: {
					receiptNo: 'RC/26-27/000011',
					date: TODAY,
					orderNo: 'ST-2611-300718',
					placeOfSupply: 'West Bengal (19)',
					amount: '₹10,000.00',
					method: 'UPI',
					reference: 'UPI 4410 2231 0098',
					taxOnAdvance: 'None: an advance for goods carries no GST',
					amountInWords: 'Rupees Ten Thousand Only',
				},
				parties: { payer: { heading: 'Received from', lines: BUYER } },
			};
		case 'refundVoucher':
			return {
				...base,
				title: 'Refund voucher',
				number: 'RF/26-27/000002',
				values: {
					voucherNo: 'RF/26-27/000002',
					date: TODAY,
					receiptNo: 'RC/26-27/000011',
					amount: '₹10,000.00',
					taxReversed: 'None',
					method: 'UPI',
					reference: 'UPI 4410 2299 1204',
					reason: 'Open order cancelled before anything was sent.',
				},
				parties: { payee: { heading: 'Paid to', lines: BUYER } },
			};
		case 'deliveryChallan':
			return {
				...base,
				title: 'Delivery challan',
				number: 'DC/26-27/000014',
				values: {
					challanNo: 'DC/26-27/000014',
					date: TODAY,
					purpose: 'Job work: blouse stitching (not a sale)',
					transport: 'By hand',
				},
				parties: {
					consignee: { heading: 'Consignee', lines: ['Rina Tailoring', '12 Jessore Road, Barasat 700124'] },
				},
				rows: simpleRows([{ item: 'Silk blouse piece', hsn: '5007', qty: '3 pc', value: '₹3,240.00' }]),
				totals: { totals: [{ label: 'Value of goods', value: '₹3,240.00' }] },
			};
		case 'packingSlip':
			return {
				...base,
				title: 'Packing slip',
				number: 'ST-2611-482190/P1',
				values: {
					parcelNo: 'ST-2611-482190/P1',
					orderNo: 'ST-2611-482190',
					date: TODAY,
					courier: 'Shiprocket · Delhivery',
					awb: '1490 2233 8821',
				},
				parties: { shipTo: { heading: 'Ship to', lines: BUYER } },
				rows: [
					line({
						cells: {
							index: '1',
							item: 'Peacock Blue Korvai Border Kanchipuram Saree',
							qty: '1',
							cameWith: 'Peacock Blue set, piece 1',
						},
						sku: 'ST-933',
					}),
					line({
						cells: {
							index: '2',
							item: 'Cotton petticoat · cream · M',
							qty: '1',
							cameWith: 'Free with piece 1',
						},
						sku: 'ST-PET-001',
					}),
					line({
						cells: {
							index: '3',
							item: 'Off White Korvai Border Arni Saree',
							qty: '1',
							cameWith: 'Peacock Blue set, piece 2',
						},
						sku: 'ST-1086',
					}),
					line({
						cells: { index: '4', item: 'Lavender Resham Bel Saree', qty: '1', cameWith: 'Its own line' },
						sku: 'ST-1096',
					}),
					line({
						cells: {
							index: '5',
							item: 'Saree cover bag',
							qty: '1',
							cameWith: 'Free with the Lavender saree',
						},
						sku: 'ST-BAG-001',
					}),
				],
				signatures: { packedBy: '' },
			};
		case 'stockOutNote':
			return {
				...base,
				title: 'Stock-out note',
				number: 'SN/26-27/000001',
				values: {
					noteNo: 'SN/26-27/000001',
					orderNo: 'ST-2612-257560',
					date: TODAY,
					takeFrom: 'Barasat warehouse',
					pieces: '3 pieces',
				},
				parties: { shipTo: { heading: 'Ship to', lines: BUYER } },
				rows: simpleRows([
					{ item: 'Maroon Handloom Tant Saree', qty: '1' },
					{ item: 'Teal Paithani Weave Saree', qty: '1' },
					{ item: 'Cream Kalamkari Print Saree', qty: '1' },
				]),
				signatures: { checkedPackedBy: '' },
			};
		case 'returnNote':
			return {
				...base,
				title: 'Return note',
				number: 'ST-2611-482207/R1',
				values: {
					returnNo: 'ST-2611-482207/R1',
					orderNo: 'ST-2611-482207',
					date: TODAY,
					reason: 'Colour not as expected',
					refund: '₹1,080.00 to the card it was paid with',
				},
				parties: { customer: { heading: 'Customer', lines: BUYER } },
				rows: simpleRows([
					{
						item: 'Silk blouse piece (piece 2 of the Wedding saree set)',
						qty: '1',
						condition: 'Unused, tags on',
					},
				]),
			};
		case 'purchaseOrder':
			return {
				...base,
				title: 'Purchase order',
				number: 'PO/26-27/000052',
				values: {
					poNo: 'PO/26-27/000052',
					date: TODAY,
					expectedBy: '5 Dec 2026',
					noteToSupplier: 'Please pack each saree in its own cover.',
				},
				parties: {
					supplier: { heading: 'To', lines: SUPPLIER },
					deliverTo: { heading: 'Deliver to', lines: [SELLER.name, SELLER.lines[0]!] },
				},
				rows: simpleRows([
					{
						item: 'Baluchari Silk Saree · maroon',
						supplierCode: 'BL-22',
						qty: '6 pc',
						rate: '₹6,200.00',
						gstRate: '5%',
						amount: '₹37,200.00',
					},
					{
						item: 'Swarnachari Saree · blue',
						supplierCode: 'SW-08',
						qty: '4 pc',
						rate: '₹8,400.00',
						gstRate: '5%',
						amount: '₹33,600.00',
					},
				]),
				totals: { totals: [{ label: 'Expected total (before GST)', value: '₹70,800.00' }] },
			};
		case 'purchaseEntry':
			return {
				...base,
				title: 'Goods receipt',
				number: 'PE/26-27/000037',
				values: {
					entryNo: 'PE/26-27/000037',
					billNo: 'BW/1182',
					billDate: '20 Nov 2026',
					receivedOn: TODAY,
					poNo: 'PO/26-27/000052',
				},
				parties: { supplier: { heading: 'From', lines: SUPPLIER } },
				rows: simpleRows([
					{
						item: 'Baluchari Silk Saree · maroon',
						hsn: '5007',
						ordered: '6',
						received: '5 (1 short)',
						rate: '₹6,200.00',
						taxable: '₹31,000.00',
						gstRate: '5%',
						amount: '₹32,550.00',
					},
					{
						item: 'Swarnachari Saree · blue',
						hsn: '5007',
						ordered: '4',
						received: '4',
						rate: '₹8,400.00',
						taxable: '₹33,600.00',
						gstRate: '5%',
						amount: '₹35,280.00',
					},
				]),
				totals: {
					totals: [
						{ label: 'Taxable value', value: '₹64,600.00' },
						{ label: 'GST', value: '₹3,230.00' },
						{ label: 'Total', value: '₹67,830.00' },
					],
				},
				signatures: { receivedBy: 'Store keeper' },
			};
		case 'purchaseReturnNote':
			return {
				...base,
				title: 'Purchase return note',
				number: 'PR/26-27/000003',
				values: {
					returnNo: 'PR/26-27/000003',
					date: TODAY,
					entryNo: 'PE/26-27/000037',
					billNo: 'BW/26-27/0412',
					billDate: '14 Nov 2026',
					reason: 'Weaving fault',
				},
				parties: { supplier: { heading: 'To', lines: SUPPLIER } },
				taxHeading: 'CGST + SGST',
				// As a sent return prints (numbering review N3): each line's HSN, taxable value, GST rate and tax, so the
				// supplier can make their credit note from it.
				rows: simpleRows([
					{
						item: 'Baluchari Silk Saree · maroon',
						hsn: '5007',
						qty: '2 pc',
						rate: '₹6,200.00',
						taxable: '₹12,400.00',
						gstRate: '5%',
						tax: '₹620.00',
						amount: '₹13,020.00',
					},
				]),
				totals: {
					totals: [
						{ label: 'Taxable value', value: '₹12,400.00' },
						{ label: 'CGST + SGST', value: '₹620.00' },
						{ label: 'Total', value: '₹13,020.00' },
					],
				},
			};
		case 'selfInvoice':
			return {
				...base,
				title: 'Self-invoice',
				number: 'SI/26-27/000006',
				values: {
					selfInvoiceNo: 'SI/26-27/000006',
					date: TODAY,
					placeOfSupply: 'West Bengal (19)',
					rcmNote: 'Tax payable on reverse charge: Yes. Bought from an unregistered supplier.',
				},
				parties: {
					supplier: {
						heading: 'Supplier (unregistered)',
						lines: ['Haripada Basak, weaver', 'Phulia, Nadia 741402'],
					},
				},
				taxHeading: 'CGST + SGST',
				rows: simpleRows([
					{
						item: 'Handloom tant saree',
						hsn: '5208',
						qty: '10 pc',
						rate: '₹950.00',
						taxable: '₹9,500.00',
						tax: '₹475.00',
					},
				]),
				totals: {
					totals: [
						{ label: 'Taxable value', value: '₹9,500.00' },
						{ label: 'CGST + SGST (reverse charge)', value: '₹475.00' },
						{ label: 'Total', value: '₹9,975.00' },
					],
				},
			};
		case 'paymentVoucher':
			return {
				...base,
				title: 'Payment voucher',
				number: 'PV/26-27/000021',
				values: {
					voucherNo: 'PV/26-27/000021',
					date: TODAY,
					against: 'SI/26-27/000006',
					billAmount: '₹9,690.00',
					tdsDeducted: '₹190.00 · s.393 Contractor, others (2%) on ₹9,500.00',
					amount: '₹9,500.00',
					method: 'Bank transfer',
					reference: 'NEFT 0098 1123',
					rcmTax: '₹475.00 paid by us under reverse charge',
				},
				parties: { payee: { heading: 'Paid to', lines: ['Haripada Basak, weaver', 'Phulia, Nadia 741402'] } },
			};
		case 'stockAdjustment':
			return {
				...base,
				title: 'Stock adjustment',
				number: 'SA/26-27/000008',
				values: { adjustmentNo: 'SA/26-27/000008', date: TODAY },
				rows: simpleRows([
					{
						item: 'Cotton petticoat · cream · M',
						before: '14',
						change: '−2',
						after: '12',
						reason: 'Damaged in the store',
					},
				]),
				signatures: { approvedBy: 'Owner' },
			};
		case 'stockCount':
			return {
				...base,
				title: 'Stock count sheet',
				number: 'SC/26-27/000002',
				values: { countNo: 'SC/26-27/000002', date: TODAY, area: 'Silk sarees, rack 3' },
				rows: simpleRows([
					{ item: 'Baluchari Silk Saree · maroon', expected: '9', counted: '9', difference: '0' },
					{ item: 'Swarnachari Saree · blue', expected: '6', counted: '5', difference: '−1' },
				]),
				signatures: { countedBy: 'Store keeper', checkedBy: 'Owner' },
			};
		case 'openingStock':
			return {
				...base,
				title: 'Opening stock',
				number: 'OS/26-27/000001',
				values: { openingNo: 'OS/26-27/000001', date: '1 Apr 2026' },
				rows: simpleRows([
					{
						item: 'Peacock Blue Korvai Border Kanchipuram Saree',
						qty: '3',
						cost: '₹24,000.00',
						value: '₹72,000.00',
					},
					{ item: 'Cotton petticoat · cream · M', qty: '14', cost: '₹310.00', value: '₹4,340.00' },
				]),
				totals: { totals: [{ label: 'Opening value', value: '₹76,340.00' }] },
				signatures: { preparedBy: 'Accounts' },
			};
		case 'revisionLetter':
			// Brief 26 SR2's example: Priya Test, revised by 8% from 1 December 2026.
			return revisionLetterData({
				seller: SELLER,
				employee: { name: 'Priya Test', code: 'EMP-0007', designation: 'Sales', department: 'Store' },
				locationName: 'Gariahat store',
				before: { basic: 13_500, da: 1_350, hra: 5_400, conveyance: 1_600, special: 5_701, other: 0 },
				version: {
					from: '2026-12-01',
					structure: { basic: 14_580, da: 1_458, hra: 5_832, conveyance: 1_600, special: 6_359, other: 0 },
					ctcYearINR: 388_800,
					acceptedAt: '2026-11-26T06:00:00.000Z',
				},
				ctcYearBeforeINR: 360_000,
			});
		case 'form16':
			// Revision 6, C6's example: Asha Basu, old regime, 2026-27, as the year-of-books test works it out.
			return form16Data({
				seller: SELLER,
				employee: { name: 'Asha Basu', code: 'EMP-0001', designation: 'Store manager', pan: 'ABCPB1234K' },
				employer: { pan: 'DBYPS6736R', tan: 'CALK12345E' },
				year: '2026-27',
				employed: { from: '2026-04-01', to: '2027-03-31' },
				working: {
					regime: 'old',
					salaryPaise: 180_000_000,
					hraExemptPaise: 39_000_000,
					standardDeductionPaise: 5_000_000,
					deductionsPaise: 42_500_000,
					s80cPaise: 15_000_000,
					healthPaise: 7_500_000,
					homeLoanPaise: 20_000_000,
					professionalTaxPaise: 240_000,
					taxablePaise: 93_260_000,
					slabTaxPaise: 9_902_000,
					rebatePaise: 0,
					surchargePaise: 0,
					marginalReliefPaise: 0,
					cessPaise: 396_080,
					taxPaise: 10_298_000,
				},
				previousSalaryPaise: 0,
				previousTdsPaise: 0,
				quarters: [
					{ from: '2026-04', to: '2026-06', paise: 2_574_600 },
					{ from: '2026-07', to: '2026-09', paise: 2_574_600 },
					{ from: '2026-10', to: '2026-12', paise: 2_574_500 },
					{ from: '2027-01', to: '2027-03', paise: 2_574_300 },
				],
			});
		case 'commissionStatement': {
			// The Salesman and commission brief's example (picture d2): Sourav Ghosh, May 2026.
			const sale = (
				over: Pick<CommissionStatementLine, 'saleDate' | 'invoiceNumber' | 'itemTitle' | 'taxableINR'> &
					Partial<CommissionStatementLine>,
			): CommissionStatementLine => ({
				kind: 'earned',
				orderNumber: 'ST-2605-000000',
				amountINR: 0,
				earnedINR: 0,
				ruleSetName: 'Madhyamgram: sales staff',
				ruleSetVersion: 1,
				trace: null,
				payDate: over.saleDate,
				cuts: [],
				takesBack: null,
				standing: 'paid',
				payrollMonth: null,
				...over,
			});
			const band = (n: number, percent: number, delayDays: number) => ({
				stepId: 'step-1',
				path: [],
				band: n,
				otherwise: false,
				result: 'percent' as const,
				percent,
				unitAmountINR: null,
				delayDays,
			});
			const otherwise = { ...band(1, 1, 0), band: null, otherwise: true, delayDays: null };
			return commissionStatementData({
				seller: SELLER,
				printedOn: '2026-05-24',
				statement: {
					month: '2026-05',
					employee: {
						id: 'emp_example',
						name: 'Sourav Ghosh',
						code: 'E002',
						designation: 'Salesman',
						locationId: 'loc_example',
						locationName: 'Madhyamgram shop',
						ruleSetName: 'Madhyamgram: sales staff',
					},
					figures: {
						earnedThisYearINR: 293.34,
						onHoldINR: 1914.29,
						dueINR: 2027.62,
						paidINR: 15.24,
						takenBackINR: 50.48,
					},
					rows: [
						sale({
							saleDate: '2026-02-02',
							invoiceNumber: 'TI/25-26/000381',
							itemTitle: 'Pure silk Jamdani saree',
							taxableINR: 59_047.62,
							amountINR: 1476.19,
							earnedINR: 1476.19,
							trace: band(3, 2.5, 90),
							payDate: '2026-05-03',
							standing: 'due',
							payrollMonth: '2026-05',
						}),
						sale({
							saleDate: '2026-03-03',
							invoiceNumber: 'TI/25-26/000455',
							itemTitle: 'Cotton saree',
							taxableINR: 2000,
							amountINR: 20,
							earnedINR: 20,
							trace: otherwise,
							payrollMonth: '2026-03',
						}),
						sale({
							saleDate: '2026-03-14',
							invoiceNumber: 'TI/25-26/000502',
							itemTitle: 'Jamdani saree',
							taxableINR: 28_571.43,
							amountINR: 571.43,
							earnedINR: 571.43,
							trace: band(2, 2, 60),
							payDate: '2026-05-13',
							standing: 'due',
							payrollMonth: '2026-05',
						}),
						sale({
							saleDate: '2026-03-20',
							invoiceNumber: 'TI/25-26/000517',
							itemTitle: 'Banarasi silk saree',
							taxableINR: 66_666.67,
							amountINR: 1666.67,
							earnedINR: 1666.67,
							trace: band(3, 2.5, 90),
							payDate: '2026-06-18',
							standing: 'onHold',
							payrollMonth: '2026-06',
						}),
						sale({
							saleDate: '2026-04-02',
							invoiceNumber: 'TI/26-27/000004',
							itemTitle: 'Cotton Kalamkari saree',
							taxableINR: 1523.81,
							amountINR: 15.24,
							earnedINR: 15.24,
							ruleSetVersion: 2,
							trace: otherwise,
							payrollMonth: '2026-04',
						}),
						sale({
							saleDate: '2026-04-05',
							invoiceNumber: 'TI/26-27/000009',
							itemTitle: 'Tant saree',
							taxableINR: 3047.62,
							earnedINR: 30.48,
							ruleSetVersion: 2,
							trace: otherwise,
							cuts: [
								{
									at: '2026-04-09T06:30:00.000Z',
									by: null,
									amountINR: 30.48,
									creditNoteId: null,
									creditNoteNumber: null,
									reason: 'return',
								},
							],
							standing: 'takenBack',
						}),
						sale({
							saleDate: '2026-04-10',
							invoiceNumber: 'TI/26-27/000015',
							itemTitle: 'Silk saree',
							taxableINR: 12_380.95,
							amountINR: 247.62,
							earnedINR: 247.62,
							ruleSetVersion: 2,
							trace: band(2, 2, 60),
							payDate: '2026-06-09',
							standing: 'onHold',
							payrollMonth: '2026-06',
						}),
						sale({
							kind: 'takeBack',
							saleDate: '2026-03-03',
							invoiceNumber: 'TI/25-26/000455',
							itemTitle: 'Cotton saree',
							taxableINR: -2000,
							amountINR: -20,
							payDate: '2026-05-02',
							takesBack: {
								entryId: 'cme_example',
								creditNoteId: null,
								creditNoteNumber: 'CN/26-27/000012',
								reason: 'return',
								paidMonth: '2026-03',
							},
							standing: 'takenBack',
							payrollMonth: '2026-05',
						}),
					],
				},
			});
		}
		case 'payslip':
			// Brief 25 PS2's example: Priya Sen, November 2026.
			return payslipData({
				seller: SELLER,
				month: '2026-11',
				year: '2026-27',
				daysInMonth: 30,
				paidOn: '2026-11-30',
				rulesFrom: '2026-04-01',
				// 0.5% each of ₹8,700 PF wages: admin charges and EDLI.
				pfChargesPaise: 87_00,
				locationName: 'Barasat warehouse',
				stateName: 'West Bengal',
				employee: {
					code: 'EMP-0007',
					designation: 'Packer',
					department: 'Dispatch',
					joinedOn: '2025-06-04',
					leftOn: null,
					pan: 'ABCPS1234K',
					uan: '101234567890',
					esiNumber: '3112345678',
					bankAccount: '50100123454821',
					ifsc: 'HDFC0000123',
					dateOfBirth: null,
					structure: { basic: 7_200, da: 900, hra: 3_600, conveyance: 1_600, special: 4_700, other: 0 },
				},
				earlier: [],
				row: {
					employeeId: 'emp_example',
					name: 'Priya Sen',
					locationId: 'loc_example',
					stateCode: '19',
					paidDays: 29,
					grossPaise: 1_740_000,
					pfWagesPaise: 870_000,
					pfEmployeePaise: 104_400,
					pfEmployerPaise: 104_400,
					epsPaise: 72_500,
					esiEmployeePaise: 13_100,
					esiEmployerPaise: 56_600,
					ptPaise: 13_000,
					tdsPaise: 0,
					advancePaise: 100_000,
					netPaise: 1_509_500,
					lwfEmployeePaise: 0,
					lwfEmployerPaise: 0,
					gratuityPaise: 41_800,
					headsPaise: {
						basic: 696_000,
						da: 87_000,
						hra: 348_000,
						conveyance: 154_667,
						special: 454_333,
						other: 0,
					},
					payslipNo: 'PS/26-27/000124',
					tax: {
						regime: 'new',
						yearSalaryPaise: 21_540_000,
						deductionsPaise: 7_500_000,
						taxablePaise: 14_040_000,
						yearTaxPaise: 0,
						deductedBeforePaise: 0,
						monthsLeft: 5,
					},
				},
			});
		case 'journal':
			return {
				...base,
				title: 'Journal voucher',
				number: 'JV/26-27/000012',
				values: {
					voucherNo: 'JV/26-27/000012',
					date: '30 Nov 2026',
					narration: 'Free items given with sales in November, at cost, booked as promotion.',
				},
				rows: [
					line({ cells: { account: 'Promotion expense', debit: '₹4,120.00', credit: '' } }),
					line({ cells: { account: 'Purchases (free items given)', debit: '', credit: '₹4,120.00' } }),
				],
				signatures: { preparedBy: 'Accounts', approvedBy: 'Owner' },
			};
		// §9: a statement previews with the real statement (the reports module's printer), never an example.
		case 'profitAndLoss':
		case 'balanceSheet':
		case 'plByLocation':
			return { ...base, title: 'Statement', number: '' };
	}
}
