/**
 * contract-pulse: Contract & subscription renewal tracker for agencies and freelancers.
 * Never miss a client contract renewal, expiry, or payment deadline again.
 */

const express = require('express');
const Database = require('better-sqlite3');
const path = require('path');
const crypto = require('crypto');
const https = require('https');
const http = require('http');
require('dotenv').config();

const app = express();
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

const DB_PATH = process.env.DATABASE_PATH || 'contracts.db';
const db = new Database(DB_PATH);

// Enable WAL mode for better concurrent read performance
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

// Initialize schema
db.exec(`
  CREATE TABLE IF NOT EXISTS contracts (
    id TEXT PRIMARY KEY,
    client_name TEXT NOT NULL,
    client_email TEXT,
    title TEXT NOT NULL,
    type TEXT NOT NULL DEFAULT 'contract',
    value_usd REAL DEFAULT 0,
    currency TEXT DEFAULT 'USD',
    start_date TEXT NOT NULL,
    end_date TEXT NOT NULL,
    renewal_type TEXT DEFAULT 'manual',
    auto_renew INTEGER DEFAULT 0,
    renewal_notice_days INTEGER DEFAULT 30,
    status TEXT DEFAULT 'active',
    tags TEXT DEFAULT '[]',
    notes TEXT,
    doc_url TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS reminders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    contract_id TEXT NOT NULL,
    remind_days_before INTEGER NOT NULL,
    channel TEXT NOT NULL DEFAULT 'webhook',
    webhook_url TEXT,
    email TEXT,
    last_sent TEXT,
    enabled INTEGER DEFAULT 1,
    FOREIGN KEY(contract_id) REFERENCES contracts(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS reminder_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    contract_id TEXT NOT NULL,
    reminder_id INTEGER,
    sent_at TEXT NOT NULL,
    channel TEXT NOT NULL,
    message TEXT,
    success INTEGER DEFAULT 1,
    FOREIGN KEY(contract_id) REFERENCES contracts(id)
  );

  CREATE TABLE IF NOT EXISTS renewal_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    contract_id TEXT NOT NULL,
    action TEXT NOT NULL,
    old_end_date TEXT,
    new_end_date TEXT,
    old_value REAL,
    new_value REAL,
    notes TEXT,
    created_at TEXT NOT NULL,
    FOREIGN KEY(contract_id) REFERENCES contracts(id)
  );

  CREATE INDEX IF NOT EXISTS idx_contracts_end_date ON contracts(end_date);
  CREATE INDEX IF NOT EXISTS idx_contracts_status ON contracts(status);
  CREATE INDEX IF NOT EXISTS idx_contracts_client ON contracts(client_name);
`);


// ─── Helpers ─────────────────────────────────────────────────────────────────

function generateId() {
  return crypto.randomBytes(6).toString('hex');
}

function daysUntil(dateStr) {
  const now = new Date();
  now.setHours(0, 0, 0, 0);
  const target = new Date(dateStr);
  target.setHours(0, 0, 0, 0);
  return Math.round((target - now) / (1000 * 60 * 60 * 24));
}

function sendWebhook(url, payload) {
  return new Promise((resolve) => {
    try {
      const data = JSON.stringify(payload);
      const parsed = new URL(url);
      const options = {
        hostname: parsed.hostname,
        port: parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
        path: parsed.pathname + parsed.search,
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) }
      };
      const requester = parsed.protocol === 'https:' ? https : http;
      const req = requester.request(options, (res) => {
        resolve({ ok: res.statusCode < 400, status: res.statusCode });
      });
      req.on('error', (e) => resolve({ ok: false, error: e.message }));
      req.setTimeout(5000, () => { req.destroy(); resolve({ ok: false, error: 'timeout' }); });
      req.write(data);
      req.end();
    } catch (e) {
      resolve({ ok: false, error: e.message });
    }
  });
}

