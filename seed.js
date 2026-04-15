/**
 * Seed script — adds sample contracts to the database for demo purposes.
 * Run: node seed.js
 */

const http = require('http');

const BASE = 'http://localhost:3000';

function post(path, data) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify(data);
    const options = {
      hostname: 'localhost',
      port: 3000,
      path,
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }
    };
    const req = http.request(options, (res) => {
      let buf = '';
      res.on('data', d => buf += d);
      res.on('end', () => resolve(JSON.parse(buf)));
    });
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

const today = new Date();
const d = (daysOffset) => {
  const dt = new Date(today);
  dt.setDate(dt.getDate() + daysOffset);
  return dt.toISOString().split('T')[0];
};
const past = (daysOffset) => d(-daysOffset);

async function seed() {
  const contracts = [
    { client_name: 'Acme Corporation', client_email: 'legal@acme.com', title: 'Annual SaaS Platform License', type: 'subscription', value_usd: 24000, start_date: past(180), end_date: d(5), renewal_type: 'annual', auto_renew: true, notes: 'Key enterprise client — auto-renew at $26k if approved' },
    { client_name: 'Globex Inc', client_email: 'procurement@globex.com', title: 'Marketing Agency Retainer', type: 'retainer', value_usd: 8000, start_date: past(60), end_date: d(15), renewal_type: 'monthly', notes: '10% increase proposed at renewal' },
    { client_name: 'Initech LLC', client_email: 'finance@initech.com', title: 'Software Maintenance Agreement', type: 'maintenance', value_usd: 3600, start_date: past(300), end_date: d(25), renewal_type: 'annual' },
    { client_name: 'Umbrella Solutions', client_email: 'ops@umbrella.com', title: 'Data Processing Contract', type: 'contract', value_usd: 15000, start_date: past(30), end_date: d(120), renewal_type: 'manual', notes: 'GDPR review required at renewal' },
    { client_name: 'Stark Industries', client_email: 'tony@stark.com', title: 'Enterprise Security Suite', type: 'subscription', value_usd: 60000, start_date: past(90), end_date: d(275), renewal_type: 'annual', auto_renew: true },
    { client_name: 'Wayne Enterprises', client_email: 'bruce@wayne.com', title: 'Consulting Services Agreement', type: 'consulting', value_usd: 5000, start_date: past(45), end_date: d(-3), status: 'expired', notes: 'Waiting on renewal decision' },
    { client_name: 'Dunder Mifflin', client_email: 'michael@dundermifflin.com', title: 'Cloud Storage Subscription', type: 'subscription', value_usd: 1200, start_date: past(180), end_date: d(8), renewal_type: 'annual' },
    { client_name: 'Pied Piper', client_email: 'richard@piedpiper.com', title: 'API License Agreement', type: 'license', value_usd: 18000, start_date: past(10), end_date: d(355), renewal_type: 'annual', auto_renew: true },
  ];

  console.log('Seeding contracts...');
  for (const c of contracts) {
    try {
      const result = await post('/contracts', c);
      console.log(`  Created: ${c.client_name} — ${c.title} (expires ${c.end_date})`);

      // Add reminder for contracts with upcoming deadlines
      if (result.id) {
        await post(`/contracts/${result.id}/reminders`, {
          remind_days_before: 14,
          channel: 'log',
        });
      }
    } catch (e) {
      console.error(`  Error for ${c.client_name}: ${e.message}`);
    }
  }

  console.log('\nFetching expiring contracts (next 30 days)...');
  const r = await new Promise((resolve) => {
    http.get('http://localhost:3000/expiring?days=30', (res) => {
      let buf = '';
      res.on('data', d => buf += d);
      res.on('end', () => resolve(JSON.parse(buf)));
    });
  });
  console.log(`  ${r.count} contract(s) expiring, total value $${r.total_value_usd.toLocaleString()}`);
  r.contracts.forEach(c => console.log(`    [${c.urgency.toUpperCase()}] ${c.client_name}: ${c.title} — ${c.days_until_expiry} days`));

  console.log('\nDone! Visit http://localhost:3000 for the dashboard.');
}

seed().catch(console.error);
