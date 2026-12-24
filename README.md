# agency-ai-layer

An AI layer that sits on top of an insurance agency's existing CRM. It fills in missing customer details, collects signed authorizations, combines a customer's policies from every insurer into one view, flags gaps, and hands each agent a ready work list.

The core principle: one product that works for many agencies, connected to the existing CRM rather than replacing it.

## Status

Early stage. The functional specification is in [`spec.md`](./spec.md). No code yet.

## Scope

**In scope**

- Completing missing identity details (ID number, issue date, date of birth, phone)
- Digital authorizations with scope and expiry
- Collecting insurance data from the clearing house and policy PDFs into one record
- Comparing policies to find coverage gaps, duplicates, and possible savings
- Work lists and reports for agents
- Service bot for repeated questions and insurance confirmations
- Collections and document requests
- Form pre-filling and request tracking
- Phone auto-responder, and customer contact for renewals

**Out of scope**

- Replacing the agency's management software
- Final product recommendations (these remain the licensed agent's decision)
- In-product payments
- Full telephony and call recording

## Documentation

- [`spec.md`](./spec.md): functional spec, modules, requirements, data model, compliance, SOW template, and open decisions
- [`docs/technical-design.he.md`](./docs/technical-design.he.md): technical design for the file check, modules 1 to 5 (in Hebrew)
- [`docs/connections-plan.he.md`](./docs/connections-plan.he.md): plan for the layer that connects to outside providers (in Hebrew)

## Open items

Before development starts, the spec lists decisions still needed: whether automated retrieval from the insurance clearing house is permitted and how, which data provider to use, which agency software to integrate first, and where data is stored. It also requires legal review of the first customer contact wording and of the use of insurer data.

## License

TBD.