function parseContract(row) {
  if (!row) return null;
  const c = { ...row };
  try { c.tags = JSON.parse(c.tags || '[]'); } catch { c.tags = []; }
  c.days_until_expiry = daysUntil(c.end_date);
  c.urgency = c.days_until_expiry < 0 ? 'expired'
    : c.days_until_expiry <= 7 ? 'critical'
    : c.days_until_expiry <= 30 ? 'warning'
    : 'ok';
  return c;
}


// ─── Routes ──────────────────────────────────────────────────────────────────

// Create a contract
app.post('/contracts', (req, res) => {
  const { client_name, client_email, title, type = 'contract', value_usd = 0,
          currency = 'USD', start_date, end_date, renewal_type = 'manual',
          auto_renew = false, renewal_notice_days = 30, notes, doc_url, tags = [] } = req.body;

  if (!client_name || !title || !start_date || !end_date) {
    return res.status(400).json({ error: 'client_name, title, start_date, and end_date are required' });
  }

  const id = generateId();
  const now = new Date().toISOString();

  db.prepare(`
    INSERT INTO contracts
      (id, client_name, client_email, title, type, value_usd, currency,
       start_date, end_date, renewal_type, auto_renew, renewal_notice_days,
       notes, doc_url, tags, created_at, updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
  `).run(id, client_name, client_email, title, type, value_usd, currency,
         start_date, end_date, renewal_type, auto_renew ? 1 : 0,
         renewal_notice_days, notes, doc_url, JSON.stringify(tags), now, now);

  const contract = parseContract(db.prepare('SELECT * FROM contracts WHERE id = ?').get(id));
  res.status(201).json(contract);
});

// List contracts
app.get('/contracts', (req, res) => {
  const { status, client, expiring_within, type, search } = req.query;
  let sql = 'SELECT * FROM contracts WHERE 1=1';
  const params = [];

  if (status) { sql += ' AND status = ?'; params.push(status); }
  if (client) { sql += ' AND client_name LIKE ?'; params.push(`%${client}%`); }
  if (type) { sql += ' AND type = ?'; params.push(type); }
  if (search) { sql += ' AND (title LIKE ? OR client_name LIKE ? OR notes LIKE ?)'; params.push(`%${search}%`, `%${search}%`, `%${search}%`); }
  if (expiring_within) {
    const days = parseInt(expiring_within);
    const future = new Date();
    future.setDate(future.getDate() + days);
    sql += ' AND end_date <= ? AND end_date >= date("now")';
    params.push(future.toISOString().split('T')[0]);
  }

  sql += ' ORDER BY end_date ASC';
  const rows = db.prepare(sql).all(...params);
  res.json(rows.map(parseContract));
});

// Get a single contract
app.get('/contracts/:id', (req, res) => {
  const contract = db.prepare('SELECT * FROM contracts WHERE id = ?').get(req.params.id);
  if (!contract) return res.status(404).json({ error: 'Contract not found' });
  const reminders = db.prepare('SELECT * FROM reminders WHERE contract_id = ?').all(req.params.id);
  const history = db.prepare('SELECT * FROM renewal_history WHERE contract_id = ? ORDER BY created_at DESC').all(req.params.id);
  res.json({ ...parseContract(contract), reminders, history });
});

// Update a contract
app.patch('/contracts/:id', (req, res) => {
  const contract = db.prepare('SELECT * FROM contracts WHERE id = ?').get(req.params.id);
  if (!contract) return res.status(404).json({ error: 'Contract not found' });

  const allowed = ['client_name','client_email','title','type','value_usd','currency',
    'end_date','start_date','renewal_type','auto_renew','renewal_notice_days',
    'status','notes','doc_url','tags'];
  const updates = {};
  for (const key of allowed) {
    if (req.body[key] !== undefined) updates[key] = req.body[key];
  }
  if (updates.tags) updates.tags = JSON.stringify(updates.tags);
  if (updates.auto_renew !== undefined) updates.auto_renew = updates.auto_renew ? 1 : 0;
  updates.updated_at = new Date().toISOString();

  const setClauses = Object.keys(updates).map(k => `${k} = ?`).join(', ');
  db.prepare(`UPDATE contracts SET ${setClauses} WHERE id = ?`).run(...Object.values(updates), req.params.id);
  res.json(parseContract(db.prepare('SELECT * FROM contracts WHERE id = ?').get(req.params.id)));
});

