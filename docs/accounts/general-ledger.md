---
title: General ledger
description: The chart of accounts, vouchers and their lines, how documents post, month locks per part of the books, and document locks.
status: implemented
audience: [backend, frontend, operator]
last_verified: '2026-12-23'
search_keywords: general ledger chart of accounts voucher journal receipt payment contra reversal period lock month close document lock idempotency paise where money lands bank account gateway clearing
source_of_truth:
    - packages/contracts/src/ledger.ts
    - packages/core-domain/src/ledger
    - packages/core-domain/src/ports/ledger.repository.ts
    - packages/adapters-db-mongo/src/repositories/ledger.repository.ts
    - apps/api/src/ledger
    - apps/admin/src/app/features/accounts
---

# General ledger

One company keeps one set of books. Every voucher posts balanced debits and credits, and each line carries the location it belongs to and that location's GST registration. The registration is copied from the location when the line is written; nobody types it. Reports can therefore run for the whole company, for one GSTIN, or for chosen locations.

Amounts are stored as whole paise (integers), so sums never drift. Screens show rupees.

## Chart of accounts

The first read of the chart seeds it from the [accounts templates](./accounts-templates.md) that the kind of business on Settings › Company unlocks: the shared chart (`CH-COMMON`) and the kind's own. The starter templates hold:

- the usual primary groups (capital, loans, current liabilities, fixed assets, current assets, sales, direct and indirect incomes and expenses, branches, suspense);
- the ledgers the posting rules need, found by `systemKey` (output and input GST, stock in hand and in transit, customers, suppliers, gateway clearing, customer advances, cost of goods sold and so on);
- the owners' accounts for the kind: Capital and Drawings for a proprietorship, partners' capital and current accounts for a firm or LLP, share capital and reserves for a company.

Setting up a firm's or LLP's books also makes each partner's own ledgers from Settings › Company: "_name_ capital" (an LLP's "_name_ contribution") and, with fixed capital, "_name_ current account", each playing its own role (`partner_capital_<id>`, `partner_current_<id>`).

Ledgers with `handPosting: false` are control ledgers: only documents post to them, never a voucher typed by hand. They can be renamed but keep their group.

## Vouchers

| Kind     | Made by                        | Rule                         |
| -------- | ------------------------------ | ---------------------------- |
| Journal  | a person (Accounts › Vouchers) | any hand ledgers, balanced   |
| Receipt  | a person                       | a debit to cash or a bank    |
| Payment  | a person                       | a credit from cash or a bank |
| Contra   | a person                       | cash and bank only           |
| Opening  | the system                     | opening balances             |
| Document | a document's posting           | may use control ledgers      |

Every voucher is numbered from the journal series (`JV/26-27/000001`) when it is posted. **Reverse** posts the opposite entry on a chosen date with a reason, and only a super admin (the Administrator role) may do it. A journal may carry a reversal date; it then undoes itself on that day.

**An entry a document posted** changes only through its document, when that document has its own way to undo or correct it. The allow-list is `DOCUMENT_SOURCES` in `packages/core-domain/src/ledger/voucher-versions.ts`: payment vouchers (cancel), supplier payments (reverse), stock adjustments other than a count's own rows (reverse), self-invoices (cancel), purchase entries (void), gift card sales (undo), expense bills (cancel), year close and profit appropriation (posted again), a books import (undo), credit notes and the input tax they reverse (cancel or a debit note), tax invoices (a credit note), refund vouchers (tried again or paid by hand), stock transfers (cancelled in transit, B7-ED5), credit note refunds (reversed, B7-ED5) and purchase returns (cancelled while sent with nothing settled, B7-ED5; a supplier's refund on a debit note, keyed `purchaseReturn:<id>:refund:<settlement>`, has no undo and stays editable). For these the voucher page hides Edit and Reverse and shows "Change this through its document." with a link to the document's own page (`documentLink` in `voucher-view.ts`), and the API refuses both with `voucher_posted_by_document` (`LedgerService.reverseEntry`, `LedgerService.edit`). Every other source has no undo of its own (a bank line, a bank transfer, a cash move or bank deposit, a depreciation run, a petty refill, the GST set-off and others), so its entry stays editable and reversible on its own voucher page; an edited document posting keeps its kind. Documents that undo their own entries (year close posting again, an import undone) call `LedgerService.reverse` directly. A document that turns its own entry round in its own transaction under its own permission (a transfer cancelled in transit, a purchase return cancelled, a credit note's refund reversed, B7-ED5) calls `LedgerService.reverseForDocument`: the opposite lines on the undo's day keep the original's source, the original is marked reversed with the reason in its History, and the same key returns the first reversal. `LedgerService.dayOpenFor(day, sourceType, gstRegistrationId)` answers the undo pop-ups' "Books for `<day>`" check as `post` would judge it.

