# Contract Pulse

> Never miss a contract renewal, subscription expiry, or client deadline again. A lightweight tracker built for agencies, freelancers, and SaaS companies.

## The Problem

Agencies and freelancers manage dozens of contracts with different clients, renewal dates, and payment terms — spread across emails, spreadsheets, and calendar reminders. One missed renewal can mean:
- Losing a client because the proposal wasn't sent on time
- Being locked into unfavorable terms because notice period passed
- Revenue gaps from unexpected subscription lapses

Contract Pulse gives you a single source of truth for every contract and automatically reminds you before deadlines hit.

## Features

- **Contract management** — Create, update, renew, and archive contracts with full history
- **Expiry dashboard** — Visual urgency indicators (Critical / Warning / OK / Expired)
- **Renewal history** — Full audit trail of every renewal with value changes
- **Webhook reminders** — Configurable days-before alerts to Slack, Teams, or any HTTP endpoint
- **Cron-ready** — `POST /reminders/process` endpoint meant to be called by any scheduler
- **Filtering** — Filter by status, client, type, or expiry window
- **Revenue tracking** — Track total contract value and MRR at renewal risk

## Tech Stack

- **Node.js 18+**
- **Express.js** — HTTP server
- **better-sqlite3** — Fast, synchronous SQLite
- **dotenv** — Environment configuration

## Installation

```bash
git clone https://github.com/Everaldtah/contract-pulse.git
cd contract-pulse

npm install
cp .env.example .env

npm start
```

Dashboard: **http://localhost:3000**

## Usage

### Add a contract

```bash
curl -X POST http://localhost:3000/contracts \
  -H "Content-Type: application/json" \
  -d '{
    "client_name": "Acme Corporation",
    "client_email": "legal@acme.com",
    "title": "Annual SaaS Platform License",
    "type": "subscription",
    "value_usd": 24000,
    "start_date": "2024-01-15",
    "end_date": "2025-01-15",
    "renewal_type": "annual",
    "auto_renew": true
  }'
```

### Get contracts expiring in 30 days

```bash
curl http://localhost:3000/expiring?days=30
```

### Renew a contract

```bash
curl -X POST http://localhost:3000/contracts/CONTRACT_ID/renew \
  -H "Content-Type: application/json" \
  -d '{"new_end_date": "2026-01-15", "new_value_usd": 26000, "notes": "5% increase agreed"}'
```

### Add a webhook reminder (7 days before expiry)

```bash
curl -X POST http://localhost:3000/contracts/CONTRACT_ID/reminders \
  -H "Content-Type: application/json" \
  -d '{
    "remind_days_before": 7,
    "channel": "webhook",
    "webhook_url": "https://hooks.slack.com/services/YOUR/WEBHOOK"
  }'
```

### Process due reminders (call from cron)

```bash
# Add to crontab: 0 9 * * * curl -X POST http://localhost:3000/reminders/process
curl -X POST http://localhost:3000/reminders/process
```

### Run the seed script

```bash
# Start the server first, then:
node seed.js
```

## API Endpoints

| Method | Path | Description |
|--------|------|-------------|
| POST | `/contracts` | Create a contract |
| GET | `/contracts` | List contracts (filterable) |
| GET | `/contracts/:id` | Get contract with reminders and history |
| PATCH | `/contracts/:id` | Update a contract |
| DELETE | `/contracts/:id` | Delete a contract |
| POST | `/contracts/:id/renew` | Renew with new end date and value |
| POST | `/contracts/:id/reminders` | Add a reminder |
| GET | `/expiring` | Contracts expiring within N days |
| GET | `/stats` | Dashboard stats |
| POST | `/reminders/process` | Process and send due reminders |

## Contract Types

Supports `subscription`, `retainer`, `contract`, `maintenance`, `consulting`, `license`, and `custom`.

## Monetization Model

| Tier | Price | Includes |
|------|-------|---------|
| **Free** | $0/mo | 10 contracts, basic dashboard |
| **Solo** | $9/mo | Unlimited contracts, email reminders, renewal history |
| **Team** | $29/mo | Multi-user, Slack/Teams alerts, CSV export, client portal |
| **Agency** | $79/mo | Unlimited everything, white-label, API access, Zapier integration |

**Target users**: Freelancers managing client retainers, digital agencies, IT service companies, any B2B SaaS company tracking vendor subscriptions.

## License

MIT