// Delete a contract
app.delete('/contracts/:id', (req, res) => {
  const result = db.prepare('DELETE FROM contracts WHERE id = ?').run(req.params.id);
  if (result.changes === 0) return res.status(404).json({ error: 'Contract not found' });
  res.json({ message: 'Contract deleted' });
});

// Renew a contract
app.post('/contracts/:id/renew', (req, res) => {
  const contract = db.prepare('SELECT * FROM contracts WHERE id = ?').get(req.params.id);
  if (!contract) return res.status(404).json({ error: 'Contract not found' });

  const { new_end_date, new_value_usd, notes } = req.body;
  if (!new_end_date) return res.status(400).json({ error: 'new_end_date is required' });

  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO renewal_history (contract_id, action, old_end_date, new_end_date, old_value, new_value, notes, created_at)
    VALUES (?, 'renewed', ?, ?, ?, ?, ?, ?)
  `).run(contract.id, contract.end_date, new_end_date, contract.value_usd, new_value_usd || contract.value_usd, notes, now);

  db.prepare('UPDATE contracts SET end_date = ?, value_usd = ?, status = ?, updated_at = ? WHERE id = ?')
    .run(new_end_date, new_value_usd || contract.value_usd, 'active', now, contract.id);

  res.json({ message: 'Contract renewed', contract: parseContract(db.prepare('SELECT * FROM contracts WHERE id = ?').get(contract.id)) });
});

// Add a reminder to a contract
app.post('/contracts/:id/reminders', (req, res) => {
  const contract = db.prepare('SELECT * FROM contracts WHERE id = ?').get(req.params.id);
  if (!contract) return res.status(404).json({ error: 'Contract not found' });

  const { remind_days_before = 30, channel = 'webhook', webhook_url, email } = req.body;
  if (channel === 'webhook' && !webhook_url) return res.status(400).json({ error: 'webhook_url required for webhook channel' });

  const result = db.prepare(
    'INSERT INTO reminders (contract_id, remind_days_before, channel, webhook_url, email) VALUES (?,?,?,?,?)'
  ).run(req.params.id, remind_days_before, channel, webhook_url, email);

  res.status(201).json({ id: result.lastInsertRowid, message: 'Reminder added' });
});

// Get expiring contracts
app.get('/expiring', (req, res) => {
  const days = parseInt(req.query.days || '30');
  const future = new Date();
  future.setDate(future.getDate() + days);

  const rows = db.prepare(`
    SELECT * FROM contracts
    WHERE status = 'active'
      AND end_date <= ?
    ORDER BY end_date ASC
  `).all(future.toISOString().split('T')[0]);

  const contracts = rows.map(parseContract);
  const totalValue = contracts.reduce((s, c) => s + (c.value_usd || 0), 0);

  res.json({
    expiring_within_days: days,
    count: contracts.length,
    total_value_usd: totalValue,
    contracts
  });
});

// Dashboard stats
app.get('/stats', (req, res) => {
  const total = db.prepare("SELECT COUNT(*) as c FROM contracts WHERE status='active'").get().c;
  const expired = db.prepare("SELECT COUNT(*) as c FROM contracts WHERE end_date < date('now')").get().c;
  const expiring30 = db.prepare(`
    SELECT COUNT(*) as c FROM contracts
    WHERE status = 'active' AND end_date <= date('now','+30 days') AND end_date >= date('now')
  `).get().c;
  const totalValue = db.prepare("SELECT COALESCE(SUM(value_usd),0) as v FROM contracts WHERE status='active'").get().v;
  const byType = db.prepare("SELECT type, COUNT(*) as count FROM contracts GROUP BY type").all();
  res.json({ total_active: total, expired, expiring_within_30d: expiring30, total_value_usd: totalValue, by_type: byType });
});

// Process due reminders (call this via cron)
app.post('/reminders/process', async (req, res) => {
  const today = new Date().toISOString().split('T')[0];

  const due = db.prepare(`
    SELECT r.*, c.title, c.client_name, c.end_date, c.value_usd, c.id as cid
    FROM reminders r
    JOIN contracts c ON r.contract_id = c.id
    WHERE r.enabled = 1
      AND c.status = 'active'
      AND date(c.end_date, '-' || r.remind_days_before || ' days') <= ?
      AND (r.last_sent IS NULL OR date(r.last_sent) < date(c.end_date, '-' || r.remind_days_before || ' days'))
  `).all(today);

  const results = [];
  for (const reminder of due) {
    const days = daysUntil(reminder.end_date);
    const payload = {
      type: 'contract_reminder',
      contract_id: reminder.cid,
      title: reminder.title,
      client: reminder.client_name,
      end_date: reminder.end_date,
      days_until_expiry: days,
      value_usd: reminder.value_usd,
      message: `Contract "${reminder.title}" with ${reminder.client_name} expires in ${days} day(s) on ${reminder.end_date}.`
    };

    let success = false;
    if (reminder.channel === 'webhook' && reminder.webhook_url) {
      const result = await sendWebhook(reminder.webhook_url, payload);
      success = result.ok;
    } else {
      success = true; // log-only mode
    }

    const now = new Date().toISOString();
    db.prepare('UPDATE reminders SET last_sent = ? WHERE id = ?').run(now, reminder.id);
    db.prepare('INSERT INTO reminder_log (contract_id, reminder_id, sent_at, channel, message, success) VALUES (?,?,?,?,?,?)')
      .run(reminder.cid, reminder.id, now, reminder.channel, payload.message, success ? 1 : 0);

    results.push({ reminder_id: reminder.id, contract: reminder.title, client: reminder.client_name, success });
  }

  res.json({ processed: results.length, results });
});


// ─── HTML Dashboard ───────────────────────────────────────────────────────────

app.get('/', (req, res) => {
  res.send(`<!DOCTYPE html>
<html>
<head>
  <title>Contract Pulse</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { font-family: system-ui, sans-serif; background: #0d1117; color: #c9d1d9; padding: 2rem; }
    h1 { color: #58a6ff; margin-bottom: 0.25rem; }
    h2 { color: #79c0ff; border-bottom: 1px solid #21262d; padding-bottom: 0.5rem; margin: 1.5rem 0 0.75rem; }
    .subtitle { color: #8b949e; margin-bottom: 1.5rem; }
    .cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); gap: 1rem; margin-bottom: 1.5rem; }
    .card { background: #161b22; border: 1px solid #21262d; border-radius: 8px; padding: 1.25rem; }
    .card-value { font-size: 2rem; font-weight: bold; color: #58a6ff; }
    .card-label { font-size: 0.8rem; color: #8b949e; margin-top: 0.25rem; }
    .section { background: #161b22; border: 1px solid #21262d; border-radius: 8px; padding: 1.5rem; margin-bottom: 1.5rem; }
    table { width: 100%; border-collapse: collapse; }
    th, td { padding: 0.6rem 0.75rem; text-align: left; border-bottom: 1px solid #21262d; font-size: 0.88rem; }
    th { color: #79c0ff; font-weight: 600; }
    .badge { display: inline-block; padding: 2px 8px; border-radius: 9999px; font-size: 0.75rem; font-weight: 600; }
    .expired { background: #3d1f1f; color: #f85149; }
    .critical { background: #3d2800; color: #f0883e; }
    .warning { background: #2d2a00; color: #d29922; }
    .ok { background: #122d22; color: #3fb950; }
    pre { background: #0d1117; padding: 1rem; border-radius: 6px; font-size: 0.8rem; overflow-x: auto; margin-top: 0.5rem; }
    a { color: #58a6ff; text-decoration: none; }
  </style>
</head>
<body>
  <h1>Contract Pulse</h1>
  <p class="subtitle">Contract and renewal deadline tracker — <a href="/docs">API docs</a> not available (see README). <a href="/stats">JSON stats</a></p>

  <div class="cards" id="stats-cards">Loading...</div>

  <div class="section">
    <h2>Expiring Within 60 Days</h2>
    <div id="expiring-table">Loading...</div>
  </div>

  <div class="section">
    <h2>All Active Contracts</h2>
    <div id="all-contracts">Loading...</div>
  </div>

  <div class="section">
    <h2>Quick API</h2>
    <pre>
# Add a contract
curl -X POST http://localhost:3000/contracts \\
  -H "Content-Type: application/json" \\
  -d '{"client_name":"Acme Corp","title":"Annual SaaS License","start_date":"2024-01-01","end_date":"2025-01-01","value_usd":12000,"type":"subscription"}'

# Get expiring in 30 days
curl http://localhost:3000/expiring?days=30

# Renew a contract
curl -X POST http://localhost:3000/contracts/CONTRACT_ID/renew \\
  -H "Content-Type: application/json" \\
  -d '{"new_end_date":"2026-01-01","new_value_usd":13000}'
    </pre>
  </div>

  <script>
  const urgencyClass = (u) => u;
  const urgencyLabel = {expired:'EXPIRED',critical:'< 7 DAYS',warning:'< 30 DAYS',ok:'OK'};

  async function load() {
    const stats = await fetch('/stats').then(r=>r.json());
    document.getElementById('stats-cards').innerHTML = [
      ['Active Contracts', stats.total_active, ''],
      ['Expiring in 30d', stats.expiring_within_30d, ''],
      ['Expired', stats.expired, ''],
      ['Total Value', '$'+stats.total_value_usd.toLocaleString(undefined,{minimumFractionDigits:0}), ''],
    ].map(([label,val])=>\`<div class="card"><div class="card-value">\${val}</div><div class="card-label">\${label}</div></div>\`).join('');

    const exp = await fetch('/expiring?days=60').then(r=>r.json());
    if (!exp.contracts.length) {
      document.getElementById('expiring-table').innerHTML = '<p style="color:#8b949e">No contracts expiring in the next 60 days.</p>';
    } else {
      const rows = exp.contracts.map(c=>\`
        <tr>
          <td>\${c.client_name}</td>
          <td>\${c.title}</td>
          <td>\${c.end_date}</td>
          <td><span class="badge \${urgencyClass(c.urgency)}">\${urgencyLabel[c.urgency]}</span></td>
          <td>$\${(c.value_usd||0).toLocaleString()}</td>
          <td>\${c.type}</td>
        </tr>
      \`).join('');
      document.getElementById('expiring-table').innerHTML = \`<table><tr><th>Client</th><th>Contract</th><th>Expires</th><th>Status</th><th>Value</th><th>Type</th></tr>\${rows}</table>\`;
    }

    const all = await fetch('/contracts?status=active').then(r=>r.json());
    if (!all.length) {
      document.getElementById('all-contracts').innerHTML = '<p style="color:#8b949e">No contracts yet. Add one via the API.</p>';
    } else {
      const rows = all.map(c=>\`
        <tr>
          <td>\${c.client_name}</td>
          <td>\${c.title}</td>
          <td>\${c.start_date}</td>
          <td>\${c.end_date}</td>
          <td><span class="badge \${urgencyClass(c.urgency)}">\${c.days_until_expiry >= 0 ? c.days_until_expiry+' days' : 'EXPIRED'}</span></td>
          <td>$\${(c.value_usd||0).toLocaleString()}</td>
        </tr>
      \`).join('');
      document.getElementById('all-contracts').innerHTML = \`<table><tr><th>Client</th><th>Title</th><th>Start</th><th>End</th><th>Days Left</th><th>Value</th></tr>\${rows}</table>\`;
    }
  }
  load();
  </script>
</body>
</html>`);
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`Contract Pulse running on http://localhost:${PORT}`);
});

module.exports = app;