**Edit makes the next version.** **Edit** on a voucher's page opens the same form (`vouchers/:id/edit`) filled with its lines, asks for a reason, and **Save as version _n_** (`PUT /admin/accounts/vouchers/:id`, `VoucherEdit`) saves the next version under the same number. In one database transaction the version read is reversed on its own day by a voucher of the same number, the new version is posted, and the earlier version is marked replaced (`replaceVersion`): it names its successor (`supersededById`) and its reversal (`reversedById`), and both carry `replaced: true`, as do their line rows. Balances keep every line, and the earlier version and its reversal cancel out on the same day, so every report reads the latest version; the voucher lists (`listVouchers`, Accounts › Vouchers tabs) and ledger statements leave replaced rows out, so the screen shows one entry. Version _n_ carries `version`, `firstVersionId` (version 1's id, from which `versionsOf` reads them all) and `editReason`. A reversal date on the voucher follows the latest version, since only a voucher that has not been reversed is due. The rules (`editRefusal`, `versionDiffs`, `bankMatchKept` in `voucher-versions.ts`):

- Anyone with `accounts.post` edits in an open month, with a reason of five letters or more. In a month closed for staff only those who may post there (`accounts.lock`); a locked month, a filed GST period or a closed year is refused by the checks every voucher passes (`period_locked`, `gst_filed`, `period_closed_for_staff`), for both the reversal on the old day and the new version on its own. Lines at a location the person doesn't work at are refused (`location_out_of_scope`).
- An entry a document posted is changed through its document (`voucher_posted_by_document`); a reversal, an opening entry or a document posting is never edited (`voucher_not_editable`); an entry already reversed can't be edited (`voucher_problem:already_reversed`).
- Two people: the form takes the document lock (`journalVoucher`), and a save made on a version someone has since replaced is refused with `voucher_changed` (409, "reload"), also when two saves meet in the store. The same save sent again returns the version it made.
- A bank line matched to the version is kept and pointed at the new version when the new version moves the same money on that bank's ledger; otherwise it goes back to Not matched with a note naming the entry. Both happen in the edit's transaction, after any reversal listener.
- A change to the cash a box moved on a cash sheet day already closed is refused (`cash_sheet_closed`); the correction goes into today's cash sheet. The edit's own cash lines land in the box's open sheet, as every voucher's do.
- Undoing an edit is another version. Nothing is deleted.

**Tax lines on an edit.** An entry's tax lines (CGST and SGST, or IGST, input or output) stay on Edit and are never typed: the form shows them with their ledger names, read-only, and works out their figures as the charge line, the bank line's total or the date changes. The API works them out the same way (`editTaxLines` and `checkEditTax` in `packages/core-domain/src/ledger/edit-tax-lines.ts`, called from `LedgerService.edit`) and refuses any other figure (`voucher_problem:tax_lines_differ`). The rules:

- The rate is the one in force on the edit's date, from the same look-up that drafted the entry: Reconcile's bank-charges draft takes RS-HSN-RATES' rate for a bank's charges, SAC heading 9971 (`taxRatedService`, `hsnRateOn`). `GET /admin/accounts/vouchers/:id/tax-rate?date=` gives the form that rate (`VoucherTaxRate`). No rate in force that day is refused (`tax_rate_unknown`).
- The tax is the charge line times the rate, rounded to the paisa half up. CGST and SGST take halves, CGST the lower half and SGST the odd paisa, as Reconcile splits them. The entry keeps the split it already has: no State is decided on an edit. While the charge and the rate stay as they were, the figures stay as posted, since Reconcile took them out of what the bank took and they can differ from the charge times the rate by a paisa.
- **Typing the total.** The bank (or cash) line is the one line on the other side of the entry, when there is exactly one; it carries the charge and its tax together. Either the charge or that total is typed, and the rest follows: typed on the charge, the tax and the total follow forward; typed on the total, the charge and the tax come back out of it with Reconcile's own split (`taxIncluded`, then `taxHalves`, as `ruleEntryRows` drafts a bank's charge; IGST takes the tax whole). So ₹10.00 at 18%, which no charge reaches forward (₹8.47 makes ₹9.99, ₹8.48 makes ₹10.01), becomes ₹8.47 + CGST ₹0.76 + SGST ₹0.77. While the total and the rate stay as they were, the figures stay as posted. With two or more lines on the other side there is no total to work from, and the charge drives. Tax is still never typed.
- The API takes either shape (`checkEditTax`): it works the lines out again from the charge and from the total, and accepts the one they carry; anything else is refused (`tax_lines_differ`), and a total that doesn't add up to the charge and tax is refused as unbalanced, as ever. A total that follows a typed charge works back to that same charge and tax, so both ways meet the same check. The note under the totals says which way the figures were worked.
- Each tax line goes at its charge line's location, so it carries that location's GST registration.
- A journal line keeps no link to its charge, so the tie is read from the entry's shape: one set of tax lines on one side and exactly one other line on that side. Tax lines on both sides, more than one set (two rates), a set that is not CGST with SGST or IGST alone, no charge line or several are refused (`tax_lines_untied`), as are tax lines added, taken out or moved to another ledger (`tax_lines_changed`). An entry whose tax came as a figure (a payout file, a fee invoice, a petty voucher, a returned purchase and the other postings with no rate behind them) is refused too (`tax_not_worked_out`). Those entries are reversed and posted again.
- The worked-out lines pass "No system ledger used by hand" on the form and `ledger_not_by_hand` in the API (`workedOutLedgers` in `VoucherCheckContext`). A version keeps its tax as worked out on its day; a later change to the rate data reaches only versions made after it.

**The voucher form.** Date and Reverse on use the admin's date picker (`app-period-picker`, one day); Reverse on has a clear button. Attach is a button, as Add line is. Each line shows its ledger and location on one row with its debit and credit, and its note on the full width under it. The four kinds stay on one row and scroll sideways on a phone.

**History beneath every voucher.** `GET /admin/accounts/vouchers/:id/history` returns the voucher's versions and every audit row written for any of them or the reversals that undid them, oldest first, with who and their role (`VoucherHistory`). The page tells them as steps (`voucher-history.ts`): drafted by the app from a bank line (`voucher.drafted`, written by Reconcile), edited before confirming (`voucher.draft_edited`), confirmed (`voucher.confirmed`) or simply posted, each later version (`voucher.edited`, with the reason, the field-by-field changes, and what happened in the books and to the bank line), and a reversal (`voucher.reversed`, with why, or "on its reversal date"). The same change on several lines is said once ("Location on all 4 lines: …"). The log is the audit log in its `books` tier: it can't be switched off and is kept eight years. On a phone the voucher's lines are cards, as drawn.

The same `idempotencyKey` returns the first voucher instead of posting twice. The voucher form makes one key per form; documents use their own reference.

**The books start** (FY 2025-26 audit V-14, audit 2 B-01, DT-03): no voucher is dated before the company's books
start (`before_books_start`), but the opening balances (an opening entry or an import) on its eve. A posting reads the
day as Settings › Company keeps it; with none saved yet, the day proposed from the books is set at once for the owner
to confirm (`CompanyService.booksStartFor`), so a posting is never refused for want of it. A voucher refused for its
date, or for any other reason, takes no number: the journal number is taken only once the voucher passes its checks,
and a document's own number is taken inside the same transaction, which a refused voucher undoes. A voucher typed by
hand whose lines cancel out on every ledger at every location is refused (`moves_nothing`, V-18).

**A year-end adjustment** (audit 2 A-27): a count's differences booked to the closing year post dated its last day and
may go into a month locked or closed for ordinary entries (`PostingRequest.yearEndAdjustment`, given only for a
person holding `accounts.lock` while the year is open). They carry no GST: the input tax taken back posts on its own
in the first open GST month.

