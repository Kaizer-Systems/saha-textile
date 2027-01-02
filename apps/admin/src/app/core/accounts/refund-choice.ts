import type {
	BuyerAskedHow,
	BuyerAskedWrite,
	OrderPayment,
	RefundPaidFrom,
	RefundWay,
	RefundWayHow,
	RefundWayPlan,
} from '@saha-textile/contracts';

type Translate = (key: string, params?: Record<string, unknown>) => string;

/**
 * Owner, 7 Dec 2026 (brief "Locations, refunds and money from abroad" §4): a rupee refund goes back the way it was paid
 * by default; to the buyer's shop wallet only when the buyer asked, with how they asked and their words. These helpers
 * serve the same choice in Cancel and refund, Start a return and a credit note's Refund now.
 */

/** How a buyer can ask, in the order the select lists them. */
export const BUYER_ASKED_HOWS: readonly BuyerAskedHow[] = ['whatsapp', 'email', 'phone', 'in_store'];

/** The buyer's request as typed: null until both "How the buyer asked" and "Their words" are filled. */
export function buyerAskedWrite(how: BuyerAskedHow | '', words: string): BuyerAskedWrite | null {
	const said = words.trim();
	return how && said ? { how, words: said } : null;
}

/** Money that goes back to the wallet whatever is chosen: a PayPal payment, or the wallet's own share (29 Nov). */
export const walletBound = (payment: Pick<OrderPayment, 'method' | 'gateway'>): boolean =>
	payment.method === 'wallet' || (payment.method === 'gateway' && payment.gateway?.id === 'paypal');

/**
 * Money that comes back to the gift card balance whatever is chosen: a gift card payment's share, as new lots on the cards
 * it was drawn from (brief "Gift cards" A3, 7 Dec 2026). It is never paid by hand, never by the gateway.
 */
export const giftCardBound = (payment: Pick<OrderPayment, 'method'>): boolean => payment.method === 'giftCard';

/** A payment whose way back staff choose: not a gift card's, PayPal's or the wallet's own share. */
export const rupeeChosen = (payment: Pick<OrderPayment, 'method' | 'gateway'>): boolean =>
	!giftCardBound(payment) && !walletBound(payment);

/** A rupee payment as the first choice names it: its method, its gateway and the reference it was taken with. */
export function paidFromOf(
	payment: Pick<OrderPayment, 'method' | 'gateway' | 'reference' | 'receiptNumber'>,
): RefundPaidFrom {
	return {
		method: payment.method,
		gateway: payment.gateway?.id ?? null,
		reference: payment.gateway?.reference ?? payment.reference ?? payment.receiptNumber,
	};
}

/**
 * The first choice, as drawn: "Back to the online payment it was paid from (INR gateway, ref 113000123)" from the first
 * payment's method and each payment's gateway and reference; without either, "Back to the … it was paid from".
 */
export function originalChoice(paid: readonly RefundPaidFrom[], t: Translate): string {
	const method = t(`rf_from_${paid[0]?.method ?? 'gateway'}`);
	const details = paid
		.map((p) =>
			[p.gateway ? t(`ord_gateway_${p.gateway}`) : '', p.reference ? t('rf_from_ref', { ref: p.reference }) : '']
				.filter(Boolean)
				.join(', '),
		)
		.filter(Boolean)
		.join('; ');
	return details ? t('rf_choose_original', { method, details }) : t('rf_choose_original_plain', { method });
}

/**
 * Brief "Refunds, fees and draft entries" §1 (owner, 16 Dec 2026; R1–R4 approved 18 Dec): each rupee payment goes back its
 * own way for its own share. An online payment through its gateway, a card machine payment on its machine, UPI straight
 * to our account as UPI from our bank, cash in cash, a bank transfer by bank transfer. A gateway payment without the
 * gateway's reference can't go back through it, so it goes by bank transfer.
 */
export type OwnWay = Exclude<RefundWayHow, 'wallet'>;

export function ownWayOf(payment: Pick<OrderPayment, 'method' | 'gateway'>): OwnWay {
	if (payment.method === 'gateway') return payment.gateway?.reference ? 'gateway' : 'bank_transfer';
	if (payment.method === 'card') return 'card_machine';
	if (payment.method === 'upi') return 'upi';
	if (payment.method === 'cash' || payment.method === 'cashOnDelivery') return 'cash';
	return 'bank_transfer';
}

/**
 * The choices under "Change", in the approved order (R3): its own way, then by bank transfer, then in cash, then the
 * buyer's shop wallet if the buyer asked (R4, only for an order with a customer account). Cash and bank transfer, being by
 * hand, are the only ways that can pay out more than a payment's own share.
 */
