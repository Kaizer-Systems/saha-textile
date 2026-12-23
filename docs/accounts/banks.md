---
title: Bank accounts
description: Current, savings, cash credit, overdraft and fixed deposit accounts as ledgers with the bank's details, the opening balance posted on its day, the number shown whole only to those who manage accounts, and statements imported line by line.
status: implemented
audience: [backend, frontend, operator]
last_verified: '2026-12-23'
search_keywords: fee invoice MDR card type rupay terminal rent provider state igst store filter credit card bank account ifsc current savings cash credit overdraft fixed deposit opening balance cheque book upi ledger masked number statement import csv layout columns bank lines reconcile matching rules suggested match accept link bank charges interest draft entry confirm edit before confirming split line reversed entry history
source_of_truth:
    - packages/contracts/src/bank.ts
    - packages/contracts/src/bank-statement.ts
    - packages/core-domain/src/bank/bank-rules.ts
    - packages/core-domain/src/bank/statement-rules.ts
    - packages/core-domain/src/bank/reconcile-rules.ts
    - packages/contracts/src/bank-reconcile.ts
    - packages/adapters-db-mongo/src/repositories/bank.repository.ts
    - apps/api/src/banks
    - apps/admin/src/app/features/accounts/banks
---

# Bank accounts

Accounts › Bank accounts lists every account with its kind, masked number, balance in the books (Dr or Cr) and what lands there from Where money lands; chips All, Current, Cash credit or overdraft, Deposits. A company credit card counts under Cash credit or overdraft. The list holds the accounts used at the locations the person may see; an account linked to no location belongs to the whole company and shows to anyone with a location.

## Adding and changing

