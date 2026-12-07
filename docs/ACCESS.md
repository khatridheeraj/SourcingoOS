# Who sees what

Every line here is held by the database (row-level security and guarded functions), not only hidden on screen.
The owner changes a person's role and switches on Team. Three switches exist: **Money**, **Download data** and
**Buyer details**. An **assistant merchandiser** is a Merchandiser with Buyer details switched off.

| | Owner | Manager | Merchandiser | Assistant merchandiser | Accounts | Quality | Buyer's page | Factory's page |
|---|---|---|---|---|---|---|---|---|
| Orders, styles, TNA, samples, team notes | Change | Change | Change | Change | Change | See, enter done dates | Own orders' progress | Own POs and steps |
| Split a style into production lots, join them back | Yes | Yes | Yes | Yes | Yes | No | Sees each lot | Sees each lot |
| Buyer shown as | Name | Name | Name | Code only | Name | Code only | Itself | Never |
| Factory rate, factory POs (send for approval) | Yes | Yes | Yes | Yes | Yes | No | No | Own POs |
| Approve a factory PO | Yes | No | No | No | No | No | No | Accepts it |
| Selling price, order value, margin | Yes | Yes | Yes | No | Yes | No | No | No |
| Buyers pages, contacts, buyer links, weekly buyer updates | Yes | Yes | Yes | No | Yes | No | Own | No |
| Buyer company details and papers (GSTIN, PAN, addresses, terms, agreement) | Yes | Yes | Yes | No | Yes | No | Own (no credit limit, deposit or terms notes) | No |
| Buyer's messages on an order | Yes | Yes | Yes | No | Yes | No | Own | No |
| Buyer emails, buyer PO files, inquiries, costings, Leads, Our record | Yes | Yes | Yes | No | Yes | No | Own asks | No |
| Emails from unknown senders | Yes | No | No | No | No | No | No | No |
| Dispatch, Goods with us, challan, packing list, export papers, shipment tracking | Yes | Yes | Yes | No | Yes | No | Own shipments | No |
| E-way bill limits (Goods): see / change | Change | See | See | No | See | No | No | No |
| Guarantee claims | Decide | Decide | Decide | No | Decide | Read | Raise own | No |
| QC checks | Record | See | See | See | See | Record | Final QC photos | Own |
| QC reports (comment sheets, inspection reports, buyer's copy) | Write | See | See | See | See | Write | No (we send the buyer's copy) | No (we send the PDF) |
| Factories, Style catalogue, Markers, Numbers report | Yes | Yes | Yes | Yes | Yes | No (Visit plan instead) | No | Own profile |
| Factory details and papers (GSTIN, PAN, bank, GST/PAN/cheque/agreement); full bank account needs Money | Change | Change | Change | Change | Change | No | No | Own, papers wait for our check |
| Factory audits (SG-FAR): write one with photos taken in the app, tick corrective actions done | Write | Write | Write | Write | See | Write | No | Own result and actions with dates only (never the score, checkpoints or remarks) |
| Decide on a factory audit (approved, with conditions and a trial cap, not approved) | Yes | No | No | No | No | No | No | No |
| Take a factory audit back (with a reason; its verification goes with it) | Yes | Its writer | Its writer | Its writer | No | Its writer | No | No |
| Factories > Onboarding (stage of every factory, days waiting, re-audits due) | Yes | Yes | Yes | Yes | Yes | No | No | No |
| Week and Team reports | Yes | Yes | No | No | No | No | No | No |
| Money: payments, bills, cheques, Tally, cash ahead (switch) | Yes | Off | Off | Off | On | No | Own invoices | Own bills |
| Download data (switch); Buyers and Inquiries sheets need Buyer details | Yes | Off | Off | Off | On | No | No | No |
| Team, Activity log, Team notes | Yes | No | No | No | No | No | No | No |

"Off" and "On" are each switch's starting point; the owner can change it for any one person.
History follows the same lines: without Buyer details there is no history of buyer records, order lines (they carry
the selling price) or dispatches. The morning brief, the bell and the evening email use each person's own switches.

Where it is enforced: `my_perm()` / `perm_for()` and `can_see_buyers()` (migrations 0118 and 0126); tests in
`supabase/tests/bell_permissions.sql` and `supabase/tests/buyer_details.sql`; the screen crawl signs in as every role,
including the assistant (`e2e/crawl.mjs`, role `asst`), and fails if a buyer's name, a selling price or a buyer page
reaches the assistant.
