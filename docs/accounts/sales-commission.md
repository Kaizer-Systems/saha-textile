---
title: Sales commission
description: Every counter bill names its salesman. While Sales commission is on for the business and the shop, the bill earns that salesman commission by a rule set, held until its pay date, paid by payroll once, taken back on a return, and booked on the sale day.
status: implemented
audience: [backend, frontend, operator]
last_verified: '2027-01-02'
search_keywords: salesman sold by sales commission commission rule set rule builder where commission rules apply switch shop exception designation on hold pay date return window take back credit note payroll payslip statement my commission full and final settlement written off commission payable on hold try it on a sale test sale
source_of_truth:
    - packages/contracts/src/commission.ts
    - packages/contracts/src/rule-builder.ts
    - packages/core-domain/src/commission
    - packages/core-domain/src/rule-builder
    - packages/core-domain/src/payroll/commission-earning.ts
    - packages/adapters-db-mongo/src/repositories/commission.repository.ts
    - packages/adapters-db-mongo/src/once-per.ts
    - apps/api/src/commission
    - apps/api/src/counter/counter-sales.service.ts
    - apps/api/src/payroll/payroll.service.ts
    - apps/api/src/returns/returns.service.ts
---

# Sales commission

Every counter bill names one salesman, whether Sales commission is on or off, so reports always know who sold what. Commission is worked out only while Sales commission is on for the business and the shop's own switch is on. It is earned on the bill, held until its pay date, paid by the payroll of the month that date falls in, and taken back when the pieces come back.

## The salesman on a counter bill

A counter sale needs a salesman: one of the counter shop's own staff, on the payroll that day (joined, not left). The server refuses a sale without one (`counter_salesman_needed`) and one naming anyone else (`counter_salesman_not_here`). The Sold by list (`GET /admin/counter/salesmen`) therefore offers only that shop's staff, searched by name or employee code.

The bill keeps the salesman's employee id, name and employee code, and whether commission was on when the bill was made (`Order.salesman`). These are copies kept as issued on purpose: a later rename, transfer or switch never changes a bill. The tax invoice prints the name on its Salesman line (Settings › Document formats, ticked on the three starter formats). Orders not made at a counter have no salesman and leave the line out.

An exchange's new bill takes the salesman picked, else the old bill's.

## Rule sets

Rule sets are made and changed on Settings › Commission rules. A commission rule set is built from the same blocks as a shipping rule set (`packages/contracts/src/rule-builder.ts`, `packages/core-domain/src/rule-builder`): conditions joined by and / or, If / Then / Otherwise, and Choose by value with its bands. The fields, values and results are commission's own.