export function wayChoices(own: OwnWay, walletAskable: boolean): RefundWayHow[] {
	const ways = [...new Set<RefundWayHow>([own, 'bank_transfer', 'cash'])];
	return walletAskable ? [...ways, 'wallet'] : ways;
}

/** What one rupee row's cell holds: whether "Change" was opened, the way picked and what it asks for. */
export interface RefundRowChoice {
	open: boolean;
	how: RefundWayHow;
	/** Empty: the first ledger of the kind the way pays from. */
	ledgerId: string;
	reference: string;
	askedHow: BuyerAskedHow | '';
	askedWords: string;
}

/** A row as it opens: its own way, nothing typed. */
export const ownChoice = (own: OwnWay): RefundRowChoice => ({
	open: false,
	how: own,
	ledgerId: '',
	reference: '',
	askedHow: '',
	askedWords: '',
});

/** The ways paid by hand from one of our cash or bank ledgers. */
export const paidByHand = (how: RefundWayHow): how is 'upi' | 'bank_transfer' | 'cash' =>
	how === 'upi' || how === 'bank_transfer' || how === 'cash';

/**
 * The ledger a way pays from: the one picked, else the first of its kind (cash for cash, a bank for the others). One that
 * is not among those the person may pay from (another's cash box, on a refund somebody else started) counts as not picked.
 */
export function ledgerOf(
	choice: Pick<RefundRowChoice, 'how' | 'ledgerId'>,
	ledgers: { cash: readonly { id: string }[]; bank: readonly { id: string }[] },
): string {
	const from = choice.how === 'cash' ? ledgers.cash : ledgers.bank;
	return (from.find(({ id }) => id === choice.ledgerId) ?? from[0])?.id ?? '';
}

/**
 * The instruction a row sends, or null while it is not ready: a card machine refund needs the machine's refund reference
 * (R2), money paid by hand its ledger and a reference of 4 or more characters, the wallet how the buyer asked and their
 * words.
 */
export function wayWrite(
	choice: RefundRowChoice,
	ledgers: { cash: readonly { id: string }[]; bank: readonly { id: string }[] },
): RefundWay | null {
	const reference = choice.reference.trim();
	if (choice.how === 'gateway') return { how: 'gateway' };
	if (choice.how === 'wallet') {
		const asked = buyerAskedWrite(choice.askedHow, choice.askedWords);
		return asked ? { how: 'wallet', buyerAsked: asked } : null;
	}
	if (reference.length < 4) return null;
	if (choice.how === 'card_machine') return { how: 'card_machine', reference };
	const ledgerId = ledgerOf(choice, ledgers);
	return ledgerId ? { how: choice.how, ledgerId, reference } : null;
}

/**
 * Start a return (the same table, 19 Dec 2026): nothing is paid yet, so a row keeps only the way picked (its own, a bank
 * transfer, cash or the wallet); the ledger and the reference are typed at the credit note's Refund now.
 */
export function wayPlan(paymentId: string, own: OwnWay, choice: Pick<RefundRowChoice, 'how'>): RefundWayPlan {
	const how = choice.how === own ? 'own' : choice.how;
	return { paymentId, how: how === 'bank_transfer' || how === 'cash' || how === 'wallet' ? how : 'own' };
}

/** An instruction already sent, as the row's choice: a refund that did not finish opens as it was asked for. */
export function choiceFromWay(own: OwnWay, way: RefundWay): RefundRowChoice {
	return {
		...ownChoice(own),
		open: way.how !== own,
		how: way.how,
		ledgerId: 'ledgerId' in way ? way.ledgerId : '',
		reference: 'reference' in way ? way.reference : '',
		askedHow: way.how === 'wallet' ? (way.buyerAsked?.how ?? '') : '',
		askedWords: way.how === 'wallet' ? (way.buyerAsked?.words ?? '') : '',
	};
}

/** A plan picked at Start a return, as the row's choice at Refund now (the wallet's request comes with it). */
export function choiceFromPlan(
	own: OwnWay,
	plan: RefundWayPlan['how'] | undefined,
	asked: Pick<BuyerAskedWrite, 'how' | 'words'> | null,
): RefundRowChoice {
	if (!plan || plan === 'own' || plan === own) return ownChoice(own);
	return {
		...ownChoice(own),
		open: true,
		how: plan,
		askedHow: plan === 'wallet' ? (asked?.how ?? '') : '',
		askedWords: plan === 'wallet' ? (asked?.words ?? '') : '',
	};
}