**Save draft** keeps a half-filled voucher with no number (`voucherDrafts`); it shows as Draft in its kind's tab of Accounts › Vouchers ([Accounts menu, lists and Overview](./accounts-lists.md)) and opens again from there, and posting it removes the draft in the same transaction. Files from the Media Library attach to a voucher (`attachments`, by asset id and name); the voucher page links to each one.

**Rent and recurring entries** (accounts brief R5) make their drafts from the hourly timed job `recurring-entries` (`apps/api/src/assets/recurring.service.ts`), which one API copy runs at a time under a lease. Each due entry gets one draft per day, however many API copies run the job. The draft and the entry's move to its next day are saved in one transaction. The entry's save checks the version it read (`recurring_entry_changed`). The draft carries the key `recurring:<entryId>:<day>` in `voucherDrafts.key`, which has a unique index over the drafts that have one (`duplicate_draft_key`). When two runs meet, the one that loses saves nothing and logs that the day was already handled. A run that stops between the two writes leaves neither. Drafts written by hand have no key, and a draft keeps its key through later edits.

## How documents post

Documents call `LedgerService.post` inside their own transaction, naming each line's ledger by its **role** (or a ledger by id when the person chose one, such as the bank a refund was paid from):

```ts
await ledger.post(
	{
		date: '2026-11-23',
		narration: 'Tax invoice TI/26-27/000123',
		source: { type: 'taxInvoice', id: invoice.id, number: invoice.number },
		idempotencyKey: `taxInvoice:${invoice.id}`,
		lines: [
			{ ledger: { role: 'debtors_control' }, locationId, debitPaise: 1_050_000 },
			{ ledger: { role: 'sales' }, locationId, creditPaise: 1_000_000 },
			{ ledger: { role: 'output_cgst' }, locationId, creditPaise: 25_000 },
			{ ledger: { role: 'output_sgst' }, locationId, creditPaise: 25_000 },
		],
	},
	context,
);
```

If the document's transaction fails, neither the document nor its voucher is saved.

## Roles

Posting rules never name a ledger. They post to a role, and the company's books say which ledger plays it (accounts templates). System keys are the first roles: a ledger or group installed with a system key plays that role until its own `roles` list says otherwise, so books made before roles existed need no change.

- A role with no active ledger refuses the posting with `voucher_problem:role_not_mapped:<role>`; a role played by more than one active ledger refuses with `voucher_problem:role_ambiguous:<role>`. A posting never guesses.
- Group roles decide cash and bank: a ledger under a group playing `cash_in_hand` is cash; under `bank_accounts` or `bank_od`, bank.
- The roles the engine knows, and the documents that need each, are listed in `packages/core-domain/src/ledger/roles.ts` (`ROLE_REGISTRY`); `missingRoles(chart, documentType)` lists what a document still needs. Which ledger plays each role comes from the installed [accounts templates](./accounts-templates.md).

## Where money lands

A payment on an order or a purchase entry records how the money moved (gateway, UPI, bank transfer, cash), not which bank account. The **Where money lands** card on Accounts › Ledgers sets the ledger for each way of paying, once (`ledgerSettings`, document `moneyLanding`):

| Field               | Used for                                          | Offers       | When empty                   |
| ------------------- | ------------------------------------------------- | ------------ | ---------------------------- |
| `receivedByGateway` | money received through the payment gateway        | any ledger   | the `gateway_clearing` role  |
| `receivedByUpi`     | money received by UPI                             | any ledger   | the `upi_card_clearing` role |
| `receivedByBank`    | money received by bank transfer or cheque         | bank ledgers | refused: no bank account set |
| `cashOnDelivery`    | cash on delivery, held by the courier             | any ledger   | the `cod_receivable` role    |
| `paidByBank`        | supplier payments by bank transfer, UPI or cheque | bank ledgers | refused: no bank account set |
| `paidInCash`        | supplier payments in cash                         | cash ledgers | the `cash` role              |

Saving checks that each chosen ledger is active and of the right kind (`money_landing_wrong_ledger:<field>`), and refuses a save over someone else's newer one (`money_landing_changed`).

The posting rules that read it live in `packages/core-domain/src/ledger/money-postings.ts`:

- `receiptLanding(method, landing)`: the debit side of a received payment. On account and set off move no money and post nothing.
- `receiptPosting(amount, landed, invoiced)`: the landing ledger against Customer advance, or against Customers once the order has a tax invoice.
- `supplierPaymentFrom(mode, landing)`: the credit side of a supplier payment.
- `purchaseEntryPosting(totals)`: Stock in hand and input CGST, SGST or IGST against Suppliers, with Rounding off on whichever side the bill's rounding falls. `purchaseReturnPosting` is its opposite, and `reversed(rows)` turns any posting into its reversal.

A bank receipt or payment with no bank account set is refused with `money_lands_not_set:received_by_bank` or `money_lands_not_set:paid_by_bank`.

A payment recorded with a method from Settings › Payment methods lands in that method's own bank (a transfer picked into a bank account) or the clearing of the level holding its bank (`PaymentMethodsService.landingFor`), so the card shows the UPI, bank transfer and courier rows as one row of words ("Each method's own setting"). Their stored choices still land payments recorded without a method. Method clearings sit in the group Money on its way to the bank (shared chart version 9 and later) with the shared role `payment_method_clearing`; `LedgerService.ensureRoleLedger` takes the roles a ledger also plays from the start. See [Payment methods](./payment-methods.md).

## Receipts and purchases

`BooksPostingService` (`apps/api/src/ledger/books-posting.ts`) posts these inside the step that saves the document, in the same transaction, so the document and its voucher are saved together or not at all. It posts once the books are set up (Settings › Company); before that the documents are saved without vouchers and **Post them** catches them up, which itself refuses with `books_not_set_up` until then:

| Step                                | Posting                                                                                                                 | Key                                       |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| Purchases › Post                    | Stock in hand and input CGST/SGST or IGST against Suppliers, rounding either way                                        | `purchaseEntry:<id>`                      |
| Void of a posted entry              | the entry's voucher reversed, on the day it is voided                                                                   | `purchaseEntry:<id>:void`                 |
| Record payment on a purchase entry  | Suppliers against cash or the bank set                                                                                  | `supplierPayment:<id>`                    |
| Reverse a supplier payment          | that payment's voucher reversed                                                                                         | `supplierPayment:<id>:reversed`           |
| Send a purchase return (debit note) | Suppliers against stock in hand and input tax                                                                           | `purchaseReturn:<id>`                     |
| A debit note settled by refund      | the bank set against Suppliers (credit notes and later bills post nothing more)                                         | `purchaseReturn:<id>:refund:<settlement>` |
| A payment received on an order      | where the money landed against Customer advance before the order's tax invoice, against the customer's account after it | `receipt:<payment id>`                    |
| A business receipt on its account   | where the money landed against Customers                                                                                | `businessReceipt:<document id>`           |

A bill whose input tax can't be claimed carries that tax in the stock cost. Purchases and supplier money post against the default stock location.

After an order's tax invoice, a received payment first fills whatever advance the invoice took with no receipt behind it (an invoice issued before receipts were posted), then the customer's account.

A tax invoice uses the advance its order still holds (receipts credited to Customer advance, less earlier invoices and refund vouchers) before charging the customer's account. Money held on one order and used on a new order of the same buyer (a payment with the method `heldMoney`) posts one voucher under the new payment's `receipt:<payment id>` key, a debit and a credit on Customer advance; the order it left counts the debit and the order it came to counts the credit.

When the books can't take a posting, the step is refused with a code the admin puts in words (`money_lands_not_set:*`, `books_need_a_location`, `voucher_problem:*`), in the error notice and in Record payment on an order.

