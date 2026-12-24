# AiDo file check: technical design

Dec 24, 2026 · Nabih Abuabid

AiDo’s file check (modules 1 to 5 of the spec) will be one shared product, with Bafi as the first agency software. Steps 2 and 3 use made-up data only, so building can start before the contract and the legal review.

## Decisions

| Topic | Choice | State |
| --- | --- | --- |
| Product | One shared product, each agency’s data kept separate | Agreed |
| First agency software | Bafi (“Bappi” in the spec) | Agreed |
| Data before legal review | Made-up customers and policies only | Agreed |
| Data provider | Nobel Digital’s Mislaka API | Proposed |
| Technology | TypeScript web app, PostgreSQL, one background worker | Proposed |
| Where real data is stored | Waits for the lawyer’s answer | Open |
| Pilot agency | Needed for step 4 only | Open |

Three findings change what the spec assumed:

- **Nobel and Mislaka API are one provider.** [Mislaka API’s site](https://mislaka-api.co.il/) names Nobel Digital as the company behind it, so the choice is between two providers, not three.
- **Bafi appears to have a partner API.** [Fruxon, another software vendor, documents a connection](https://docs.fruxon.com/guides/integrations/bafi/) that reads clients, policies and files, and updates clients. Bafi itself has not confirmed this to us.
- **Har HaBituach lists policies, not what they cover.** According to [one agency’s guide](https://ozeri-insurance.co.il/har-habituach-guide/), coverage must be checked in the policy itself. Finding coverage gaps therefore depends on policy PDFs.

## Architecture

The product has four layers, and only the bottom one differs between agencies. The spec asks for four layers without naming them, so these names are a proposal.

![Only the connections layer changes from agency to agency](images/architecture.png)

- **Technology:** one TypeScript web app for agents and customers, one PostgreSQL database, and one background worker for imports and checks. Screens are in Hebrew, right to left.
- **Hosting:** the made-up data can run on Railway. Real data waits for the storage decision, so nothing in the design depends on one host.
- **Bafi:** the first version imports a customer file. The live adapter replaces that import in step 4, once Bafi issues access for the agency.
- **Uploads:** Har HaBituach files, clearing house files and policy PDFs can always be uploaded by hand, so a provider outage does not stop work.
- **AI model:** used to read policy PDFs and to suggest matches between product names. It receives only the text needed, without names or ID numbers where possible. Fixed rules, not the model, decide what counts as a finding.

## Data model and agency separation

Every record belongs to exactly one agency, and the database itself refuses to return another agency’s rows.

| Record | Main fields | Rule |
| --- | --- | --- |
| Agency | Name, settings, reminder count and spacing | Owns every other record |
| User | Name, role, assigned customers | Two-step login |
| Customer | Name, ID number, issue date, birth date, phone, preferred channel, agent | An invalid ID number or date is never saved |
| Authorization | Type, scope, wording version, signed, expires, cancelled | One signature per type |
| Policy | Insurer, branch, number, coverages, premium, start, end | Coverage is stored as found, not found or unknown |
| Field source | Field, source, retrieval time, file | Required for every imported value |
| Finding | Type, reason, source, priority, agent decision, outcome | Cannot be saved without a source |
| Request | Channel, content, status, owner, due date | Blocked after an opt-out |
| Document | Type, customer, reading result, deletion date | Opened by role only |
| Activity log | Who, what, when, which file | Can be added to, never edited |

- **Database:** PostgreSQL row-level security checks the agency on every query, so a coding mistake in a screen cannot expose another agency’s data.
- **Files and passwords:** each agency has its own storage area and encryption key. Portal passwords and API keys stay in a secrets vault.
- **AiDo staff:** opening a customer file needs the agency’s approval, and the visit is logged.
- **Log retention:** at least 24 months, as the [Privacy Protection Authority’s report on insurance agencies](https://www.gov.il/BlobFolder/dynamiccollectorresultitem/ppa-report4/he/Report%20-%20insurance%20agencies.pdf) describes for access logs.
- **Proof:** the test data contains two made-up agencies, and automated tests try to reach one from the other.

## Approval rules

The spec marks approvals as 1, 2 or 3 without defining them. This design replaces the numbers with a named approver for each action in modules 1 to 5.

| Action | Who approves |
| --- | --- |
| Send the first request for missing details | Agency owner approves the wording once |
| Send a reminder | Nobody, within the agency’s limits |
| Save details the customer entered | Nobody, if the checks pass |
| Change a value that conflicts with the agency’s file | Assigned agent or case handler |
| Retrieve insurance data | The customer, through a valid signed authorization |
| Accept an uncertain policy match | Licensed agent |
| Contact a customer about a finding | Licensed agent, for each finding |

### Authorization check

Every retrieval and every message passes the same check immediately before it runs:

1. Is there a signed authorization of the right type for this customer?
2. Does its scope cover this source and this purpose?
3. Is it still in date and not cancelled?
4. For messages, has the customer opted out?

If any answer fails, the action stops and the reason is logged. Cancelling an authorization also stops work already waiting in the queue.

## Data providers

Start with Nobel Digital’s Mislaka API, because it is the only option found with public technical documentation and a published price. Keep Polywizz (“Polivise” in the spec) as the alternative.

|  | Nobel Digital (Mislaka API) | Polywizz |
| --- | --- | --- |
| Sources | Har HaBituach, clearing house, policy copies, car claims history | Har HaBituach, clearing house, policy copies, prior insurance history |
| API | [Public documentation](https://docs.mislaka-api.co.il/) | None mentioned on [its site](https://www.polywizz.co.il/) |
| Published price | ₪320 a month plus ₪3.5 a request | None found |
| Customer signature | Sent by SMS or email, signed PDF returned | One-click signing from inside Bafi |
| Bafi connection | None found | [Announced in February 2024](https://polisa.news/%D7%91%D7%90%D7%A4%D7%99-%D7%95%D7%A4%D7%95%D7%9C%D7%99%D7%95%D7%95%D7%99%D7%96-%D7%97%D7%AA%D7%9E%D7%95-%D7%A2%D7%9C-%D7%A9%D7%99%D7%AA%D7%95%D7%A3-%D7%A4%D7%A2%D7%95%D7%9C%D7%94) |
| Data kept by provider | 7 days, then files are deleted | Not stated |
| Agency must have | Insurance license, clearing house registration, signed permission form | Not stated |

- **Cost example:** one request for each of the 3,800 files in the spec’s example agency costs about ₪13,300, plus the monthly fee. Each extra source per customer is likely another request.
- **The agency holds the account.** Nobel requires the agency’s own license and registration, which fits the spec’s rule that the connection is in the agency’s name.
- **Clearing house API:** a [draft published on 22 December 2026](https://polisa.news/%D7%A4%D7%97%D7%95%D7%AA-%D7%9E%D7%A9%D7%91%D7%95%D7%A2%D7%99%D7%99%D7%9D-%D7%9C%D7%9E%D7%95%D7%A2%D7%93-%D7%A9%D7%A0%D7%A7%D7%91%D7%A2-%D7%94%D7%A8%D7%A9%D7%95%D7%AA-%D7%93%D7%95%D7%97%D7%94-%D7%91/) moves the pension API deadline from 1 January 2027 to 1 January 2028. The design therefore reads today’s files first.

### Ask before signing

- [ ] Nobel: does the regulator permit your Har HaBituach retrieval, and can we have that in writing?
- [ ] Nobel: is there a test environment, and what is the usual response time per file?
- [ ] Nobel: is each source a separate paid request, and does the price include VAT?
- [ ] Polywizz: do you offer an API to software vendors, and at what price?
- [ ] Bafi: what are the terms, cost and limits of partner API access, and can it write a finding’s status back?

## Questions for the lawyer

No real customer data enters the system until questions 1 to 6 are answered in writing.

1. **Automated retrieval:** may an agency retrieve Har HaBituach data through a provider such as Nobel, using the customer’s signed authorization? What must the provider show us?
2. **Paid service:** the spec says Har HaBituach’s terms forbid charging for the information. Does a setup fee or monthly fee for AiDo conflict with that?
3. **Authorization forms:** which form is needed for Har HaBituach, the clearing house and policy copies? How long is each valid, and is a remote digital signature enough?
4. **Use for sales:** what separate consent is needed to check a customer’s file, and to offer them other products? May the agency use data it received from an insurer?
5. **First message:** is a request to complete missing details an advertisement under section 30A? Does mentioning possible savings change the answer?
6. **Storage:** may the data be stored or processed outside Israel, including by an AI model provider? On what conditions?
7. **Roles:** is the agency the database owner and AiDo a holder? What must the data processing agreement between them include?
8. **Shared product:** the Privacy Protection Authority must be [notified of a database](https://www.gov.il/he/service/notice-obligation) with highly sensitive information on more than 100,000 people. Do customers of all agencies count together for AiDo? Is a data protection officer required?
9. **Retention:** how long should ID photos, medical information, signed authorizations and policy files be kept?
10. **Findings:** what wording keeps a finding from being insurance or pension advice before a licensed agent approves it?

## Build order

Each part ends with something that can be tried on made-up data.

### Step 2: customer details and authorizations

1. **Foundation:** agencies, users, roles, two-step login and activity log. Done when tests confirm one agency cannot reach another’s data.
2. **Customer import and scan:** Done when the count of missing details matches a direct database query on 3,800 made-up files.
3. **Customer link:** the customer completes details on a phone. Done when invalid ID numbers and dates are rejected, and reminders stop after a reply or an opt-out.
4. **Authorizations:** separate signatures, expiry and cancellation. Done when every retrieval without a valid authorization is blocked.

### Step 3: policy check

1. **File upload:** Har HaBituach files, clearing house files and policy PDFs. Done when every field shows its source and retrieval time.
2. **Matching and findings:** Done when results are measured against a hand-marked sample, and missing data shows as unknown.
3. **Work list and monthly report:** Done when an agent can approve or reject a finding and record the outcome.

The hand-marked sample should be reviewed by a licensed agent. Sample file layouts from Har HaBituach and the clearing house, with no real customer details, are needed before step 3 starts.