- **Fields** read the line (category, main category, product, taxable value, selling price, MRP, discounted, discount %, sale event, sold by, quantity), the bill (value, pieces, paid by, buyer has a GSTIN, shop), the salesman (designation, department, person, months since joining) and the month (day of the week, sale date, the salesman's sales this month).
- **Prices are per piece, or per metre for cloth.** The selling price and the MRP a rule reads are for one piece, or for one metre of cloth sold by the metre, never for the tenths of a metre a cut is counted in. The bill, Try it on a sale and the saved test sales read them the same way, so the same goods give the same rupees in each.
- **Sale event is the sale that set the line's price.** A bill line names it when the sale's price is what was charged, a set's pieces included ([What an order keeps of the sale](../business-flows/events.md#what-an-order-keeps-of-the-sale)). A line sold at a business's own price while the sale ran, and any bill from before lines kept it, is on no sale event.
- **A line can have no MRP.** A bill line keeps an MRP only when it is above the price charged, so a piece sold at exactly its MRP has none. Such a line is in none of the bands of a Choose by value on MRP, so that block needs its **Otherwise** before the rule set can be made active (`bands_value_missing`). Which facts can be missing is kept beside the facts themselves (`CAN_BE_EMPTY` in `packages/core-domain/src/commission/facts.ts`: the MRP, the main category and the sale event), and MRP is the only one of them a band can read.
- **Values are picked, never typed as ids.** A category, a shop, a designation, a person, how the bill was paid and the day of the week come from lists. A product and a sale event come from a dropdown whose search box asks the server (products by name or SKU, sales by name); what a rule set already names stays in the list under its own name, and the plain-words summary reads by that name. The two lists open for whoever may write commission rules (`payroll.edit` or `payroll.post`, what the rule set writes ask) as well as for `product.index` (or `event.index`): the product list route (`GET /admin/catalog/products`) and the events list route (`GET /admin/events`) take any of them. A reader with none of these gets no product (or sale event) list and the box takes the id as text. The names of the products and sales a rule set already holds come from the same two lists, asked for by their ids (`ids`, up to 50 at a time). A product or a sale event that has been deleted is shown as such in words, in the dropdown and in the summary. Try it on a sale picks its products from the same kind of dropdown, live products only.
- **A result** is a percentage of the line's taxable value, a rupee amount per line or per piece, or nothing, with when it is paid: in the month of the sale, or a number of days after it.
- **After the lines**: the lines are added up, or only the highest line counts; then at most, at least and round-down adjustments on the bill's total, shared back over the lines.
- **Leaves out**: GST (the taxable value is before GST) and pieces taken back always; pieces on a sale event and pieces sold more than a set % below MRP when the set says so.

Pre-made rule sets are locked; a business copies one and changes the copy. A draft is saved against the revision it started from. Making a draft active runs the checks and every saved test sale, asks for each changed test sale to be accepted, and writes a new version: a version is never changed afterwards, and each commission entry names the version that worked it out. Try it on a sale works a body out on real products, priced as the counter prices them, without saving anything.

## Where commission rules apply

Where commission rules apply, a page of Settings › Commission rules (`/setting/commission-rules/where`), holds the switch, each shop and the exceptions.

- **Sales commission**, the switch for the whole business. Turned off, nothing new is worked out; what was already earned stays on the statements and payroll pays it on its dates. Who turned it, and when, is kept.
- **Each shop** has its own switch and its rule set. A shop turned on needs a rule set with an active version. Shops are the active places with a day-sheet cash box.
- **Exceptions** give one person, or a designation, their own rule set or no commission, at every shop or one shop. A person's exception wins over a designation's, a designation's over the shop's rule set, and one for this shop over one for every shop. A change is saved only over the exception its pop-up was filled from (`expectedUpdatedAt`); one somebody else changed meanwhile stays, and the older pop-up is refused. An exception keeps the person or designation it was made for; a request that names another one is refused (`exception_target_fixed`).
- **A rule set that a shop or an exception uses can't be deleted** (`rule_set_in_use`). One that is picked at the same moment as its deletion either stays, or that save is refused with `rule_set_not_active`.

The version in force on the sale day is the newest active version whose dates cover that day. The two days are picked in one box: any past day, or ahead as far as the planning horizon ([Date rules](../admin/date-rules.md)), the end on or after the start; with **No end** a version runs until another takes its place, and an empty box is no start and no end. A draft may hold any days: **Save and make active** judges them, on the page and in the API. A condition on the sale date names any day, and **Try it on a sale** starts on today and takes any day.

## What a bill earns

In the counter sale's own transaction, after the order, the stock and the tax invoice: the bill's lines (each line's taxable value from its tax invoice) are worked out by the rule set, and one commission entry is written for each line and step, with the rule that decided it and its pay date. The pay date is the sale date plus the result's delay, never before the end of the return window (the line's own window, else `accounts.returns.windowDays`).

A sale entered later from a [paper leaf](./counter.md#a-sale-from-a-paper-book) has the leaf's day as its sale date, so the rule version, the pay date and the salesman's sales of the month are that day's. Its books entry takes that day too, or the first open day when the month is shut. When the pay date falls in a payroll month that is approved already, the next run that is prepared pays it.

Entries are written for every line while commission is on, amounts of nothing too, so the salesman's sales of the month can be read from them; statements and payroll read only the lines that earn. Each entry keeps the sale's facts of the day (how it was paid, whether the buyer had a GSTIN, the salesman's designation, department and joining date, the return window), so a return works the same bill out again the same way.

## Returns and a changed salesman

A credit note issued on a counter bill takes back the commission of the pieces that came back, in the note's own transaction. The bill is worked out again with the pieces that are left, on the version and the facts kept on its entries, so a slab on the bill's value or a cap per bill gives what the smaller bill earns. Each line's difference is taken back, never more than the line still earns:

- an entry **still unpaid** is cut down, or cancelled at nothing; no money moves;
- an entry **already paid** gets a minus line. Payroll takes it from the next commission due; when there is none, from the payslip within the limit on deductions; what doesn't fit waits a month.

A credit note that takes no pieces back changes nothing. A credit note cancelled, or undone by a debit note, gives back what it took:

- **The salesman was never changed.** An unpaid entry gets its cut back, and the part of a minus line payroll has not recovered yet is dropped. What payroll had recovered, and a cut on an entry paid since, come back as a new entry due that day.
- **The salesman was changed, before or after the return.** The pieces that come back count for the bill's present salesman, who then earns what the bill earns now: by their own rule set, on the version they took the bill over on, with the pieces of any other credit note still left out. An unpaid entry is brought to that amount, and an entry already paid gets a new one for the difference, on the rule's own pay date. The salesman before them gets nothing back, and a minus line of theirs stays as it is.

Changing a bill's salesman (`PATCH /admin/orders/:orderId/salesman`, `order.edit`, with a reason kept in the order's history) takes back everything the old salesman still earns on the bill and, when the bill was made with commission on, gives the new salesman what the bill earns now.

## Payroll

- **Prepare.** The run of a month takes every open commission whose pay date falls in the month or before, less the take-backs it covers, as an earning inside the gross (`PayrollRow.commission`). What is still on hold is listed by the month it falls due. In a person's leaving month everything on hold is paid, and a take-back the settlement can't recover is written off.
- **How it counts** for PF, ESI, bonus, gratuity, TDS and professional tax is dated rule data in each payroll rules version (`earnings.salesCommission`), never a value in code. The built-in reading leaves it out of wages for PF, ESI, bonus and gratuity, except that wages are never under half of all the pay; it is salary for TDS and inside the gross for professional tax.
- **A take-back with no commission to cover it** is a payslip deduction, within what the rules' limit on deductions leaves after PF, ESI, professional tax, TDS, the welfare fund and the advance.
- **Approve.** The run claims its commission in the approval's own transaction: each entry is marked paid by this run, over the version read. An entry therefore reaches payroll once. A second approval, another month's run prepared on the same entry, or a return that cut an entry after the run was prepared is refused with `payroll_commission_changed`; preparing the run again puts it right.
- **Payslip.** A Sales commission earning with a small line naming the sales it was earned on (each sale day, the days each waited for its pay date, and what was taken back from it and why), a "Sales commission taken back" deduction when there is one, and a note of what is still on hold by month and of how commission counts for TDS, PF wages and bonus wages under the month's payroll rules. An edited payslip keeps all of it; the commission is never typed over.

## Books

| When                                    | Debit                                            | Credit                       |
| --------------------------------------- | ------------------------------------------------ | ---------------------------- |
| The sale (the bill's commission)        | Sales commission                                 | Commission payable — on hold |
| A take-back, before or after payout     | Commission payable — on hold                     | Sales commission             |
| A credit note undone                    | Sales commission                                 | Commission payable — on hold |
| Payroll posts (commission paid)         | Commission payable — on hold                     | Salary payable (in the net)  |
| Payroll posts (a take-back recovered)   | Salary payable (a lower net, or less commission) | Commission payable — on hold |
| Payroll posts (a take-back written off) | Sales commission                                 | Commission payable — on hold |

The two ledgers (roles `sales_commission` and `commission_on_hold`) are made the first time something posts to them, each once, also when two sales ask for them at the same moment. On the statements, a company's profit and loss (the Schedule III layout `RP-SCH3-PL`, from its version 5) reads Sales commission under Employee benefits expense; on an earlier version it sits in Other expenses, which takes every indirect expense no other line reads. The non-corporate and LLP layouts read it through its group, Indirect expenses. A layout's newer version is installed by a person from the library, where the Worklist raises it as an update; it is never installed by itself ([Accounts templates](./accounts-templates.md#updates)). Payroll debits Salaries and wages with the gross less the commission, since its expense was booked on the sale day, and clears the on-hold ledger at the shop each entry was earned at. A minus line for someone who had already left is written off the day it is made and never reaches the books.

## Statements

Payroll › Sales commission lists each person's figures for a payroll month (earned this year, on hold, due in the month, paid, taken back), for the people of the reader's own shops, and one person's commission sale by sale with where each line stands. Payroll › My commission shows the signed-in person their own.

**Printing.** A statement prints on the active **Sales commission statement** format (Settings › Document formats › Payroll; see [Document formats](../admin/document-formats.md)). **Print** on the month's list makes one PDF with the statement of everyone listed, each from a new page; **Print statement** on a person's statement, and on My commission, makes that person's. A statement carries the payroll month and the day it is printed, and the seller lines of the person's work location as they are that day. It is a reading of the books on the day of print, so it has no number and no copy of it is kept: a second print after a return or a payroll run shows the later figures.

## Reports

Every counter bill names its salesman, so sales can be read by salesman whether or not commission is worked out. In Accounts › Reports, the report builder's order lines and orders sources have a **Salesman** column: a report on orders grouped by Salesman, summing Sales and Pieces, is sales by salesman for the period, and it can be saved and shared ([Reports and the report builder](./reports-and-report-builder.md)). The column reads the name the bill keeps, so a bill whose salesman was changed counts for the new one once the sales summaries have taken the change in. Commission figures are not in these sources: they are on Payroll › Sales commission.

## Right with any number of copies

- Each entry carries a key that a unique index holds to one row (`once-per.ts`: one commission entry per sale line and step, salesman change, or credit note issued or undone and entry), so the same bill, change or credit note never writes twice.
- A new rule set and a new exception carry a one-time key, so **Save** pressed twice, or sent again after a lost answer, adds one ([Saves that add something once](../backend/adds-once.md)). Each save of the settings, a rule set or an exception is one step with its line in the audit log.
- Every change to an entry names the version it read. A payroll approval and a return on the same entry never both win: one is refused and nothing is half done.
- A bill's salesman change saves the order over its revision, so two changes at once make one.
- A credit note issued or undone on a bill with commission saves the order in the same transaction too, so it and a salesman change at the same moment never both go by the bill as it was: the change is made before it or after it, or is refused (`order_changed`) and can be made again.

## Limitations

- Only counter sales earn commission.
- A person whose leaving date is entered after their leaving month's run was approved has no later run to pay what is on hold: there is no final-settlement run. The same holds for commission that reaches them after that approval: from a paper leaf entered late, a bill whose salesman is changed to them, or a credit note undone.
- The salesman's sales of the month, which a rule can read, are the sales as they stand when it is read (`standingSalesINR`): pieces that came back are left out from the credit note on, and a bill given to another salesman counts for the one who has it. A sale keeps the figure it was worked out with.
- They count sales made while commission was on, and two bills made for one salesman at the same moment may each read the month's sales without the other.
- A price-adjustment credit note does not change commission.
- With no change of salesman, a credit note undone gives back what that note took. Where the rate depends on the bill's value and another credit note stands on the same bill, the rest is not worked out again.

## API

| Method | Path                                                         | Needs                                             | What                                            |
| ------ | ------------------------------------------------------------ | ------------------------------------------------- | ----------------------------------------------- |
| GET    | `/admin/commission/rule-sets`                                | `payroll.index`, `payroll.edit` or `payroll.post` | Every rule set, with where each is used         |
| POST   | `/admin/commission/rule-sets`                                | `payroll.edit` or `payroll.post`                  | A new rule set: blank, or a copy                |
| GET    | `/admin/commission/rule-sets/:id`                            | `payroll.index`, `payroll.edit` or `payroll.post` | A rule set with its versions and checks         |
| PUT    | `/admin/commission/rule-sets/:id`                            | `payroll.edit` or `payroll.post`                  | Save the working copy                           |
| POST   | `/admin/commission/try`                                      | `payroll.edit` or `payroll.post`                  | Try a body on a sale, saving nothing            |
| POST   | `/admin/commission/rule-sets/:id/activate`                   | `payroll.post`                                    | Make the working copy the next active version   |
| DELETE | `/admin/commission/rule-sets/:id?revision=`                  | `payroll.post`                                    | Delete a rule set nothing uses                  |
| GET    | `/admin/commission/where`                                    | `payroll.index`, `payroll.edit` or `payroll.post` | The switch, each shop, the exceptions           |
| PUT    | `/admin/commission/switch`                                   | `payroll.post`                                    | Sales commission on or off for the business     |
| PUT    | `/admin/commission/shops`                                    | `payroll.post`                                    | Each shop's switch and rule set                 |
| POST   | `/admin/commission/exceptions`                               | `payroll.post`                                    | Add an exception                                |
| PUT    | `/admin/commission/exceptions/:id`                           | `payroll.post`                                    | Change an exception                             |
| DELETE | `/admin/commission/exceptions/:id`                           | `payroll.post`                                    | Remove an exception                             |
| GET    | `/admin/counter/salesmen?locationId=&q=`                     | `cash.count` or `order.edit`                      | The Sold by list for a shop                     |
| GET    | `/admin/counter/commission?locationId=`                      | `cash.count`                                      | On or off at this shop, and the rule set's name |
| PATCH  | `/admin/orders/:orderId/salesman`                            | `order.edit`                                      | Change a counter bill's salesman, with a reason |
| GET    | `/admin/payroll/commission?month=`                           | `payroll.index`                                   | Everyone's commission for a payroll month       |
| GET    | `/admin/payroll/commission/:employeeId?month=`               | `payroll.index`                                   | One person's statement                          |
| GET    | `/admin/payroll/commission/mine?month=`                      | `attendance.use`                                  | The signed-in person's own statement            |
| GET    | `/admin/payroll/commission/statements.pdf?month=`            | `payroll.index`                                   | Everyone's statements for the month, as one PDF |
| GET    | `/admin/payroll/commission/:employeeId/statement.pdf?month=` | `payroll.index`                                   | One person's statement, as a PDF                |
| GET    | `/admin/payroll/commission/mine/statement.pdf?month=`        | `attendance.use`                                  | The signed-in person's own statement, as a PDF  |

## Refusals

`counter_salesman_needed`, `counter_salesman_not_here`, `order_salesman_same`, `counter_sale_not_found`, `location_out_of_scope`, `premade_locked`, `rule_set_in_use`, `rule_set_not_active`, `rule_set_not_found`, `exception_not_found`, `exception_target_fixed`, `stale_revision`, `commission_shop_unknown`, `commission_shop_twice`, `commission_try_line_unpriced`, `employee_not_found`, `commission_entry_exists`, `commission_entry_changed`, `payroll_commission_changed`, `commission_statement_none` (Print for a month in which nobody the reader may see has commission).