A payment on an order is posted by Record payment and Mark received on the order page, by a payment typed at Create order, by a paid payment link and by shop checkout. A payment through the gateway (shop checkout or a payment link) is the customer's money, already paid, so it is never refused: when the books can't take it, the payment is kept, the reason is logged and **Post them** posts it once the cause is fixed. A payment still on its way (a transfer the bank hasn't received) posts nothing until it is marked received. A business receipt's share of an order on account is recorded on the order as a payment on account, which posts nothing more: the receipt itself was posted.

**TDS payable and challans.** Accounts › TDS payable lists each month and section's TDS, the payments' deductions and
the posted payroll runs' salary TDS, with its due day and the challans that paid it (`GET /admin/accounts/tds/payable`).
A challan (`POST /admin/accounts/tds/challans`) debits TDS payable and credits the bank on the day paid; interest paid on
the same challan for paying late (`interestINR`; s.201(1A) of the 1961 Act, 1.5% a month or part of a month from the
day deducted) goes to **Interest on late statutory payments**, and the bank pays both. A challan quotes the company's
TAN, so none is taken while Settings › Company has no TAN (`tds_tan_missing`); TDS may still be deducted, since rule 114A
gives a month from the end of the month of the first deduction to apply, and the TDS quote says so (`tanMissing`). A
challan is never dated after today (`paid_in_future`) and its month must be a real one. Saving a challan ties the
month's deductions of its section to it, oldest first, as far as that month's challans reach (`deductionsToTie`); a
deduction the money left over cannot cover in full waits for the next challan, and a reversed one frees what it held.
The quarter's 26Q list (`GET /admin/accounts/tds/26q?quarter=`) then shows each deduction's `challanId`.

**Whether the company has to deduct (MC-01).** The sections a payment can deduct under are RS-TDS's entries in force on
the payment's day for the company's kind and deductor class (Settings › Company's kind: a proprietorship deducts as an
individual, a partnership or LLP as a firm, a company as a company), each with its duty this year from the entry's
deductor test (`tdsSectionsOn`): 194C, 194J, 194H, 194-I and 194A always for a firm, LLP or company, and for a
proprietor only when the preceding year's turnover (Settings › Company, confirmed each year for the whole PAN) crossed
RS-LIMITS' business or profession limit; 194M and 194-IB only for a proprietor with no duty under those, paid by PAN
(Forms 26QD and 26QC) with no TAN; 194-IA by PAN for anyone; 194Q from the buyer's own turnover; 194T for firms. A year
whose turnover is unconfirmed counts as owed. The TDS quote (`GET /admin/accounts/tds/quote`) gives `duty`: required or not, why,
and for a proprietor under the limits the preceding year, its confirmed turnover and the limits, for the words "not
required this year"; deducting by choice stays allowed. 194-IB is deducted once (`deductAt`): nothing before the
income-tax year's last month (`deferred`, and a payment carrying it is refused `tds_deducted_at_year_end`) unless the
tenancy ends with the payment (`tenancyEnds`), then the year's rent at its rate, never more than that payment. Only
the excess over a year's limit is taxed where the entry says so (194Q's `onExcess`), and a payee with no PAN pays the
section's own no-PAN rate or 206AA's from RS-TDS; with no such rule installed the payment is refused
(`tds_no_pan_rate_not_installed`). Salary TDS is payroll's and always applies.

**TDS a business customer deducted.** A business that deducts TDS from what it pays us is entered on the receipt: the amount and the section they deducted under (194Q first, then 194C, 194J, 194H, 194-O). The receipt then settles its orders by the money and the TDS together; its voucher adds TDS receivable (made at first use, under Loans and advances) debited and Customers credited by that much (`tdsDeductedPosting`), and the deduction is kept in `tdsReceivables`. Accounts › TDS payable lists the quarter's deductions under **Deducted from us** (`GET /admin/accounts/tds/receivable?from=&to=`), each ticked by hand once our 26AS shows it (`POST …/receivable/:id/26as`, with the day), or from the file: **Import 26AS or AIS file** takes the 26AS text file TRACES exports (unzipped; "^" between fields, Part I's deductors and their transactions) or the AIS's TDS details as CSV (its heading found by the amount and TDS columns), read in the browser (`POST …/receivable/import`, `readTdsStatement`). A row ticks a deduction of the same quarter, the same customer by name (a business keeps no TAN with us), the same section (or section 393 of the 2025 Act) and the same tax within ₹1, each once either way (`matchTdsStatement`); rows 26AS hasn't booked (status U or O), rows with nothing of ours and rows already ticked are listed with why. A file that is neither is refused (`tds_statement_unreadable`).

## Limitations

- A TDS deduction by a customer that never reaches Form 26AS has no rule for what happens next; it stays unticked in the **Deducted from us** list.

## Documents saved before the books took them

Accounts › Periods and locks shows the super admin a **Saved before the books took them** card: how many receipts, purchase entries, supplier payments, debit notes, refunds on debit notes and business receipts have no voucher yet. **Post them** posts each on its own date, in its own transaction, under the same key the inline posting uses, so a second press posts nothing new. A document the books can't take (a locked month, no bank account set, a missing ledger) is skipped and listed with why; no month is unlocked. Voided purchase entries and reversed payments net to nothing and are left out. A payment refunded later still counts: its money came in, and its refund voucher posts the way back.

