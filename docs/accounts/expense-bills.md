---
title: Expense bills
description: Bills from registered suppliers for services and expenses (rent, software, fees) booked with their GST credit, paid by payment voucher, and counted in supplier statements, rule 37, GSTR-2B and GSTR-6.
status: implemented
audience: [backend, frontend, operator]
last_verified: '2027-01-02'
search_keywords: credit note debit note fixed asset equipment laptop advance recharge prepaid expenses used this month set against advance Shiprocket MSG91 expense bill service bill rent software CA fees courier SAC reverse charge registered supplier goods transporter GTA advocate import of services supplier abroad foreign currency USD exchange rate input tax credit ITC blocked 17(5) composition reverse charge self-invoice payment voucher supplier statement rule 37 180 days GSTR-2B IMS GSTR-6 ISD
source_of_truth:
    - packages/contracts/src/expense-bills.ts
    - packages/core-domain/src/ledger/expense-bills.ts
    - packages/core-domain/src/gst/gst-schemes.ts
    - apps/api/src/expense-bills/expense-bills.ts
    - apps/api/src/expense-bills/supplier-prepayments.ts
    - apps/api/src/self-invoices/reverse-charge-tax-day.ts
    - apps/admin/src/app/features/purchasing/expense-bill
---

# Expense bills

Purchases › Expense bills (`/expense-bills`) books a registered supplier's bill for something that isn't stock: shop
rent from a registered landlord, software, the CA's fees, courier charges. Purchase entries take only stock items, and a
journal typed by hand can't touch the input GST ledgers, so these bills are a document of their own.

## The bill

| Field                | What it holds                                                                                                                                                                                 |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Supplier             | Any supplier. One without a GSTIN can't charge GST: a line with a rate is refused (`use_self_invoice`), and the form points to a self-invoice for tax the business pays under reverse charge. |
| Bill number and date | The supplier's own; a bill dated after today can't be posted.                                                                                                                                 |
| Billed to            | A location, and through it the GSTIN whose credit this is (`GET /admin/expense-bills/form` lists active locations with their GSTIN and whether it is on composition).                         |
| Lines (1 to 50)      | Expense ledger (an active expense ledger open to postings), what, SAC (4, 6 or 8 digits or empty), taxable value, GST rate, and credit: Claim or Blocked under s.17(5) with its clause.       |

A new line starts with no GST rate. Once its SAC and taxable value are typed, the form fills the rate `RS-HSN-RATES`
gives that SAC on the bill's date (`GET /admin/accounts/gst/hsn-rates?on=`); a SAC the rule set does not list stays
blank, and the bill can't be saved until a rate is picked. The purchase entry form does the same for a new line from
the item's HSN at its price. No default rate is kept in the admin. The API refuses a rate `RS-GST` doesn't put in force
on the bill's date (`gst_rate_not_in_force`, naming the rates that work). Amounts are typed to two decimals at most.

The tax is worked out as typed and again by the API: CGST and SGST when the supplier's GSTIN is in the billed
location's State, IGST otherwise. Blocked tax joins its line's expense. Claiming credit needs a location billing under
a GSTIN (`expense_bill_no_gstin`) that isn't on composition (`expense_bill_composition_no_credit`); on composition the
form marks every line Blocked. The bill keeps the supplier's name and GSTIN as they were.

## Draft, post, cancel