| Field           | Detail                                                                                                                                                                                                                                                                          |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| IFSC            | Checked for its shape; the first four letters fill the bank from the app's own list of banks (no outside lookup). Anything else is typed.                                                                                                                                       |
| Kind            | Current, savings or fixed deposit go under Bank accounts; a cash credit, overdraft or credit card under the bank overdraft group (Loans), with its limit, because what is spent on it is owed until paid off. A fixed deposit keeps its rate and maturity.                      |
| Number          | Kept whole; shown whole only with `accounts.edit`, otherwise `•••• 4821`. One account per IFSC and number.                                                                                                                                                                      |
| Opening balance | Money in the account on its day (negative when overdrawn or borrowed). Posted when the account is added as an opening voucher against Opening balance difference, at the account's location or the default stock location. Never changed afterwards: correct it with a journal. |
| Also            | Short name (the ledger's name), location, cheque book range, the UPI IDs that pay into it.                                                                                                                                                                                      |

Changing an account renames its ledger and moves it between the two groups when the kind changes. Interest received and Opening balance difference come from version 5 of the shared chart. The limit and the opening balance take at most two decimals; a third is refused.

**Transfer** on a row of the list moves money between two of the business's accounts (`POST /admin/accounts/banks/transfer`, `accounts.edit`): from, to, amount, date, reference and note post one contra (source `bankTransfer`) at the paying account's location, else the receiving account's, else the default stock location. Refused: `bank_transfer_same_account`, `bank_account_off`, `books_need_a_location`. A location's form sets the accounts used there with `PUT /admin/accounts/banks/location/:locationId` (`{ bankIds }`, `accounts.edit`): exactly these accounts are linked to the location and the rest are not (`location_unknown`).

## The account's page

Two tabs. **Bank lines (imported)** lists the statement lines with chips by status (To match, Suggested, Matched, Rejected) and the accounts period presets (this quarter first), 50 a page. **Details** shows the account's fields. Statement opens the account's ledger; Import a statement and Change the account need `accounts.edit`.

## Importing a statement

1. **Import a bank statement**: into which account, the file, and the bank's saved layout or "New layout: match the columns". The file is read in the browser with the purchases CSV reader (`parseCsv`); an Excel file is saved as CSV first.
2. **Match the columns**, once per layout: rows to skip at the top, the date format (`DD/MM/YY`, `DD/MM/YYYY`, `DD-MM-YYYY`, `YYYY-MM-DD`, `DD MMM YYYY`), separate withdrawal and deposit columns or one amount with Dr/Cr, and what each column is. A new file starts from a guess: the first row naming a date is the heading, and the bank's own headings (Narration, Chq./Ref.No., Value Dt, Withdrawal Amt., Closing Balance) name the columns. Next saves the layout (`bank_layout_incomplete` without a date, a description and the money columns).
3. **Check the lines before saving**: the lines as the layout reads them; a click on a line opens its cells for correction. Rows that aren't lines (headings, totals, blanks) are named by row and left out. Lines the account already holds show "Already imported: skipped". The statement's opening and closing come from its balance column (oldest line first, whichever way the bank sorts) and can be typed. Save the lines waits until opening plus the lines equals the closing; the server checks it again (`statement_totals_differ:<paise>`) and keeps each line once by its key (date, money, and reference or else description). Two identical lines in one file (two ATM withdrawals of ₹500 on a day) are both kept: the second and later repeats get a numbered key (`…|#2`, `lineKeys`), so the same file imported again, or a later file holding the same day, still finds every line it already has, and only lines held from an earlier import are skipped (audit 2, B-08).

The read file lives only in the browser (`StatementImportState`) until Save; a reload asks for the file again.

### Limitations

- There is no Excel reader: save an Excel statement as CSV first.
- PDF statements can't be imported; there is no text recognition.

## Reconciling

Reconcile (from the account's page, `/accounts/banks/:id/reconcile`) shows the period's lines in three chips: Suggested, Not matched, Accepted. Each suggestion is a draft the app works out afresh on every look (`suggestMatch`); nothing is written until a person decides.

| Rule (in order)                              | Then                                           | Shows                          |
| -------------------------------------------- | ---------------------------------------------- | ------------------------------ |
| A gateway payout reference the books hold    | Match that entry                               | Sure                           |
| A UPI or bank reference the books hold       | Match that entry                               | Sure (unsure if two entries)   |
| Same amount, within 3 days, the party's name | Suggest the nearest entry                      | Sure if one; unsure if several |
| Words "SMS ALERT" or "CHG" on money out      | A bank-charge payment, the law's GST taken out | Draft                          |
| Words "INT CR" on money in                   | Interest received                              | Draft                          |
| Anything else                                | Left for a person                              | Not matched                    |

The built-in bank-charge rule has no rate of its own: each line takes the rate RS-HSN-RATES gives a bank's charges (SAC heading 9971, `BANK_CHARGE_SAC`) on the line's own day, and the rules page shows today's (`ReconcileService.rulesShown`); with no entry in force the charge is made without GST. A rate a person sets on a rule stands, and must be one RS-GST puts in force on the day the rule is saved, and again on the line's own day when the line is accepted; otherwise `gst_rate_not_in_force` names the rates that work that day.

- **Entries offered** are the account's ledger lines 7 days either side of the period, one per voucher, netted to money in or out, never one already held by an accepted line. References come from the voucher's source (an order payment's reference). Payout references come from the imported [settlements](#settlements): a payout's UTR is on its voucher.
- **Accept** makes a suggestion of entries the line's match. An entry the app would make is a draft and Accept refuses it (`bank_line_draft_needs_confirm`). **Accept all sure matches** takes every sure entry suggestion of the period and never a draft.
- **Draft entries** (refunds brief D1–D4, L1–L2). Every entry a rule suggests (bank charges, interest, counter UPI money, money paid to a gateway) and the new part of a split line shows its lines under its row before anything is posted: each line's ledger, location, debit and credit, the total, what the line is matched to once confirmed and, for bank charges, the day whose rate the GST in it takes. The entry's own lines come first, the bank's line last, all at the account's location (else the default stock location; a counter UPI payment's clearing line at the store that took it). The Location column is hidden when the company has one active location (`ReconcileView.showLocation`); each line is tagged with its location in the one ledger, as everywhere in the books.
- **Confirm** (the row's tick, or Confirm under the draft; anyone with `accounts.post`) posts the draft as shown (`LedgerService.post`, kind payment or receipt, key `bankLine:<id>`, source `bankLine`) and matches the line to it, in one transaction. **Edit before confirming** opens the draft in the New voucher lines: any ledger open to hand entries (and the ones the draft already had, such as input GST), any split, lines added or taken out, a narration. Confirm posts the lines as left there; the bank's ledger must still take the line's amount the same way (`bank_draft_bank_amount_differs`), a ledger closed to hand entries only where the draft had it (`voucher_problem:ledger_not_by_hand`), and each location one the person works at (`location_out_of_scope`). Drafts can be ticked and confirmed together (Confirm ticked drafts), each as drafted. An entry made for a line that still stands is never made twice (`bank_draft_already_posted:<number>`: link the line to it); once that entry was reversed, Confirm makes a fresh one under the next key (`bankLine:<id>:1`, …).
- **A line larger than the entry it pays** (D4): when no entry matches the amount, an entry the reference or amount-and-party rules find for less than the line (and more than half of it) is suggested with a bank-charges draft for the rest, only when the line's first words to match a rule are a bank-charge rule's (`split:<rule>:<word>`). A ₹105 line "…/CHG INCL" becomes the ₹100 refund it pays plus a ₹5 bank-charges draft with ₹0.76 GST in it (at the rate RS-HSN-RATES gives SAC 9971 on the line's day); Confirm matches the line to both. Without such words the line is left in Not matched for a person to split (Make an entry for the rest, then Link both). The same money as two lines (₹100 and ₹5 "CHG") is a sure match and a bank-charges draft, as before. In the reconciliation statement a split line counts as money out, not as a bank charge.
- **A reversed entry** (copy-check fix 7): when a voucher a line is matched to is reversed, by any route that reverses through the ledger (Vouchers › Reverse, a reversal date, the books import, the year close), the line goes back to Not matched in the reversal's own transaction, with a note naming the entry and the day of its reversal, such as "Was matched to JV/26-27/000016; its entry was reversed on 15 May 2026" (`BankLine.note`, cleared on the next match) and `bank.line.released` in the edit log. The line's other entries stay in the books.
- **Turn down** records the suggestion's entry or rule in the line's `rejectedKeys`, so it is never offered to that line again.
- **Link elsewhere** on an unsure suggestion turns it down first; then Find what it pays searches the account's entries of the last 180 days not matched, by words, number or amount, and one or several can be picked when they come to the line's amount (`bank_link_amount_differs:<paise>` otherwise).
- **Make an entry** (+) on a line with no match opens New voucher filled in from the line: a receipt for money in or a payment for money out, on its day, with the amount on the bank's ledger and its words; the other side is picked there, and the entry is then suggested or linked.
- **Break the match** frees an accepted line; an entry a rule made stays in the books until reversed in Vouchers.
- Every decision is in the edit log (`bank.line.accept`, `bank.line.reject`, `bank.line.unmatch`, `bank.line.released`, `bank.rule.save`). A confirmed draft's steps go into its entry's history (`entityType: 'journalVoucher'`, `entityId`: the voucher's id), one millisecond apart: `voucher.drafted` (by the app: the bank line, the rule, the lines as drafted, the entries the line also pays), `voucher.draft_edited` (by the person, only when something changed: each field from what to what, lines numbered from 1) and `voucher.confirmed` (the number posted and everything the line is matched to).

Matching rules (`/accounts/banks/matching-rules`) lists the rules in order with a switch each. The app's own rules can be switched off and their words and GST rate changed, not removed; Add rule adds words that make a bank-charge entry, interest, or leave the line for a person, optionally only on money coming in.

## Bank reconciliation statement

The reconciliation statement (`/accounts/banks/:id/brs`, from Reconcile) goes, as at a chosen day, from the balance in the books to the balance on the bank's statement. Reconciling starts at the account's first imported line; the steps are, each listing its items:

| Step                                                                 | Items                                                                                                                    |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Add: payments and cheques we issued that the bank hasn't cleared     | Entries on the account's ledger paying out, not held by a line accepted by that day                                      |
| Less: entered by us, still to reach the bank                         | Entries paying in, not held by an accepted line                                                                          |
| Add or less: in or out of the bank, still to be entered in our books | Statement lines to the day not accepted, money in and money out                                                          |
| Less: bank charges still to be entered                               | Lines the bank-charges rule would make an entry for (a split line counts as money out)                                   |
| Difference already there when the statements start                   | The first import's opening less the books before its first day (the account's opening voucher counts as the books' side) |

The result is checked against the statements' own balance (the first import's opening plus every line to the day): a tick when they agree, otherwise the difference to look into. PDF prints the page through the browser. `GET /admin/accounts/banks/:id/brs?asAt=` (`accounts.index`).

## API

`GET /admin/accounts/banks`, `GET /admin/accounts/banks/:id`, `GET /admin/accounts/banks/ifsc?code=` (`accounts.index`); `POST /admin/accounts/banks`, `PUT /admin/accounts/banks/:id` (`accounts.edit`). Collection `bankAccounts` (unique ledger, unique IFSC and number).

Every route that names an account is judged by the account's own locations through [the place guard](../backend/security-and-identity.md): reading needs a location the person may see, any change one they work at (`403 location_out_of_scope` at a Can only look location; outside their reach the account answers as not found). A transfer needs both accounts, and a new account or a location link the locations it names. The layouts and matching rules are settings of the whole company.

| Route                                                     | Permission       | Does                                                                                |
| --------------------------------------------------------- | ---------------- | ----------------------------------------------------------------------------------- |
| `GET /admin/accounts/banks/layouts`                       | `accounts.index` | The saved layouts                                                                   |
| `PUT /admin/accounts/banks/layouts`                       | `accounts.edit`  | Save a layout (new when `id` is null)                                               |
| `POST /admin/accounts/banks/:id/lines/preview`            | `accounts.edit`  | The rows read by a layout, each marked when already held                            |
| `POST /admin/accounts/banks/:id/lines`                    | `accounts.edit`  | Save the lines when the totals agree; held lines skipped                            |
| `GET /admin/accounts/banks/:id/lines`                     | `accounts.index` | Lines by period and status, with counts per status                                  |
| `GET /admin/accounts/banks/matching-rules`                | `accounts.index` | The rules in order                                                                  |
| `PUT /admin/accounts/banks/matching-rules`                | `accounts.edit`  | Add or change a rule                                                                |
| `GET /admin/accounts/banks/:id/reconcile`                 | `accounts.index` | A tab of the period's lines with suggestions and counts                             |
| `GET /admin/accounts/banks/:id/reconcile/entries?q=`      | `accounts.index` | Entries not matched (Find what it pays)                                             |
| `POST /admin/accounts/banks/:id/reconcile/accept-sure`    | `accounts.edit`  | Accept every sure match of `{ from, to }`                                           |
| `POST /admin/accounts/banks/:id/lines/:lineId/accept`     | `accounts.edit`  | Accept the suggestion shown for `{ from, to }`                                      |
| `POST /admin/accounts/banks/:id/lines/:lineId/confirm`    | `accounts.post`  | Post the draft shown for `{ from, to }` (`lines` edited or null) and match the line |
| `POST /admin/accounts/banks/:id/reconcile/confirm-drafts` | `accounts.post`  | Confirm the drafts of `{ lineIds }`, each as drafted                                |
| `POST /admin/accounts/banks/:id/lines/:lineId/reject`     | `accounts.edit`  | Turn it down                                                                        |
| `POST /admin/accounts/banks/:id/lines/:lineId/link`       | `accounts.edit`  | Link to `{ voucherIds }`                                                            |
| `POST /admin/accounts/banks/:id/lines/:lineId/unmatch`    | `accounts.edit`  | Break the match                                                                     |

Collections `bankLayouts`, `bankLines` (unique account and key; `match`, `rejectedKeys`, `note`), `bankImports` (one per save: file, opening, closing, saved, skipped) and `bankMatchRules` (rules added, and the app's own once changed).

## Settlements

Accounts › Settlements (`/accounts/settlements`) lists gateway payouts, courier COD remittances and card machine payouts by period, a tab each (plus **Fee invoices**): orders, gross, refunds taken (gateway and card machine tabs), charges and GST, what reached the bank, and how many rows matched. The list covers every location's payouts, so it opens only for people who have every location; a payout's own page follows its location, and importing one needs the person to work at its bank account's locations and at the booking location it names.

### Importing a payout file

**Import payout file** reads the gateway's or courier's CSV in the browser (Excel is saved as CSV first). Columns are guessed from the headings (UTR or settlement id, settlement date, tracking id or order number, amount, fees or TDR, GST) and can be changed; days and amounts are read with the same reader as bank statements (`@saha-textile/core-domain/bank-statement`). Next (**Import payout file · Check**) shows each payout as Payout (provider and UTR, with its day), Paid into and Reached the bank, then its rows: Row (the order number, else the file's reference, with what it was matched to: "Payment, matched by the gateway's id", "Payment, matched by the order number", a refund's document, or in red "Payment, not matched"), Gross, Refund taken, Charges, GST and Net, and a Payout line of totals. On phones each row is a card and the totals one line. We expected and Machines appear when they apply. Payouts imported before are skipped.

A gateway payout's row is matched by the gateway's own payment id (`findByGatewayReference`), else by the order number; a COD row by the order number, to the order's cash-on-delivery payment. By order number, a gateway or UPI provider's row (CCAvenue, PayPal, PhonePe, Razorpay…) pays the order's money taken through the gateway, by UPI or by card, and a courier's row the order's cash on delivery; only money taken counts (received, refunded or part refunded, never pending, failed or void), and the payment of the row's own amount is taken first. So a UPI payment typed in the admin is cleared from the ledger its receipt landed in (UPI and card clearing), not from the gateway's clearing (audit F-23, 12 Dec 2026). Where money lands lets UPI land in any ledger, so a payment may have landed straight in a bank account or a cash ledger: that money is already in hand and is not part of any payout. Among an order's payments, one still waiting in a clearing ledger is taken before one in hand, and Import refuses a payout while a row pays a payment in hand (`payout_payment_in_hand`, naming the order and the payout), so the same money never reaches the bank twice (review P7).

### Posting a payout

Each payout (`settlementRows`) posts in its own transaction, kind receipt, key `settlement:<kind>:<provider>:<UTR>`, source `settlement` with the UTR as its number: Bank Dr (net) · Gateway or Courier charges Dr · Input IGST Dr · Gateway clearing or COD receivable Cr (gross), each where "Where money lands" puts it. Refused: `settlement_empty:<UTR>`, `settlement_net_negative:<UTR>`, `books_need_a_location`. Before the books are set up the payout is kept without a voucher.

### Card machine payouts

Payout from › Card machine adds a Store chooser (active locations that sell at a counter) and names the machine or bank. Each batch row is matched to the store's counter card payments on its sales day: the file's card sales date column (guessed from "Txn date", "Sales date" or "Batch date"), else the day before the payout. Each batch shows "Card sales of 11 Nov" or "No card sales on 12 Nov". A payout with a batch that has no card sales on its day is left out and named after Import, never posted silently. A matched payout posts at the store: Bank Dr (net) · Bank charges Dr · Input CGST (the odd paisa) and Input SGST Dr on the charges · UPI and card clearing Cr (gross). That clears the counter's card takings; UPI money already settles through bank matching, with no charges. The import needs `locationId` for this kind (`settlement_store_needed`), refused as `location_unknown` when it isn't an active location; the response lists the payouts left out in `unmatched`.

The card machine tab has a store filter (`locationId`: payouts booked at the store or matched to a machine ever at it, `machinesEverAt`) and **Machines** and **Store** columns, worked out when listed (`machines`, `stores`: each machine's store on the payout's day, so a machine that moved keeps its old store on earlier payouts).

### Providers and machines from Payment methods

For a card machine or courier file, **Which** lists the providers set up in Settings › Payment methods (`GET /admin/payment-methods/providers?kind=card|cashOnDelivery`: rows holding their own bank or rows inside, with their machines and today's bank). Picking one sends `methodRowId`, names the payout and fills Paid into. A card machine file's **Terminal ID** column (guessed from "Terminal" or "TID") matches each batch to its machine at whatever store (`instrumentId` on the row; the only machine when the file names none), and to that machine's card sales on the batch's day (payments with that `instrumentId`). Each batch clears its machine's own clearing, the shared UPI and card clearing for a machine without one; the check shows a **Machines** column. A courier's remittance clears the courier's clearing, else Where money lands. The typed provider and Store stay when no provider is set up. See [Payment methods](./payment-methods.md).

### GST on charges and card types

A provider's row in Settings › Payment methods can name the supplier who sends its monthly fee invoice (`feeInvoicesFrom`) and the ledger its charges go to (`chargesLedgerId`; `POST /admin/payment-methods/:id/fees`, a gateway's row too). A payout then books its charges to that ledger, and their GST as IGST when that supplier's State isn't the booking location's, CGST and SGST when it is (`settlementRows(…, charges)`); a provider without them books a card machine's charges as CGST and SGST, and a gateway's or courier's as IGST. A card machine file's **Card type** column (guessed from "Card type", "Network", "Scheme") names the way of paying each row's expected charges are read at (`machineWayOf`, `machineRowExpected`): UPI on the machine, a credit or international card, anything else a debit card. Only the rate typed for that way in Settings › Payment methods › Charges we expect counts; a way with nothing typed expects nothing. A payment method is only a name with ledgers (owner, 16 Dec 2026), so no way carries a fee of its own: a RuPay debit card is a debit card like any other, and UPI is expected at whatever is typed for UPI. The books always take the fee the file shows as deducted.

### What a gateway keeps back

A payment gateway may keep back part of a payout to make up its balance below zero, after a dispute took money out of it. A gateway's file can map a **Kept back by the gateway** column (`keptBackPaise` per row; guessed from headings such as "Balance recovery", "Reserve", "Withheld" or "Hold"; PayPal's "Withdrawal ID" is read as the payout reference). The payout's net is gross less charges, their GST and what was kept back, and it posts Bank Dr (net) · Gateway charges Dr · Input IGST Dr · the gateway's clearing Cr (gross less what was kept back): the kept-back money was already taken out of the clearing when the dispute opened, so it is not credited twice, and the bank gets exactly what its statement shows. Only gateway payouts take it (`settlement_kept_back_gateway_only`); a file without the column imports without it. The check step shows a Kept back column, and the payout's own page shows it beside Charges + GST when there is one.

### Refunds taken out of a payout

A gateway or a card machine may pay a refund out of its next payout instead of our bank. Its file can then hold refund rows (brief "Refunds, fees and draft entries" F1, approved 19 Dec 2026), read three ways: a **Refund taken** column (guessed from "Refund" or "Chargeback refund", never a refund's reference, day or fee), a **Payment or refund** column whose cell says refund (guessed from "Txn type" or "Transaction type"), or an amount below nothing. A refund row carries `refundPaise` and no gross; its charges and GST are the fee on the refund. Only gateway and card machine payouts take them (`settlement_refund_gateway_or_machine`), and a row is a payment or a refund, never both (`settlement_row_payment_or_refund`).

Each refund row is matched to its refund: the refunded payment by the gateway's own payment id, else the order by its number; then, among that order's refunds made through the same gateway (or on the machine), a refunded refund voucher (RF/…) or a credit note paid back (CN/…; when its refund came back and was paid again, each round that went out is its own refund, with the round in its id as `<id>~<n>`) whose books entry paid out exactly the row's refund (its first credit line), not taken by an earlier payout (`SettlementRepository.refundDocumentsTaken`) or another row of the file. The row keeps the refunded order and the refund (`refundDocument`: type, id, number); its `paymentId` stays null, so the refunded payment is never read as paid by the payout. Import refuses a new payout with a refund row that matches nothing (`settlement_refund_unmatched:<UTR>:<row reference>`); the check shows it in red ("Refund, matching no refund made here").

The refund was already taken out of the clearing when the refund posted, so the payout clears that much less: Bank Dr (gross less refunds taken, charges, GST and anything kept back) · charges Dr · input GST Dr · each clearing Cr, the ledger a refund was paid from cleared less by its refund, and debited when that leaves it below nothing. The refund's fee and its GST are booked with the payout's other charges. The payout keeps `refundPaise`; what was expected and the difference both count the refunds, so only the charges differ. The check step, the payout's own page and the list show a Refund taken column (a courier's tab has none).

### Each gateway's own clearing

Once a gateway has a bank in Settings › Payment methods, its payments land in its own clearing ledger (role `gateway_clearing_<gateway>`, "CCAvenue clearing", "PayPal clearing"), made the first time it is needed (`BooksPostingService.gatewayClearing`). A payout clears each row from the ledger its payment's receipt (`receipt:<paymentId>`) landed in, so payments taken before still clear from the shared Payment gateway clearing; a row with no receipt clears from the gateway's own clearing, else from Where money lands. Balance sheets from version 4 read the three gateway clearings under other current assets. Settings › Where money lands shows the gateway row as words ("Each gateway's own clearing account"); its stored choice still lands payments taken before each gateway had its own clearing.

### What each payment should bring

A gateway payment keeps `expected` (charges, GST on them, net, and whether from the gateway's own record or the agreed charges in Settings › Payment methods), worked out when it is recorded (`expectedSettlement`; the GST on an agreed charge with no rate of its own is RS-HSN-RATES' rate for SAC 997158 on the payment's day, `paymentFeeGstRate`; CCAvenue's way of paying comes from its `payment_mode` or `order_option_type`, card when unknown). Each payout row matched to a payment carries `expectedChargesPaise`, and the payout keeps `expectedPaise`, `differencePaise` and `differingRows` (`payoutExpectation`). A difference never blocks the import. The import's check shows **We expected** and **Difference** for gateway files; Settlements has a **Differences** filter (`show=differences`) with its count; the payout's page shows what was expected. Paid into starts at the gateway's own bank and follows a change of gateway while it was filled in by itself; a bank picked in the pop-up stays. On the order page each gateway payment shows what it should bring, or, once paid out, the payout and the bank, and once the payout's bank line is accepted on Reconcile, the day of that line ("· matched to HDFC current account on 5 Apr 2027"; `AdminOrderDetail.payouts[].matchedOn`, `SettlementRepository.payoutsOf` with the payout's `voucherId`, `BankStatementRepository.acceptedDays`).

### Money paid to a gateway from the bank

When a gateway makes up its balance below zero by debiting the bank, a matching rule can suggest **money paid to** that gateway (`then: 'gateway_topup'` with `gateway`; words rules only, money going out only; `match_rule_needs_gateway` without one), and a money-out line's Link pop-up offers the same entry for a one-off (`BankLineLink.topUp`; `bank_topup_money_out_only` for money coming in). Accepting posts a payment: the gateway's own clearing Dr (`gatewayClearing`, else Where money lands) / the bank Cr.

### Fee invoices

The **Fee invoices** tab lists each provider's monthly invoice (`GET /admin/accounts/fee-invoices?month=`; one per provider and month, `fee_invoice_month_taken`). **Add a fee invoice** takes the provider's row (a card machine provider or courier inside its method, or a gateway's own row such as CCAvenue, never the Online payment gateways group), the month, their number and date, and each line with how it was paid (`keptFromPayouts`, `debitedFromBank` with its bank, `toBePaid`), shown beside what the month's payouts booked (`GET …/booked?methodRowId=&month=`, `bookedFrom`). The provider must name who invoices it (`fee_invoice_needs_supplier`), whose State gives the GST split. **Match** (`POST …/:id/match`) posts once: the difference between the invoice's kept charges and what the payouts booked, each side by its sign, against the provider's clearing (`feeAdjustmentPosting`); charges debited from the bank against that bank (`feeBankPosting`); charges still to be paid as a posted expense bill of the supplier on the row's charges ledger (`fee_invoice_ledger_needed` without one), paid like any bill. Kept in `feeInvoices`.

### Flags and reconciling

- Gateway payments that came in 7 to 90 days ago and are in no payout are listed above the table.
- The payout's voucher carries its UTR, so the gateway-reference rule matches the bank's payout line.

Routes under `/admin/accounts/settlements`: `GET` (list with `unsettled`, `accounts.index`), `GET /:id`, `POST /preview` and `POST` (import, `accounts.edit`). Collection `settlements` (unique kind, provider and UTR).

Settling receipts against bills uses the same settlements.