Anyone else holding `accounts.lock` sees that only the super admin can do this (the API refuses with `catch_up_super_admin_only`).

## Periods and locks

Each month has a state per part of the books (sales, purchases, stock, cash, bank, payroll, journals, and receipts,
refunds and gift cards):

- **Open**: anyone with permission posts.
- **Closed for staff**: only holders of `accounts.lock` post, hand journals and documents alike (an expense bill, a
  purchase entry): the posting carries the signed-in person's permission. A background posting never does.
- **Locked**: nobody posts.

### Which part a voucher belongs to

One table decides it: `VOUCHER_SOURCES` in `packages/core-domain/src/ledger/voucher-sources.ts`, a record over the
closed list of voucher sources (`VOUCHER_SOURCE_TYPES` in `packages/contracts/src/ledger.ts`). A new kind of posting
does not compile until it is given its part there and how it is undone. Nothing is decided from a source's name.

| Part                                       | Sources                                                                                                                                                                   |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sales                                      | tax invoice, credit note and its cancel, customer debit note                                                                                                              |
| Purchases                                  | purchase entry and return, expense bill and its supplier credit note, self-invoice, payment voucher, supplier payment, fee invoice, advance set-off, input tax taken back |
| Stock                                      | stock adjustment, stock transfer                                                                                                                                          |
| Payroll                                    | pay run and its payment, bonus, advances, statutory payments                                                                                                              |
| Receipts, refunds and gift cards (`money`) | order payment, business receipt, refund voucher, credit note refund, PayPal refund, payment disputes, gift card sale, spend and lapse                                     |
| Bank                                       | bank line, bank transfer, deposit, withdrawal, gateway payout                                                                                                             |
| Cash                                       | cash move, cash sheet settlement, petty expense and refill, expense claim payment                                                                                         |
| Journals                                   | commission, depreciation, fixed assets, government corrections, GST set-off and challan, TDS challan, year close, import, convert                                         |

A voucher typed by hand goes by its kind and ledgers: a journal is a journal; a receipt, payment or contra is the
bank's when it touches a bank ledger, else the cash's.

### What a filed GST return shuts

A filed return shuts the vouchers that carry its GST lines, whatever their part: a line on an output tax ledger or a
sales ledger (GSTR-1 and GSTR-3B), or on an input tax or reverse-charge ledger (GSTR-3B), stamped with the filed
registration. Money with no GST (a receipt, a refund, a supplier payment) still posts on its bank day in a filed month;
only its own month lock stops it. The set-off and its challan, the year's closing entries and the opening import
restate nothing a return reported and are never shut by one.

Every voucher line is stamped with the GST registration its location falls under by the one rule the returns use (its
own link, else the home registration in the same State). Release step `0055-line-registration-stamps` gives the same
stamp to lines saved before.

### A late document

One rule, `lateDocumentPlan` in core, places every document's voucher:

1. The books keep the document's true day while that month is open for its part.
2. When only its input tax is caught by a filed return, the voucher still posts on the true day, with that tax on
   **GST input awaiting claim** (made at first use under Loans and advances). A second voucher, keyed `<key>:claim`,
   moves it to the input ledgers on the first day of the first month whose return is not filed.
3. Only when the month itself is shut, or the filed return covers output or reverse-charge tax, does the voucher post
   on the first open day, with the true day in its narration. The document keeps its own dates.

An automatic posting (a gateway payment, a gift card sold or lapsed) moves by itself. A person is refused with the
first open day in the refusal (`issues[0].params.bookOn`) and posts there by sending it back: `bookOn` in the body of
`POST /admin/expense-bills/:id/post` and in the purchase entry's post request.

### Who may reopen

- Taking a month out of **Locked**, to open or to closed for staff, is the Administrator's alone
  (`reopen_super_admin_only`); so is opening a month closed for staff.
- A month whose GST return is filed never leaves **Locked** for the sides that return shuts, not even for the
  Administrator (`reopen_gst_filed`).
- A locked month the Administrator reopened locks itself again at the end of that day (`reopenedOn` on the lock row).
- A change made on a row someone else changed meanwhile is refused (`period_lock_changed`).

