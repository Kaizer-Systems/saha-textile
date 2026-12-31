import type { PlaceKind } from '../../locations/place.decorator';

/** The kinds of record a once-only save adds that belong to the whole company, a customer, the shop or another record. */
type OtherKind =
	| 'blogPost'
	| 'business'
	| 'businessAddress'
	| 'businessReceipt'
	| 'cashCount'
	| 'cashSheetMove'
	| 'commissionException'
	| 'commissionRuleSet'
	| 'contactMessage'
	| 'customer'
	| 'customerAddress'
	| 'disputeRecovery'
	| 'documentFormat'
	| 'documentSignature'
	| 'giftCard'
	| 'giftCardDesign'
	| 'giftCardOccasion'
	| 'imageProfile'
	| 'insightBoard'
	| 'insightChart'
	| 'insightNote'
	| 'leaveRequest'
	| 'location'
	| 'mailMessage'
	| 'mediaFolder'
	| 'mediaZip'
	| 'openOrderLines'
	| 'orderComment'
	| 'orderParcel'
	| 'orderPayment'
	| 'pageBlock'
	| 'pageLayout'
	| 'paymentMethod'
	| 'penaltyCorrection'
	| 'pettyExpense'
	| 'pettyRefill'
	| 'product'
	| 'productDraft'
	| 'productQuestion'
	| 'purchaseReturnSettlement'
	| 'recurringEntry'
	| 'review'
	| 'salaryRevision'
	| 'salaryTemplate'
	| 'savedReply'
	| 'shippingException'
	| 'shippingRuleSet'
	| 'shopEvent'
	| 'storeLocation'
	| 'supplier'
	| 'supplierPayment'
	| 'transferClaimPayment'
	| 'voucherDraft';

/**
 * What a once-only save adds: the route names it (`@AddsOnce('supplier', …)`) and so does the step that adds it
 * (`addingOnce(…, 'supplier', …)`). A record that belongs to a location goes by its name in `PLACE_KINDS`, so its second
 * answer is judged by the record's own location.
 */
export type OnceKind = PlaceKind | OtherKind;
