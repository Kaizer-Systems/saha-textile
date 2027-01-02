---
title: Settlements
description: 'Payouts from payment gateways and card machines and cash-on-delivery remittances from couriers: importing a payout file, matching its rows to payments, what each payout posts, charges and their GST, money kept back, refunds taken out of a payout, the clearing ledgers and monthly fee invoices.'
status: implemented
audience: [backend, frontend, operator]
last_verified: '2027-01-02'
search_keywords: settlements payout gateway payout card machine payout courier COD remittance UTR import payout file CSV match order payment clearing ledger gateway clearing UPI and card clearing cash on delivery with couriers charges TDR MDR GST on charges kept back refund taken expected difference unsettled fee invoice match terminal ID card type
source_of_truth:
    - packages/contracts/src/settlements.ts
    - packages/core-domain/src/settlements/settlement-rules.ts
    - packages/core-domain/src/settlements/payout-paid.ts
    - packages/core-domain/src/ledger/gateway-clearing.ts
    - apps/api/src/banks/settlements.controller.ts
    - apps/api/src/banks/settlements.service.ts
    - apps/api/src/banks/payout-row-match.ts
    - apps/api/src/expense-bills/fee-invoices.ts
    - apps/admin/src/app/features/accounts/settlements
---

# Settlements

Money a customer pays through a payment gateway, on a card machine or to a courier at the door does not reach the bank at once. The gateway, the machine's bank or the courier holds it and later pays it out in one lump, less its charges. A settlement is one such payout. Accounts › **Settlements** imports the provider's payout file, matches each row to the payment it pays, and posts the payout so the bank, the charges and the clearing ledgers all agree with the provider's statement. Accountants use it at month end, before reconciling the bank.

## Terms

| Term            | Meaning                                                                                          |
| --------------- | ------------------------------------------------------------------------------------------------ |
| Provider        | Who holds the money and pays it out: a gateway, a card machine's bank or provider, or a courier. |
| Payout          | One transfer from the provider to a bank account, known by its reference (the bank UTR).         |
| Remittance      | A courier's payout of the cash it collected on delivery.                                         |
| Row             | One line of a payout file: a payment it pays, or a refund it takes back.                         |
| Gross           | What the customer paid.                                                                          |
| Charges         | The provider's fee on a row, and the GST on that fee.                                            |
| Kept back       | What a gateway held back from a payout to make up its balance after a dispute.                   |
| Refund taken    | A refund the gateway or machine paid out of this payout.                                         |
| Net             | What reached the bank: gross less refunds taken, charges, their GST and anything kept back.      |
| Clearing ledger | The ledger a payment waits in between the customer paying and the payout reaching the bank.      |
| Fee invoice     | The provider's monthly tax invoice for its charges.                                              |

## The three kinds of payout

| Kind           | Tab             | Rows are matched to                                                    | Clears                                                              |
| -------------- | --------------- | ---------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `gateway`      | Gateway payouts | The order payment, by the gateway's own payment id or the order number | The clearing ledger each payment landed in                          |
| `cod`          | Courier COD     | The order's cash-on-delivery payment, by the order number              | The courier's own clearing, else **Cash on delivery with couriers** |
| `card_machine` | Card machine    | A store's or a machine's card sales on the batch's sales day           | The machine's own clearing, else **UPI and card clearing**          |

## The clearing ledgers

A payout is the second half of a payment. The first half posted when the customer paid: the clearing ledger was debited and the customer credited. The payout credits the same clearing ledger and debits the bank.

| Ledger                                                | Role                            | Holds                                                                                    |
| ----------------------------------------------------- | ------------------------------- | ---------------------------------------------------------------------------------------- |
| Payment gateway clearing                              | `gateway_clearing`              | Gateway payments of a gateway with no bank set on Settings › Payment methods             |
| CCAvenue clearing, Razorpay clearing, PayPal clearing | `gateway_clearing_<gateway>`    | One gateway's payments, once that gateway has a bank; made at first use                  |
| UPI and card clearing                                 | `upi_card_clearing`             | UPI and card money typed in the admin, and card machines without a clearing of their own |
| Cash on delivery with couriers                        | `cod_receivable`                | Cash a courier has collected and not remitted                                            |
| A payment method's own clearing                       | `payment_method_clearing_<key>` | One machine's, courier's or method's money; made at first use                            |

