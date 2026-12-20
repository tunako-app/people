<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/logo-dark.svg">
    <img alt="Tunako People" src=".github/assets/logo.svg" height="48">
  </picture>
</p>

**Simple HR.** Tunako People is one of the sixteen apps of [Tunako](https://tunako-app.github.io/landing/), a suite of business apps with one account, one look, and links between the apps instead of copies, made by the team behind [Invoicerr](https://invoicerr.app).

## What works now

The MVP of the spec, against `openapi/people.yaml` of the platform:

- Employee records (draft, validated, active, left), sections with a visibility level checked through OpenFGA, guests with an end date and a sponsor, photo, CSV export.
- Arrivals: validation publishes `people.employee.joined`; the tracking board is fed by every app's `*.lifecycle.reported`, with retry; arrival checklists from job templates; contract and folder references; probation reviews.
- Departures: scheduled, and immediate (HR or admin, typed name, logged, announced in the To do list of the team, the admins and the director); departure checklist, secrets to renew, equipment and closing.
- Teams (a tree, several per person), sites, French public holidays (computed), leave types and accrual rules (France delivered, generic otherwise), requests with preview, approval and refusal, balances and movements, team calendar with alerts.
- Entra and CSV import with reconcile (by source id, email, then name), no duplicates when run again.
- Roles (HR, DPO, director), visibility settings, access log, `/api/todo`, cards for `people:employee`, `people:team` and `people:leave`.
- The web app, in French, after the mockups: directory, record, org chart, arrivals and departures, leave, approvals, team calendar, administration.

The employee JSON carries one field beyond the contract, `accountStatus` (`planned`, `active` or null: what Tunako ID last reported for the account).

Not done: custom fields, equipment list from Devices, annual reviews, forms, retention (V2 of the spec).

## Run it locally

You need the platform checkout next to this repository (`../platform`) with its services running:

```sh
cd ../platform && npm ci && npm run build && npm run stack:services && npm run seed
cd ../people
npm install
npm run build
npm start                      # http://localhost:5113 (needs Tunako ID on :5100 to sign in)
npm test                       # integration tests against the running services
```

`npm run dev` is not provided: `npm run build` once, then restart. For the web alone, `npx vite --config web/vite.config.mts` proxies `/api` to :5113.

## Environment variables

Read by `@tunako/nest`: `TUNAKO_ORG`, `TUNAKO_APPS`, `HOST`, `PORT` (5113), `DATABASE_URL` (default `postgres://postgres@127.0.0.1:5132/people`), `NATS_URL`, `OPENFGA_URL`, `OPENFGA_STORE_NAME`, `OIDC_ISSUER`, `OIDC_JWKS_URL`, `WEB_DIR`, `APP_URL_<APP>`. Own to People: `PEOPLE_LANG` (`fr` default, `en`) for the sentences the server writes itself, `PEOPLE_JOBS=off` to stop the five-minute job (activations, departures, accruals). Tests also read `PLATFORM_DIR` (where `stack/openfga/model.json` is).

## Image

Pushing a tag `v*` (for example `git tag v2026.12.1 && git push origin v2026.12.1`) runs `.github/workflows/release.yml`,
which publishes `ghcr.io/tunako-app/people:<version>` and `:latest` for `linux/amd64` and `linux/arm64`, with a provenance
attestation. The image listens on port 5113.

## How it fits in the suite

- One account for every app, through [Tunako ID](https://github.com/tunako-app/id).
- One look, from the [Tunako brand](https://github.com/tunako-app/brand): the same type, colours and components in every app.
- Links instead of copies: what People shares with another app is a link to the original, not a duplicate.

## The mark

<img src=".github/assets/mark.svg" width="64" height="64" alt="">

One person steps forward. Every Tunako app cuts the same rounded plane along the same two faults, and the piece that says what the app does takes its family colour, here the Run family. The logos come from the [brand repository](https://github.com/tunako-app/brand).

## The sixteen apps

| | App | What it is |
| --- | --- | --- |
| <img src="https://raw.githubusercontent.com/tunako-app/chat/main/.github/assets/icon.svg" width="20" height="20" alt=""> | [Tunako Chat](https://github.com/tunako-app/chat) | Team chat and video calls. |
| <img src="https://raw.githubusercontent.com/tunako-app/mail/main/.github/assets/icon.svg" width="20" height="20" alt=""> | [Tunako Mail](https://github.com/tunako-app/mail) | Mail, calendars, contacts and booking pages. |
| <img src="https://raw.githubusercontent.com/tunako-app/crm/main/.github/assets/icon.svg" width="20" height="20" alt=""> | [Tunako CRM](https://github.com/tunako-app/crm) | Client accounts, contacts and the sales pipeline. |
| <img src="https://raw.githubusercontent.com/tunako-app/ai/main/.github/assets/icon.svg" width="20" height="20" alt=""> | [Tunako AI](https://github.com/tunako-app/ai) | One AI chat for the whole company. |
| <img src="https://raw.githubusercontent.com/tunako-app/docs/main/.github/assets/icon.svg" width="20" height="20" alt=""> | [Tunako Docs](https://github.com/tunako-app/docs) | Documents, spreadsheets and presentations. |
| <img src="https://raw.githubusercontent.com/tunako-app/notes/main/.github/assets/icon.svg" width="20" height="20" alt=""> | [Tunako Notes](https://github.com/tunako-app/notes) | Collaborative pages, wiki and notes. |
| <img src="https://raw.githubusercontent.com/tunako-app/drive/main/.github/assets/icon.svg" width="20" height="20" alt=""> | [Tunako Drive](https://github.com/tunako-app/drive) | File storage, sharing and archiving. |
| <img src="https://raw.githubusercontent.com/tunako-app/tasks/main/.github/assets/icon.svg" width="20" height="20" alt=""> | [Tunako Tasks](https://github.com/tunako-app/tasks) | Tasks and projects. |
| <img src="https://raw.githubusercontent.com/tunako-app/forms/main/.github/assets/icon.svg" width="20" height="20" alt=""> | [Tunako Forms](https://github.com/tunako-app/forms) | Internal and public forms and surveys. |
| <img src="https://raw.githubusercontent.com/tunako-app/home/main/.github/assets/icon.svg" width="20" height="20" alt=""> | [Tunako Home](https://github.com/tunako-app/home) | The start page that links every app. |
| <img src="https://raw.githubusercontent.com/tunako-app/expenses/main/.github/assets/icon.svg" width="20" height="20" alt=""> | [Tunako Expenses](https://github.com/tunako-app/expenses) | Expense reports. |
| <img src="https://raw.githubusercontent.com/tunako-app/people/main/.github/assets/icon.svg" width="20" height="20" alt=""> | [Tunako People](https://github.com/tunako-app/people) | Simple HR. |
| <img src="https://raw.githubusercontent.com/tunako-app/vault/main/.github/assets/icon.svg" width="20" height="20" alt=""> | [Tunako Vault](https://github.com/tunako-app/vault) | A password manager for teams. |
| <img src="https://raw.githubusercontent.com/tunako-app/id/main/.github/assets/icon.svg" width="20" height="20" alt=""> | [Tunako ID](https://github.com/tunako-app/id) | One account for every app. |
| <img src="https://raw.githubusercontent.com/tunako-app/devices/main/.github/assets/icon.svg" width="20" height="20" alt=""> | [Tunako Devices](https://github.com/tunako-app/devices) | Company computers, set up and signed in with Tunako ID. |
| <img src="https://raw.githubusercontent.com/tunako-app/sign/main/.github/assets/icon.svg" width="20" height="20" alt=""> | [Tunako Sign](https://github.com/tunako-app/sign) | Electronic signature of documents. |

## Licence

AGPL-3.0-only, see `LICENSE`. The Tunako name and logos are not licensed for reuse.