**Lock a month** first lists what still needs doing in that month: draft vouchers dated in it, reversals due, stock counts still open and stock changes waiting for approval. Four more checks cover cash sheets still open or waiting for a manager, transfers still on the way, assets whose depreciation for the month isn't posted, and the month's payroll still to post (from the first payroll month). A lock may go ahead anyway.

**GSTR-3B.** The Periods screen shows whether each month's GSTR-3B is filed. Mark filed takes the ARN, the date and the portal's acknowledgement (`gstReturns`); from then on that month (a quarter's three months for a quarterly return) locks for that GSTIN in the parts the return covers (see [GST returns](./gst-returns.md#locks)), and vouchers there are refused with `gst_filed`. Periods are marked filed in order (audit 2 C-18): a GSTIN's GSTR-1, GSTR-3B, CMP-08 or GSTR-6 for a period is refused (`gst_earlier_period_unfiled:<month>`, the earliest one missing) while an earlier period of the same return is not marked filed, counted from the month the books start; IFF, PMT-06 and the yearly returns are not held to it.

Reopening a month needs a super admin and a reason. Every change is written to the audit log with the state before and after.

Every change to the books (vouchers posted or reversed, ledgers, groups and month locks) is kept in the audit log for eight years, in its own `books` tier.

## Document locks

`POST /admin/document-locks` gives a document to one person. The holder's page reports in every 30 seconds while they are active on it, and the lock ends when they leave the page or after two minutes without activity. Others read the document under a banner naming the holder and their role (`GET /admin/document-locks/:type/:id`), and may ask them to release it (`POST /admin/document-locks/ask-release`; the holder's page shows who asked). A super admin may take a document over. Requests and take-overs are logged in the document's edit log.

## Permissions

| Code                     | Allows                                                                                |
| ------------------------ | ------------------------------------------------------------------------------------- |
| `accounts.index`         | read the chart, vouchers, statements and periods                                      |
| `accounts.post`          | post and edit vouchers by hand (reversal also needs the Administrator role)           |
| `accounts.edit`          | add and change groups and ledgers, and set where money lands                          |
| `accounts.lock`          | close or lock months, post into a month closed for staff, and (super admin) Post them |
| `accounts_template.edit` | make, publish and install accounts templates                                          |

## API

| Method and path                                                                        | Purpose                          |
| -------------------------------------------------------------------------------------- | -------------------------------- |
| `GET /admin/accounts/chart`                                                            | groups and ledgers               |
| `POST /admin/accounts/chart/groups`, `POST …/chart/ledgers`, `PUT …/chart/ledgers/:id` | change the chart                 |
| `GET /admin/accounts/balances?on=`                                                     | each ledger's balance on a day   |
| `GET /admin/accounts/ledgers/:id/statement?from=&to=&locationIds=`                     | a ledger's statement             |
| `GET /admin/accounts/vouchers`, `GET …/vouchers/:id`                                   | vouchers                         |
| `PUT /admin/accounts/vouchers/:id`, `GET …/vouchers/:id/history`                       | edit into a new version; history |
| `GET /admin/accounts/vouchers/:id/tax-rate?date=`                                      | the rate an edit's tax is at     |
| `POST /admin/accounts/vouchers`, `POST …/vouchers/:id/reverse`                         | post and reverse                 |
| `GET /admin/accounts/periods`, `POST /admin/accounts/periods`                          | month states and locks           |
| `GET /admin/accounts/money-landing`, `PUT /admin/accounts/money-landing`               | where money lands                |
| `GET /admin/accounts/catch-up`, `POST /admin/accounts/catch-up`                        | what waits, and Post them        |

How these routes follow a person's locations ([the place guard](../backend/security-and-identity.md)):

- The chart, its changes and the periods grid are the whole company's and hold no figure; they open with their permission alone.
- Balances and a ledger's statement count only the locations the person may see.
- A voucher, its history and its tax rate open when the person may see one of its lines' locations. An edit or a reversal needs the person to work at every location the voucher has a line at; a new voucher's lines must be at locations they work at (`403 location_out_of_scope`).
- The voucher list, the drafts, locking and reopening months, marking a GST return filed, the lock checks, setting up the books, **Post them** and its count, and the TDS payable, challan, 26Q and receivable routes are the whole company's and need every location.