They sit under Current assets, the methods' and gateways' own in the group **Money on its way to the bank**. A clearing ledger with a balance at month end is money the provider still holds. Where each way of paying lands is set on Settings › Payment methods and Settings › Where money lands ([Payment methods](./payment-methods.md), [General ledger](./general-ledger.md#where-money-lands)).

## The Settlements screen

Accounts › **Settlements** (`/accounts/settlements`) opens for anyone with `accounts.index` who has every location. It has four tabs: **Gateway payouts**, **Courier COD**, **Card machine** and **Fee invoices**.

Each payout tab lists the period's payouts:

| Column          | Shows                                                                                   |
| --------------- | --------------------------------------------------------------------------------------- |
| Payout          | The provider, the UTR and the day                                                       |
| Orders          | How many rows the payout has                                                            |
| Gross           | What customers paid                                                                     |
| Refund taken    | Refunds taken out of the payout (gateway and card machine tabs)                         |
| Charges + GST   | The provider's fee and its GST                                                          |
| Paid to bank    | The net                                                                                 |
| Matched         | "3 of 3": rows matched to a payment                                                     |
| Machines, Store | The card machine tab: the machines matched and each machine's store on the payout's day |

- **Differences** shows only payouts whose charges differ from what their payments were expected to cost, with the count on the chip.
- The card machine tab has a store filter.
- Above the gateway table, a line counts gateway payments received 7 to 90 days ago that no payout has paid, or has paid only in part: "Paid through the gateway, but not paid out or only in part after 7 days". Each shows what is still to come and, for one paid in part, "₹600.00 paid out so far".
- A payout opens in a pop-up: its rows with the order each was matched to, what was expected, **Print** and [**Undo**](#undoing-an-imported-payout). A payout that was undone stays in the list, marked **Undone**.

## Importing a payout file

You need `accounts.edit`, and you must work at the bank account's location and at the store the payout books at.

1. Download the payout or settlement report from the provider's dashboard as CSV. Save an Excel file as CSV first.
2. On Accounts › **Settlements**, press **Import payout file**.
3. Choose **Payout from**: Gateway payouts, Courier COD or Card machine.
4. Pick the provider under **Which**: the gateways, card machine providers or couriers set up on Settings › Payment methods. Picking one fills **Paid into**; a gateway's file starts on the first gateway. A provider with no row there is named by **Another provider: type its name**. For a store's own card machine with no provider set up, choose the **Store**.
5. Check **Paid into**, the bank account the payout reached. For a gateway it starts at the gateway's own bank.
6. Choose the file. The columns are guessed from the headings; correct any that are wrong.
7. Press **Next**. **Import payout file · Check** shows each payout with its rows matched.
8. Read the check, then press **Import**.

### The columns

The browser reads the file. The heading row is the first row with three or more filled cells, and each field's column is guessed from the heading's words:

| Field                    | Guessed from headings such as                                | Needed                |
| ------------------------ | ------------------------------------------------------------ | --------------------- |
| Payout reference (UTR)   | UTR, Settlement ID, Payout ID, Remittance ref, Withdrawal ID | yes                   |
| Payout date              | Settlement date, Payout date, Date                           | yes                   |
| Payment or order         | Tracking, Order no., AWB, Txn ID, Payment ID, Batch no.      | yes                   |
| Amount                   | Gross, COD amount, Txn amount, Amount                        | yes                   |
| Charges                  | Fee, Charge, Commission, TDR, MDR                            | no                    |
| GST on charges           | GST, Tax                                                     | no                    |
| Card sales date          | Txn date, Sales date, Batch date                             | card machine          |
| Terminal ID              | Terminal, TID                                                | card machine          |
| Card type                | Card type, Network, Scheme                                   | card machine          |
| Kept back by the gateway | Balance recovery, Reserve, Withheld, Hold                    | gateway               |
| Refund taken             | Refund, Chargeback refund                                    | gateway, card machine |
| Payment or refund        | Txn type, Transaction type                                   | gateway, card machine |

Days and amounts are read by the same reader as bank statements.

### Payouts that wait

A payout is imported with all its rows or not at all. While one of its rows cannot be counted, the whole payout waits: the page names it, with the numbers of the rows that hold it back, and the other payouts of the file are imported. Correct those rows in the file and choose it again; payouts already in the books are skipped.

| A row holds its payout back when                        | Because                                                                                                                                                                                                                                                        |
| ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Its day, an amount or its payment cannot be read        | The payout would be booked without it, too small                                                                                                                                                                                                               |
| It is not in rupees                                     | A file may have a column for the currency (**Currency**, **Txn Currency**). It is found by its heading, and there is nothing to pick. An empty cell counts as not in rupees. With two such columns, both must say rupees. A file without one is read as rupees |
| Its amount is below nothing in a courier's file         | It is a deduction, never money the courier collected                                                                                                                                                                                                           |
| Its charge, GST, kept-back amount or refund is a return | It has the other sign than the file's others, so it is money given back                                                                                                                                                                                        |

Files write a charge with or without a minus. The sign that most payments' charges have is the one that takes money off, or most rows' where no payment has a charge. When both signs are equally frequent, neither can be told, and every payout with a charge waits.

A row without a payout reference is left out and named by its number: that money is not paid out yet. When the day's heading says that the money was paid out on it (**Settlement date**, **Payout date**, **Remittance date**) and the row names a payment on the day of a payout, it was paid out that day, but the file doesn't say in which payout. Every payout of that day waits then. A plain **Date** may be the day of the sale, so there nothing waits.

Some files name a payout only on its first row, for example a sheet whose payout cells were joined before it was saved as CSV. When no payout reference of the file stands on two payments, nothing tells the rest of such a payout from money that is not paid out yet. A payout with a payment without a reference under it waits then, and the page names those rows. When the file's first payment has no reference either, the file may name each payout on its last row: a payment without a reference then holds back the payout above it and the one below it. Fill in the reference on each row of the payout, or take the rows that are not paid out yet out of the file, and choose it again. A note without money holds nothing back. When a reference does stand on two payments, the file names it on every row, and a row without one is only left out.

A total line and the heading said again are no payments. They are left out and named by their numbers, also where a total carries the payout's reference or stands in the payment's column. A total with a payout's reference is checked: when it says another sum than the payout's rows above it, in its amount or in a charge, one of them is missing and the payout waits. Its amount may have the refunds taken off or not.

The API refuses an amount below nothing. It can't tell the rest from the rows it is sent: they carry no currency, and a row left out is not among them.

Rows with the same payout reference make one payout, dated by its latest row (`payoutsOf`). A file is refused whole, and
nothing of it is imported, when a new payout in it is dated:

- after today, or for card sales after today (`date_after_today`);
- before the books start (`date_before_books`): that money is in the bank's opening balance;
- before the money it pays was taken, by the day of a row's card sales or of the payment it was matched to
  (`date_before_event`). When the payment's own day is the wrong one, it is taken back on the order and entered again.

### How a row finds its payment

| Kind         | Tried first                                                           | Then                                                                             |
| ------------ | --------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Gateway      | The gateway's own payment id (CCAvenue and PayPal)                    | The order number: the order's money taken through the gateway, by UPI or by card |
| Courier      | —                                                                     | The order number: the order's cash-on-delivery payment                           |
| Card machine | The terminal ID, to the machine and its card sales on the batch's day | Without a provider picked: the store's counter card sales on that day            |

By order number, only money that was taken counts: a payment that is received, refunded or part refunded, never one that is pending, failed or void. Among an order's payments, the one for the row's own amount is taken first, and one still waiting in a clearing ledger before one that landed straight in a bank or cash ledger.

A card machine batch's sales day is the file's card sales date, or else the day before the payout (`cardSalesDay`).

### The check

The check lists each payout: the provider and UTR with its day, **Paid into** and **Reached the bank**, then its rows with Gross, Refund taken, Charges, GST and Net. Under each row is what it was matched to:

| Line                                                       | Meaning                               |
| ---------------------------------------------------------- | ------------------------------------- |
| Payment, matched by the gateway's id                       | Found by the gateway's payment id     |
| Payment, matched by the order number                       | Found by the order                    |
| Payment, not matched (red)                                 | No payment found; the row still posts |
| Refund, matched to RF/… or CN/…                            | A refund row tied to its refund       |
| Refund, matching no refund made here (red)                 | The file cannot be imported           |
| Card sales of 11 Nov / No card sales on 12 Nov: not posted | A card machine batch                  |
| Already paid out: ₹1,000.00 of ₹1,000.00 (…) (red)         | A payment paid out again: see below   |

**We expected** and **Difference** appear for a file whose payments said what they would cost. A payout imported before reads "Imported already: skipped", with the provider's name and the day it was imported under when they differ from this file's.

### A payment paid out again

A row may pay its payment only what is left of it. What payouts paid so far is added up from the payouts in the books each time it is asked (`paidOutOf`); no total is kept on the payment. The payouts before it in the same file count too.

| The row                                                     | The check                                                                  |
| ----------------------------------------------------------- | -------------------------------------------------------------------------- |
| Pays the payment, or the rest of one paid in part           | Nothing to say                                                             |
| Is a refund or a chargeback taken off later                 | Nothing to say: a refund row pays no payment                               |
| Pays more than is left                                      | Says what is paid and by which payouts, what is left and what the row pays |
| Pays a foreign payment whose rate the gateway told (PayPal) | Compared in the payment's own currency at that rate                        |
| Pays a foreign payment whose rate was never told            | Its first payout says what it came to; a second one is asked about         |

A payout with such a row is left out of the import until the person ticks **Import this payout all the same** under it, which is right only when the money did reach the bank (a dispute the gateway paid back, a payment recorded too low). The answer names the payouts left out under `paidBefore`, and the audit row of one that was chosen names its orders (`paidBeyond`).

The tick holds for what was shown. Each payout is asked again where it is written, after the import has taken the payments it pays (`claimForPayout`, a write on the payments themselves), so of two files that pay one payment at the same moment the second sees what the first paid and is left out.

### What Import does

For each payout not imported before, in its own transaction:

1. posts one receipt voucher on the payout's day, with source `settlement` and the UTR as its number;
2. saves the payout with its rows (`settlements`);
3. writes `settlement.import` to the audit log, with the provider, the UTR, the net and how many rows matched.

The answer lists the payouts `saved`, those `skipped` as already imported, the card machine payouts left `unmatched`, and those left out because they pay a payment again (`paidBefore`). A card machine payout with a batch that has no card sales on its day is never posted; it is named after the import.

Importing the same file twice posts nothing the second time, however its provider is named. A payout is known by its reference in two ways, and one payout only may hold each (`payoutHolds`, kept in `settlements.holds` under a unique index):

- its reference **at the bank account it reached**, so the same transfer is not booked again under another provider;
- its reference **from its gateway or its provider's row**, so the same payout is not booked again into another bank account.

The provider's name is only what the screens show: "CCAvenue", "ccavenue" and "CC Avenue" are one gateway, and a row given another name is still the same row (`payoutPayer`). Two imports of one file at the same moment make each payout once: the second finds its references held and answers with the payout under `skipped`. The voucher and the payout are saved in one transaction. Before the books are set up, a payout is saved without a voucher.

## What a payout posts

| Ledger                              | Debit              | Credit                                 |
| ----------------------------------- | ------------------ | -------------------------------------- |
| The bank account                    | Net                |                                        |
| Charges                             | The provider's fee |                                        |
| Input GST                           | GST on the fee     |                                        |
| The clearing ledger of each payment |                    | Gross less kept back and refunds taken |
| Payouts not matched (Suspense)      |                    | The same, for rows with no payment     |

`settlementRows` builds the lines:

- **Charges** go to the ledger set on the provider's row in Settings › Payment methods. Without one: Payment gateway charges for a gateway, Courier charges for a courier, Bank charges for a card machine.
- **GST on charges** follows the State of the supplier who sends the provider's fee invoice: IGST when it differs from the booking location's State, CGST and SGST when it is the same (the odd paisa goes to CGST). With no supplier named: IGST for a gateway or courier, CGST and SGST for a card machine.
- **Clearing.** A gateway payout clears each row from the ledger its payment's receipt landed in; a row with no receipt clears from the gateway's own clearing, else from where gateway money lands. A provider's card machine payout clears each machine's own clearing, else UPI and card clearing. A courier's payout clears the courier's clearing, else Cash on delivery with couriers.
- **A row with no payment** clears nothing, as nobody knows whose money it is. It goes to [Payouts not matched](#a-row-that-matches-no-payment).
- **Where.** The voucher is booked at the store picked, else the bank account's location, else the default stock location.

### Worked example

A gateway payout of 4 June, UTR `HDFC0604A1`, pays two orders:

| Row        | Gross     | Charges | GST    | Net       |
| ---------- | --------- | ------- | ------ | --------- |
| ORD-1042   | ₹4,000.00 | ₹80.00  | ₹14.40 | ₹3,905.60 |
| ORD-1043   | ₹2,500.00 | ₹50.00  | ₹9.00  | ₹2,441.00 |
| **Payout** | ₹6,500.00 | ₹130.00 | ₹23.40 | ₹6,346.60 |

It posts Bank Dr ₹6,346.60, Payment gateway charges Dr ₹130.00, Input IGST Dr ₹23.40, the gateway's clearing Cr ₹6,500.00. The bank statement's line of ₹6,346.60 carries the same UTR, so reconciling matches it by reference.

## Special rows

### A row that matches no payment

A gateway's or courier's row whose payment is not found still reached the bank, so its payout is booked whole. The row's money, less what was kept back, waits in the ledger **Payouts not matched** under Suspense, made the first time one is booked (`PAYOUTS_NOT_MATCHED`). The row keeps the amount as `waiting`, and the payout keeps the sum of what still waits as `waitingPaise`, written in the same step. The year's check on suspense counts the ledger.

The hourly timed job `payout-row-match` (`payout-row-match.ts`) looks for the payment again in the same way as the import. Once it is recorded, one step (`SettlementsService.matchWaiting`):

1. posts a journal dated that day: Payouts not matched Dr, the clearing ledger the payment waits in Cr. Its key is `settlement:<id>:row<n>`, so a row is cleared once;
2. saves the row with its order, its payment and the entry, and the payout's matched count, expected charges and `waitingPaise`, only over the copy that was read;
3. writes `settlement.rowMatched` to the audit log.

The payout's own entry never changes. Undoing the payout turns these entries round with it.

A row goes on waiting when its payment landed straight in a bank or cash ledger, or when payouts have already paid that payment in full. Nothing is cleared while the ledger holds less than its rows say still waits: a person has then moved some of the money out with an entry of their own, and clearing a row could move it twice. The job's run row says so.

### Money a gateway keeps back

After a dispute takes money out of a gateway's balance, the gateway may keep back part of a later payout to make the balance up. The dispute already took that money out of the clearing ledger. The payout therefore credits the clearing with gross less what was kept back, and the bank is debited with exactly what its statement shows. Only gateway files carry it (`settlement_kept_back_gateway_only`).

### Refunds taken out of a payout

A gateway or a card machine may pay a refund out of its next payout. The file then holds refund rows. A row is a refund row when its **Refund taken** column holds money, its **Payment or refund** column says refund, or its amount is below nothing. A refund row has no gross; its charges and GST are the fee on the refund.

Each refund row is matched to its refund:

1. the refunded payment by the gateway's payment id, else the order by its number;
2. among that order's refunds made through the same gateway or on the machine: a refund voucher (RF/…) that was refunded, or a credit note (CN/…) that was paid back;
3. the one whose books entry paid out exactly the row's amount, and that no earlier payout or other row of the file has taken.

The row keeps the refund (`refundDocument`) and no `paymentId`, so the refunded payment is never read as paid by this payout. The refund was already taken out of the clearing when it posted, so the payout clears that ledger by that much less.

A refund row that matches nothing stops the import (`settlement_refund_unmatched`, naming the payout and the row): make the refund in the app first, then import again. A courier's file takes no refunds (`settlement_refund_gateway_or_machine`), and a row is a payment or a refund, never both (`settlement_row_payment_or_refund`).

### A payment that is already in hand

Where money lands lets UPI land straight in a bank account or a cash ledger. That money is in hand and is part of no payout. Import refuses a payout while one of its rows pays such a payment (`payout_payment_in_hand`, naming the order and the payout), so the same money never reaches the bank twice.

## Expected charges and differences

A gateway payment records what it should cost when it is taken (`expected`: charges, GST on them and net), from the gateway's own record or from the charges agreed on Settings › Payment methods. A PayPal payment's charges are PayPal's own fee in rupees, and what PayPal's exchange rate brought above or below the order's rupee value is kept beside it as its own figure (`exchangePaise`), never inside the charges; a payout row has no column for it, so it reaches the payout as a difference. A card machine row's expected charges are read at the rate typed for its way of paying, which the file's card type names (`machineWayOf`): UPI on the machine, a credit card, an international card, and anything else a debit card. A way with no rate typed expects nothing.

Each matched row carries `expectedChargesPaise`, and the payout keeps `expectedPaise`, `differencePaise` and `differingRows` (`payoutExpectation`). A difference never stops an import: the books always take the fee the file shows. The **Differences** chip is the list to take up with the provider.

## Fee invoices

A provider's monthly tax invoice confirms the charges its payouts already booked, and it is what the input credit is claimed on: once matched, it is the bill that the provider's GSTR-2B line finds, and GSTR-3B claims its GST once ([GST returns](./gst-returns.md#what-books-input-tax)). Until then the return lists the month's GST as waiting for its invoice. The **Fee invoices** tab holds one invoice per provider and month.

1. Press **Add a fee invoice**.
2. Choose the **Provider**: a card machine provider or a courier inside its method, or a gateway's own row. The provider must name the supplier who invoices it on Settings › Payment methods.
3. Type the **Month**, **Their invoice no.** and its date.
4. Type each line from the invoice and say how it was paid:

| How it was paid       | `how`             | What Match does with it                                                        |
| --------------------- | ----------------- | ------------------------------------------------------------------------------ |
| Kept from payouts     | `keptFromPayouts` | Compares it with what the month's payouts booked and posts only the difference |
| Debited from our bank | `debitedFromBank` | Posts the charge and its GST against that bank                                 |
| To be paid            | `toBePaid`        | Makes a posted expense bill of the supplier, paid like any bill                |

A charge to be paid becomes a bill line at the GST rate it was billed at: the rate `RS-GST` has in force on the
invoice's date at which the charge gives the GST typed (exact on an inter-State invoice, within one paisa in-State,
where the two halves round apart). The rate is never worked out by dividing the two amounts. A line whose two amounts
fit no rate in force is refused at Save and at Match (`fee_invoice_gst_not_a_rate`, naming the line, the day and the
rates), so they are checked against the provider's invoice.

5. Save. The row reads **To match**, beside "Our books: … from n payouts".
6. Press **Match**. It posts once and the row reads **Matched**. The expense bill for charges to be paid is saved together with its note on the invoice, so when posting it is refused (a closed month), the next Match goes on with that bill and makes no second one.

**Undo the match** on a matched row (`POST /admin/accounts/fee-invoices/:id/unmatch`, `accounts.edit`, with a reason) turns round what the match posted, with the write-off of its credit if that was lost, and puts the invoice back to **To match**, so it can be matched again; its next match posts under new keys (`matchRun`). It is refused while the expense bill it made for charges to be paid is still posted (`fee_invoice_bill_stands`: cancel that bill on its own page first), once the month's GST return is filed (`undo_gst_filed`), and while a bank line is matched to its bank entry (`undo_bank_matched`).

**A gateway's fees on disputes and PayPal refunds** are already in the books with those entries. They count as booked beside the month's payouts (`InputTaxDocuments.gatewayFees`), so type them as **Kept from payouts**: Match then books nothing for them.

**A bank's own invoice.** Banks send a GST invoice for their charges too. Under **Provider** pick the bank account, and under **Fee invoices from** the supplier the bank is, with its GSTIN. The charges are in the books already, from the account's statement and from money received from abroad, so the lines don't ask how they were paid, and **Match** moves no money:

- The invoice's total must be what the account paid in charges that month, GST included; otherwise Save and Match are refused with both amounts (`fee_invoice_bank_total_differs`). Accept the month's bank charges on the statement first.
- Where the split differs (a charge booked without its GST, or IGST in place of CGST and SGST), the difference posts once between Bank charges and the Input ledgers (`bankInvoicePosting`).

It is kept as `methodRowId: 'bank:<ledger id>'` (`bankInvoiceOf`), one for each account and month, and counts at the location its charges are booked at. Undoing the acceptance of a statement line does not look at the invoice: undo the invoice's match first.

**Once in the books.** The invoice's number is checked against the [register of supplier papers](../admin/purchases-and-stock.md#one-register-of-supplier-papers) at Save and held from Match until the match is undone, so it can't also stand as an expense bill, a purchase entry or a petty cash bill (`bill_seen_before`). With charges to be paid, the expense bill it makes holds the number.

The difference between the invoice's kept charges and what the payouts booked posts against the provider's clearing, each side by its own sign (`feeAdjustmentPosting`). The GST split follows the supplier's State against the booking location's. See [Payment methods](./payment-methods.md#fee-invoices-and-charges).

## After importing

- **Reconcile the bank.** The payout's voucher carries its UTR, so the bank's payout line matches it by reference ([Bank accounts](./banks.md#reconciling)).
- **On the order.** Each gateway payment on an order's page shows what it should bring, then the payout that paid it and, once the payout's bank line is accepted, the day of that line.
- **Money paid to a gateway.** When a gateway makes up its balance by debiting the bank, the bank line is accepted as money paid to that gateway: the gateway's clearing Dr, the bank Cr ([Bank accounts](./banks.md#money-paid-to-a-gateway-from-the-bank)).
- **Chase what is unpaid.** The line above the gateway table lists payments no payout has paid after 7 days, or has paid only in part.

## Undoing an imported payout

A payout imported by mistake (the wrong file, the wrong bank account) is undone on its own pop-up: **Undo**, with a reason (`POST /admin/accounts/settlements/:id/undo`, `accounts.edit`, at the payout's location). In one transaction its entry is turned round on the day of the undo, the payout is marked undone with who, when and why, and the references it held are let go. Its payments then wait for a payout again and its file can be imported again. Pressed twice, or by two people at once, it is one undo.

It is refused:

- like [every document's undo](./general-ledger.md#how-a-documents-entry-is-undone): while its bank line is matched, once the GST return holding its input tax is filed, or when the day of the undo is in a locked month;
- while a fee invoice of its provider is matched for its month (`settlement_fee_invoice_matched`): what that match posted rests on this payout's charges. Undo the match first.

An undone payout counts nowhere: not as paying a payment, not in what a month's payouts booked for a fee invoice, not under **Differences**.

## API

| Method | Path                                       | Permission       | Does                                                  |
| ------ | ------------------------------------------ | ---------------- | ----------------------------------------------------- |
| GET    | `/admin/accounts/settlements`              | `accounts.index` | A kind's payouts in a period, counts, and `unsettled` |
| GET    | `/admin/accounts/settlements/:id`          | `accounts.index` | One payout with its rows                              |
| POST   | `/admin/accounts/settlements/preview`      | `accounts.edit`  | The file's payouts with rows matched; saves nothing   |
| POST   | `/admin/accounts/settlements`              | `accounts.edit`  | Import: save and post each payout not imported before |
| POST   | `/admin/accounts/settlements/:id/undo`     | `accounts.edit`  | Undo one imported payout, with a reason               |
| GET    | `/admin/accounts/fee-invoices?month=`      | `accounts.index` | Fee invoices of a month, or all                       |
| GET    | `/admin/accounts/fee-invoices/booked`      | `accounts.index` | What a provider's month of payouts booked             |
| POST   | `/admin/accounts/fee-invoices`             | `accounts.edit`  | Save a fee invoice as typed                           |
| POST   | `/admin/accounts/fee-invoices/:id/match`   | `accounts.edit`  | Match: post what the invoice still has to             |
| POST   | `/admin/accounts/fee-invoices/:id/unmatch` | `accounts.edit`  | Undo the match, with a reason                         |

The list covers every location's payouts and needs every location. A payout's own page follows its location. Preview and import need the person to work at the bank account's locations and at the `locationId` named ([the place guard](../backend/security-and-identity.md)). Saving and matching a fee invoice need every location.

The body of preview and import is `SettlementImportWrite`: `kind`, `provider`, `bankAccountId`, `fileName`, up to 5,000 `rows`, `methodRowId` (the row picked under **Which**; without it a gateway is known by the name typed) and, for a card machine without one, `locationId`. `acceptedPayouts` holds the `accept` of each payout ticked on the check step. Amounts are in paise.

### Refusals

| Code                                   | Meaning                                                                  |
| -------------------------------------- | ------------------------------------------------------------------------ |
| `bank_account_not_found`               | The bank account does not exist (404)                                    |
| `location_unknown`                     | The store named is not an active location                                |
| `settlement_store_needed`              | A card machine import names neither a store nor a provider               |
| `settlement_empty`                     | A payout has no money in it; `payoutReference` names it                  |
| `settlement_net_negative`              | More is taken off a payout than it held; `payoutReference` names it      |
| `settlement_kept_back_gateway_only`    | A kept-back amount on a courier's or card machine's file                 |
| `settlement_row_payment_or_refund`     | A row is both a payment and a refund                                     |
| `settlement_refund_gateway_or_machine` | A refund row on a courier's file                                         |
| `settlement_refund_unmatched`          | A refund row matches no refund made here; `payoutReference`, `reference` |
| `payout_payment_in_hand`               | A row pays a payment whose money already landed in a bank or cash ledger |
| `books_need_a_location`                | No location to book the payout at                                        |
| `settlement_not_found`                 | The payout does not exist (404)                                          |
| `settlement_fee_invoice_matched`       | An undo while its provider's fee invoice of the month is matched         |
| `fee_invoice_not_a_provider`           | The row picked is not a provider that pays out                           |
| `fee_invoice_needs_supplier`           | The provider names no supplier who invoices it                           |
| `fee_invoice_bank_needed`              | A line debited from the bank names no bank                               |
| `fee_invoice_month_taken`              | The provider already has an invoice for the month (409)                  |
| `fee_invoice_ledger_needed`            | Charges still to be paid need a charges ledger on the provider's row     |
| `fee_invoice_gst_not_a_rate`           | A charge to be paid whose GST is that charge's at no rate in force       |
| `fee_invoice_matched`                  | The invoice is already matched (409)                                     |

## Collections

| Collection    | Holds                                              | Kept unique by                     |
| ------------- | -------------------------------------------------- | ---------------------------------- |
| `settlements` | One payout with its rows, totals and voucher       | each reference in `holds`, by kind |
| `feeInvoices` | One provider's invoice for a month, with its lines | `methodRowId`, `month`             |

## Extending

- **A provider whose file uses other headings.** Add the words to `GUESSES` in `apps/admin/src/app/features/accounts/settlements/payout-columns.ts`. The person can always set a column by hand, except the currency's (`NAMES_A_CURRENCY`).
- **A gateway matched by its own payment id.** Add it to `GATEWAY_CLEARING` in `packages/core-domain/src/ledger/gateway-clearing.ts`, whose ids also say which gateway a typed name means (`gatewayNamed`).
- **Another kind of payout.** Add it to `SettlementKind`, give `settlementRows` its lines, say what its rows pay in `PAID_OUT_BY`, and add its tab.

## Limitations

- The file is CSV only; a spreadsheet is saved as CSV first.
- A card machine's payout names no payment, only a day's card sales, so a batch paid out twice under two references is not noticed.
- A row that matches no payment is cleared only when its payment is recorded. No screen lists the rows that wait, or lets a person choose the payment of one.
- Payouts imported before 2 January 2027 credited such a row to the provider's clearing, and they stay as booked.
- A saved fee invoice cannot be edited or deleted from the screen.