- **Save draft** (`POST /admin/expense-bills`, `PUT /admin/expense-bills/:id` with the version read;
  `expense_bill.create`). Only a draft can change (`expense_bill_not_draft`); two people saving the same draft get
  `expense_bill_changed`. The supplier's bill (or their debit note, a bill against a posted one) is held in the one
  register of supplier papers from the draft's save to its cancel, so the same paper cannot also stand as another
  expense bill, a purchase entry or a petty cash bill (`bill_seen_before`, naming that document); a supplier's credit
  note recorded on a bill is held the same way until it is undone ([Purchases and stock](../admin/purchases-and-stock.md#one-register-of-supplier-papers)).
  A bill whose total, in rupees, is more than the books hold on one entry is refused (`expense_bill_too_large`). The list, a bill, the form's choices, its payment vouchers and its files are read with
  `accounts.index` or `expense_bill.create`.
- **Post** (`POST /admin/expense-bills/:id/post`, `accounts.post`) gives it the next number of the EB series
  (`EB/26-27/000001`, Settings › Document numbers) and posts one voucher on the bill's day: each expense debited (with
  its blocked tax), claimable input CGST and SGST or IGST debited at the billed location, the supplier (Sundry
  creditors) credited the total. The number's year is the books year of the bill's date. A bill whose month is shut is
  refused with the first open day, and posts there when that day is sent back as `bookOn`
  ([A late document](./general-ledger.md#a-late-document)).
- **Cancel** (`POST /admin/expense-bills/:id/cancel` with a reason, `accounts.post`): a draft is cancelled as it
  stands; a posted bill by posting the opposite of its voucher on the day it is cancelled, as a voided purchase entry
  is. The number is kept and never reused. A bill with payments can't be cancelled (`expense_bill_paid`): cancel its
  payment vouchers first. When a GSTR-3B already claimed the bill's credit, the question names the return and the tax
  the next one gives back ([What a return claimed on each bill](./gst-returns.md#what-a-return-claimed-on-each-bill)). A
  bill whose credit was written off as time-barred takes that write-off back with it.

The list's filters (supplier, status, from and to), a draft's edit with its version, and the reason for a cancel (3 to 300
characters) are the shared contracts `ExpenseBillListQuery`, `ExpenseBillEditRequest` and `ExpenseBillCancelRequest`.

## A bill on which we pay the GST

On some services the buyer pays the GST, not the supplier. Which ones, from whom and at what rate is the reverse-charge
list (`RS-RCM`, by the bill's date; [The reverse-charge list](./self-invoices.md#the-reverse-charge-list)): shop rent
only from a landlord without a GSTIN; goods transport, an advocate's fees and a few others from any supplier.

- **The form asks.** A line with no GST on it, whose SAC or expense ledger is on the list for this supplier, asks
  **Reverse charge?** The person picks the rule it falls under, or says why it falls under none. For a supplier with a
  GSTIN the question comes when the line's rate is 0%, and only for the rules that cover any supplier. A draft can wait
  without the answer; posting can't (`expense_bill_reverse_charge_ask`).
- **The figures.** The line takes the rule's rate. The bill is marked `reverseCharge`, and its total, which is what the
  supplier is owed, leaves the tax out.
- **Posting** debits the expense with the taxable value (and blocked tax), debits Input GST (reverse charge) with the
  claimable tax, credits GST payable on reverse charge with all of it, and credits the supplier the bill. It makes the
  self-invoice in the same transaction ([Made by a bill under reverse charge](./self-invoices.md#made-by-a-bill-under-reverse-charge)).
- **One rule, one bill.** A bill under two rules is refused (`expense_bill_reverse_charge_two_rules`), and so is one that
  also has a line on which the supplier charged GST (`expense_bill_reverse_charge_mixed`): enter two bills.
- **Paying it** issues a payment voucher that states the reverse-charge tax.
- **In the returns** the tax is in GSTR-3B 3.1(d) and 4(A)(3) through the self-invoice, once. The bill's line in the
  supplier's GSTR-2B claims nothing ([GSTR-2B](./gst-returns.md#a-bill-under-reverse-charge-in-2b)), and rule 37 leaves
  the bill out, because the supplier was never owed the tax.
- **Cancelling it** cancels its self-invoice, and is refused once the return holding the tax is filed
  (`expense_bill_self_invoice_filed`).

## A bill from a supplier outside India

A supplier whose Where they are is outside India (Purchases › Suppliers) has no GSTIN or State; it is saved with GST's
code for places outside India (`96`) and the currency it bills in. Its bills are an import of services, so the GST is
ours to pay under reverse charge, always IGST:

- **Currency and rate.** The bill is in the supplier's currency (`currency`) at a rate in rupees per unit (`rateINR`),
  the bill date's rate from Settings › Currencies filled in (`GET /admin/expense-bills/form` gives `currencies`) and
  changeable to the rate charged. Each line's `foreignAmount` becomes its taxable value in rupees on the server, to
  the paisa; `foreignTotal` keeps the bill as billed. A supplier in India bills in rupees only
  (`expense_bill_rupees_in_india`), and any other currency needs a rate (`expense_bill_rate_needed`).
- **Reverse charge.** The bill is marked `reverseCharge` and inter-State. The supplier is owed the taxable value only;
  posting debits each expense, input tax under reverse charge (claimable lines) and credits tax payable under reverse
  charge (all of it, blocked tax joining the expense's cost) and the supplier.
- **The self-invoice.** Posting also issues the self-invoice for the reverse charge (SI number, the bill's day), an
  import of services on the bill's own voucher (`importOfServices`, `expenseBillId`), under the reverse-charge list's entry
  for it on the bill's day, with one line for each service code and rate
  ([Made by a bill from abroad](./self-invoices.md#made-by-a-bill-from-abroad)). GSTR-3B counts it in 3.1(d) and
  claims it in 4(A)(2). It is paid and cancelled through its bill (`self_invoice_from_bill`), and the supplier's
  statement shows the bill, not the self-invoice. Cancelling the bill cancels its self-invoice.
- **Paying it.** By a company credit card (Accounts › Banks, kind Credit card) or a bank transfer abroad: the payment
  names how much of the bill it pays in its currency (`foreignAmount`) and the rupees charged (`amountINR`). The
  supplier is settled at the bill's rate, the card or bank credited what it charged, and the difference posted to
  Exchange gain or loss; the voucher keeps the currency, amount and rate charged (`foreign`), the gain or loss
  (`exchangeINR`) and Form 15CA's acknowledgement or the 15CB certificate, or that neither was needed (`remittance`).
  Every payment to a supplier abroad records one of the three (`remittanceAnswered`), whatever currency the bill is in;
  with none it is refused (`expense_bill_remittance_needed`). The pay pop-up asks by the supplier's country: the bill's
  read says whether its supplier is outside India (`supplierAbroad`, read from the supplier's record and never kept on
  the bill), and Confirm waits for one of the three. TDS under s.195 is not deducted: a payment in the bill's currency that carries
  TDS is refused (`expense_bill_tds_abroad_waits`), and so is one in rupees (`tds_supplier_abroad`).

## Paying

Record payment on a posted bill (`POST /admin/expense-bills/:id/pay`, `purchase.payment`) pays it in part or in full
with the same fields as a self-invoice's payment and issues its paper with it, all or nothing: Sundry
creditors debited, the bank (or cash) credited at the bill's location. Cash above the day's limit for one person asks
for an exception or "paid anyway" first, and so does an advance in cash
([Cash paid to one person](./cash.md#cash-paid-to-one-person)). **Paid on** is a day from the books' start to today
([The days a person gives the books](./general-ledger.md#the-days-a-person-gives-the-books)); one before the bill's own day is an advance until then
([A bill paid before its day](#a-bill-paid-before-its-day)). A payment dated in a month shut for its part of the books is
refused with the first open day; the pop-up asks "Book it on _day_?" with the reason and sends it again with `bookOn`,
and the paper keeps the day it was paid ([A late document](./general-ledger.md#a-late-document)). A bill of a micro or small supplier shows the last day the law gives to pay
it ([Paying small suppliers in time](../admin/purchases-and-stock.md#paying-small-suppliers-in-time)). The pop-up reads the banks to pay from and the
TDS sections with `purchase.payment` alone, and so does **Record payment** on a supplier's page: a person who holds
neither `accounts.index` nor `expense_bill.create` is given the posted bills with something still owed, at the locations
they work at, and no other expense bill. A ticked **Deduct TDS** holds the payment until its TDS is known
([Deducting TDS on a payment](./tds.md#deducting-tds-on-a-payment)). The paper is a **Supplier payment** (`SP/…`,
counted for the whole company) for a bill from India, and a **Payment voucher** (`PV/…`, counted by the bill
location's GST registration) for a bill under reverse charge (`MONEY_PAPERS` in
`packages/core-domain/src/orders/numbering.ts`); both are kept as payment vouchers (`paper` says which). The paper is made out to the supplier's legal name and address of the moment it is made ([The paper's print](./self-invoices.md#the-papers-print)). The bill keeps `paidINR` and its vouchers
(`GET /admin/expense-bills/:id/payment-vouchers`). Cancelling such a voucher in Accounts › Payment vouchers reverses its
posting and the bill is owed all it settled again: the money that left, the TDS kept, and for a bill abroad the exchange
difference (`voucherSettledINR`). Those vouchers sit under the "Supplier bills" chip.

### A bill paid before its day

A supplier is owed for a bill from the day its entry stands in the books: the day the goods were received for a purchase
entry, the bill's day for an expense bill, or the first open day when that month was shut. Money that left before that
day is an advance until then, so one payment has two entries (`billPaymentLines` in
`apps/api/src/ledger/paid-before-bill.ts`, for purchase entries and expense bills alike):

| Day                  | Entry                                                                    | Example: ₹20,000 paid on 28 March, a bill of ₹42,000 with goods on 3 April |
| -------------------- | ------------------------------------------------------------------------ | -------------------------------------------------------------------------- |
| The day it left      | Advances to suppliers debited; the bank or cash and TDS payable credited | 28 March: advance ₹20,000, nothing owed                                    |
| The bill's entry day | Suppliers debited, Advances to suppliers credited                        | 3 April: advance nil, ₹22,000 owed                                         |

- The payment itself is one: one paper, one row on the bill, and TDS worked out on the day it was paid as for any other.
- The second entry is kept under the first one's key with `:then` (`PostingRequest.then`). It is posted in the same
  transaction, never dated before the first, and goes to the first open day by itself when its month is shut. Reversing the
  payment or cancelling its voucher turns both round, and what holds either (a matched bank line, a closed cash sheet) holds
  the undo.
- For a bill from abroad the exchange difference is booked with the second entry, on the day the supplier is owed.
- A self-invoice takes no payment before the supply (`paid_before_received`): money paid ahead of one is entered with **Pay
  in advance** on the supplier's page.
- The advance held on the supplier's page counts only money paid with **Pay in advance**, not a payment already put on a bill.

## Paying before the bill

A supplier's form says how a recharge paid before their bills is billed (`rechargeStyle`):

| Choice                                                   | Example    | In the books                                                                                                                                                                                                                                                                                                                         |
| -------------------------------------------------------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Held as an advance; their monthly bill is set against it | Shiprocket | **Pay in advance** on the supplier page issues a supplier payment (`SP/…`): Advances to suppliers debited, the bank credited. The bill's Pay pop-up first offers **Set against the advance** to someone with `accounts.edit`: Sundry creditors debited, Advances to suppliers credited, and the bill's `paidINR` and `setOffs` grow. |
| They bill at each recharge; we use it up monthly         | MSG91      | The recharge bill's line goes to **Prepaid expenses** (offered on every line, chosen by itself for such a supplier). **Used this month** moves the amount used, from their usage report, to the expense ledger set on the supplier.                                                                                                  |

`GET /admin/suppliers/:id/prepayments` gives the advance held (advance vouchers less set-offs, never below nothing),
the set-offs, what is still prepaid (the supplier's posted lines on Prepaid expenses less its uses) and each use.
`POST /admin/suppliers/:id/advances`, `POST /admin/expense-bills/:id/set-off` and
`POST /admin/suppliers/:id/prepaid-use` post them (`accounts.edit`), each refused in a locked month and written to the
edit log. An advance's payment voucher can be cancelled only while nothing of it was set against a bill
(`payment_voucher_advance_used`).

**One use at a time.** Every step that uses a supplier's money paid ahead (a bill set against the advance, **Used this
month**, an advance cancelled, a recharge bill cancelled or credited) first takes the supplier's record for its own
transaction (`SupplierRepository.claimPrepayments`) and only then reads what is held. Two at the same moment are taken
one after the other, so the same money is never used twice: the second is refused with `expense_bill_advance_short`,
`supplier_prepaid_short`, `payment_voucher_advance_used` or `expense_bill_prepaid_used`.

**One form, one payment.** **Pay in advance** and **Used this month** send the key their pop-up made when it opened
(`requestKey`). A double press, or a retry after an answer that never came, is answered with the first one's result; the
same key with other details is refused, naming what is already booked (`supplier_advance_already_booked`, `supplier_prepaid_already_used`). A new bill, a credit note and a set-off are added once in the same way ([Saves that add something once](../backend/adds-once.md)).

**Undoing one of them.** The bill's page lists each amount set against the advance under **Payment vouchers**, and the
supplier's page each use of a recharge, with **Undo** beside it (`accounts.edit`, a reason asked):

| What      | Route                                                                   | What follows in the same transaction                                                                                                                                                                                                  |
| --------- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A set-off | `POST /admin/expense-bills/:id/set-offs/:entryId/undo` (bill's version) | Its entry is turned round, the bill's `paidINR` and `setOffs` go down, and the day a reverse-charge bill's tax counts on follows, until its return is filed. The advance holds the amount again, worked out from the bills' set-offs. |
| A use     | `POST /admin/suppliers/:id/prepaid-use/:useId/undo`                     | Its entry is turned round and the use leaves the supplier, so the recharge is prepaid again.                                                                                                                                          |

A set-off between the supplier's two accounts, when it also buys from the shop, shows among the bill's payments with its JV
number. It is undone on the business's page ([Set-off](../admin/businesses-and-zones.md#set-off)), and the bill can't be
cancelled before that (`expense_bill_set_off`).

The voucher's own page refuses to reverse either entry (`voucher_posted_by_document`) and says where its undo is. Pressed
twice, the entry is turned round once.

Advances to suppliers, Prepaid expenses and TDS receivable come with the shared chart's
version 10 (Loans and advances); books on an earlier version make them at first use.

## Their credit and debit notes

**Record their credit note** on a posted bill (`POST /admin/expense-bills/:id/credit-notes`)
takes their note's number and date and how much of each line it takes off, never more than is left of a line. Its
voucher is the bill's own posting for those lines the other way round: the expense (and any blocked tax in it) and the
input tax go down at the billed location, and Sundry creditors is debited. The bill keeps the note in `creditNotes`,
and `creditedINR` lowers what is owed everywhere (the supplier page, unpaid bills, Pay). On a paid bill the supplier
then owes us. A bill with a credit note can't be cancelled. A credit note on a recharge line, or cancelling a recharge bill, is refused when it would take back more of Prepaid expenses than the supplier's uses leave (`expense_bill_prepaid_used`); what is still prepaid counts their credit notes. GSTR-3B takes the credit back through 2B's credit note row.

A posted bill booked late says so under its title: the day its entry is dated when its own month was shut, and the month its input tax is in the books from when its month's return was already filed; a GSTR-3B claims it once a GSTR-2B shows the bill (`ExpenseBillRead.booked`, read from the bill's vouchers each time and never stored).

**Undo** beside a credit note (`POST /admin/expense-bills/:id/credit-notes/:noteId/undo`, `accounts.edit`, over the bill's version) is for a note recorded wrongly. Its entry is turned round and the note moves from `creditNotes` to `creditNotesUndone` with its mark, so nothing that reads the bill's notes counts it: what is owed, the 2B match, the returns, prepaid use. It is refused once the note's month's GST return is filed (`undo_gst_filed`): the supplier's next note or bill corrects it.

**Record their debit note** opens a new expense bill linked to the first (`againstBillId`, a posted bill of the same
supplier): their extra charge is a further bill with its own number and date. Stock bills keep their own purchase
returns and debit notes.

## Equipment on a bill

A line can be a **fixed asset** instead of an expense: its kind (Accounts › Fixed assets' categories), the day it
was put to use and where it is used. The line is booked to its kind's ledger under Fixed assets (made the first time
it is needed). Posting the bill adds each such line to the register at its cost (the taxable value, with the tax when
its credit is blocked) with its kind's Schedule II life, tax rate and a 5% residual, its purchase already in the books
through the bill; the bill keeps the tags (`assets`). The bill, its voucher and its assets are saved in one step, and
each line is judged before it: a line the register can't take (no amount, `expense_bill_asset_no_cost`) leaves the bill
a draft with nothing posted. An asset takes its line's words as its name and the bill's number and supplier as its
reference. Cancelling the bill takes an untouched asset out of the register
with it. Once an asset has depreciation on it or is sold, the bill stays and the refusal names the asset; its own page
corrects it ([An asset entered by mistake](./fixed-assets.md#an-asset-entered-by-mistake)).

## The bill's files

A saved bill keeps the supplier's files beside it: their bill, a scan, the remittance papers. **Add a file** picks
from the media library or this computer, up to 20, and × takes one off (`GET` and `POST /admin/expense-bills/:id/attachments`
with the whole new list and the bill's version, `expense_bill.create`); each opens in a new tab and is never printed. A self-invoice keeps its
files the same way (`/admin/accounts/self-invoices/:id/attachments`). Paying a bill from abroad can keep the CA's
Form 15CB certificate as a file with the payment's remittance record (`form15cbMediaId`).

A posted bill from a supplier marked **Delivers our parcels** shows **Parcels on this bill**, where the bill is linked to our parcels ([Delivery partners' bills](./delivery-bills.md)).

## Locations

Bills follow the person's locations through [the place guard](../backend/security-and-identity.md). The list shows
the bills of the locations the person may see, and the form offers the locations they work at. A bill opens at a
location they may see; saving, posting, paying, cancelling, its files, a credit note and a set-off need them to work
at the bill's location (`403 location_out_of_scope`), and so does the location a fixed-asset line is used at. A new
bill names its location (`location_needed`). A supplier's prepayments, advances and prepaid uses belong to the whole
company and need every location.

## Where they count

- **Supplier page.** What the supplier is owed and the suppliers list include posted bills less what was paid; the
  statement shows the bill (`expense_bill`), a cancelled bill (`expense_bill_cancelled`), and its payment vouchers
  (`expense_bill_payment`, `expense_bill_payment_cancelled`).
- **Unpaid bills** (Stock › Reports) lists them beside purchase entries and self-invoices, each row saying which (`kind`).
- **Rule 37.** GSTR-3B takes back the claimable credit on the part unpaid on day 180, in the month after, and returns
  it when paid, as for a purchase bill. Bills count at the GSTIN they are billed to. A bill is paid by what reached
  the supplier and the TDS deducted from it (the TDS is paid to the Government on the supplier's behalf), by an
  advance set against it, and lowered by the supplier's credit notes.
- **GSTR-9.** Table 6 counts each bill's tax in the month of its date, less its credit notes' tax in the month of
  theirs; table 7 takes the blocked part out again. A bill under reverse charge, from abroad or not, counts through its
  self-invoice.
- **GSTR-2B.** Posted bills billed to the GSTIN's locations are matched with 2B on their whole tax, the blocked part
  too, as the supplier reports it. Accepting a line claims only the claimable part; GSTR-3B shows the blocked part in
  4(A)(5) and takes it out in 4(B)(1) ([Tax that is never credit](./gst-returns.md#tax-that-is-never-credit)). A fully
  blocked bill matches and leaves no credit. A bill under reverse charge matches and claims nothing through its line.
- **GSTR-6.** An input service distributor's bills are expense bills billed to the ISD's location, except those under
  reverse charge. Each invoice in
  GSTR-6A must be one of them (same supplier GSTIN and bill number, tax within ₹1 a head), or the return lists
  `isd_bill_not_in_books` or `isd_bill_tax_differs` and can't be approved; so the credit it distributes is credit the
  books hold.

## Limitations

- TDS under section 195 isn't deducted on a bill from abroad (`expense_bill_tds_abroad_waits`, `tds_supplier_abroad`).
- TDS on an advance paid to a supplier (section 194C) isn't deducted.
- A bill whose rate changed between the supply and the bill is entered at the rate in force on the bill's date.
- A credit note on a bill under reverse charge, from abroad or not, is refused (`expense_bill_note_reverse_charge`), because its self-invoice would change too.
