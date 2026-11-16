/*
 * Lead Pipeline: shared stage logic.
 *
 * The same functions run in two places:
 *   1. In the browser, as the dashboard's demo mode (simulated n8n run).
 *   2. Inside the n8n workflow's Code nodes. n8n/build_workflow.py copies each
 *      "n8n:<block>" section below into its own Code node, so the dashboard and
 *      the workflow can never drift apart.
 *
 * Keep every block self-contained plain JavaScript (no imports, no DOM).
 * Sample clients, campaigns and contacts are fictional.
 */

/* ==== n8n:helpers ==== */
const PIPELINE_VERSION = '1.0.0';

// Campaign config: in production this is a lookup table (Google Sheet / Postgres)
// that maps UTM values to ad-platform campaigns.
const CAMPAIGNS = [
  { id: 'c1', client: 'Coastline Dental',   channel: 'Meta Ads',   name: 'Dental Implants | Lead Form',    utm: 'dental_implants_lf',       imp: [500, 1200],  ctr: [0.012, 0.022], cvr: [0.05, 0.08], cpc: [2.0, 3.2],  book: 0.30, value: [400, 1200] },
  { id: 'c2', client: 'Coastline Dental',   channel: 'Google Ads', name: 'Dental Implants | Search',       utm: 'dental_implants_search',   imp: [120, 300],   ctr: [0.05, 0.09],   cvr: [0.08, 0.12], cpc: [6, 11],     book: 0.40, value: [400, 1200] },
  { id: 'c3', client: 'Coastline Dental',   channel: 'Meta Ads',   name: 'Invisalign | Reels',             utm: 'invisalign_reels',         imp: [800, 1700],  ctr: [0.008, 0.016], cvr: [0.03, 0.06], cpc: [1.5, 2.6],  book: 0.20, value: [600, 1400] },
  { id: 'c4', client: 'Gleam Auto Care',    channel: 'Meta Ads',   name: 'Ceramic Coating | Promo',        utm: 'ceramic_coating_promo',    imp: [500, 1200],  ctr: [0.010, 0.020], cvr: [0.04, 0.07], cpc: [1.2, 2.2],  book: 0.35, value: [300, 700] },
  { id: 'c5', client: 'Gleam Auto Care',    channel: 'Google Ads', name: 'Car Detailing Near Me | Search', utm: 'detailing_search',         imp: [100, 250],   ctr: [0.06, 0.10],   cvr: [0.08, 0.14], cpc: [2.0, 3.5],  book: 0.45, value: [150, 320] },
  { id: 'c6', client: 'Rapid Flow Plumbing', channel: 'Google Ads', name: 'Emergency Plumber | Search',    utm: 'emergency_plumber_search', imp: [90, 220],    ctr: [0.07, 0.12],   cvr: [0.10, 0.16], cpc: [9, 16],     book: 0.50, value: [300, 800] },
  { id: 'c7', client: 'Rapid Flow Plumbing', channel: 'Meta Ads',   name: 'Water Heater | Lead Form',      utm: 'water_heater_lf',          imp: [400, 900],   ctr: [0.009, 0.018], cvr: [0.03, 0.06], cpc: [1.8, 3.0],  book: 0.25, value: [800, 1800] },
];

const HOUR_MS = 3600000;
const WINDOW_HOURS = 24;
// Relative activity by local hour of day (morning and evening peaks).
const HOUR_WEIGHT = [0.15, 0.1, 0.08, 0.08, 0.1, 0.2, 0.4, 0.65, 0.85, 1, 1, 0.95, 0.85, 0.8, 0.8, 0.85, 0.9, 0.95, 1, 1, 0.9, 0.7, 0.45, 0.25];
const FIRST = ['James', 'Maria', 'Robert', 'Linda', 'Michael', 'Patricia', 'David', 'Jennifer', 'Daniel', 'Elizabeth', 'Carlos', 'Aisha', 'Kevin', 'Grace', 'Brian', 'Sofia', 'Jason', 'Nina', 'Anthony', 'Chloe'];
const LAST = ['Smith', 'Garcia', 'Johnson', 'Nguyen', 'Brown', 'Martinez', 'Lee', 'Walker', 'Reyes', 'Hall', 'Young', 'Lopez', 'King', 'Wright', 'Scott', 'Torres', 'Hill', 'Adams', 'Baker', 'Rivera'];
const DOMAINS = ['example.com', 'example.net', 'example.org', 'mail.example.com'];

function hashStr(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
function rng(seed) {
  let a = typeof seed === 'string' ? hashStr(seed) : seed >>> 0;
  return function () {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function between(r, range) { return range[0] + r() * (range[1] - range[0]); }
function pick(r, arr) { return arr[Math.floor(r() * arr.length)]; }
function pad2(n) { return String(n).padStart(2, '0'); }
function round2(n) { return Math.round(n * 100) / 100; }
function isoDate(d) { return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()); }

// The simulated "world": what really happened across both ad platforms and the CRM
// in the last 24 hours. Deterministic for a given hour, so every poll sees the same
// history and only the current hour grows.
function simulateWorld(nowMs) {
  const now = Math.floor(nowMs / 5000) * 5000;
  const currentHour = Math.floor(now / HOUR_MS);
  const hours = [];
  const leads = [];
  for (let hi = currentHour - WINDOW_HOURS + 1; hi <= currentHour; hi++) {
    const start = hi * HOUR_MS;
    const frac = hi === currentHour ? (now - start) / HOUR_MS : 1;
    const w = HOUR_WEIGHT[new Date(start).getHours()];
    const rows = [];
    for (const c of CAMPAIGNS) {
      const r = rng('h' + hi + c.id);
      const impressionsFull = Math.round(between(r, c.imp) * w);
      const clicksFull = Math.round(impressionsFull * between(r, c.ctr));
      const spendFull = clicksFull * between(r, c.cpc);
      const leadCount = Math.max(0, Math.round(clicksFull * between(r, c.cvr) + (r() - 0.5)));
      let realised = 0;
      for (let k = 0; k < leadCount; k++) {
        const lr = rng('l' + hi + c.id + k);
        const ts = start + Math.floor(lr() * HOUR_MS);
        if (ts > now) continue;
        realised++;
        leads.push(makeLead(lr, c, ts, hi + c.id + k));
      }
      rows.push({
        campaign: c,
        impressions: Math.round(impressionsFull * frac),
        clicks: Math.round(clicksFull * frac),
        spend: round2(spendFull * frac),
        leads: realised,
        overReport: r() < 0.1 ? 1 : 0,
      });
    }
    // Organic website-form leads (no ad spend).
    const or = rng('o' + hi);
    const organicCount = Math.round(or() * 1.4 * w);
    for (let k = 0; k < organicCount; k++) {
      const lr = rng('ol' + hi + k);
      const ts = start + Math.floor(lr() * HOUR_MS);
      if (ts <= now) leads.push(makeLead(lr, null, ts, 'o' + hi + k));
    }
    hours.push({ start, rows });
  }
  return { now, hours, leads };
}

function makeLead(r, c, ts, key) {
  const first = pick(r, FIRST);
  const last = pick(r, LAST);
  const booked = r() < (c ? c.book : 0.3);
  const valueRange = c ? c.value : [200, 900];
  return {
    id: 'ct_' + hashStr('lead' + key).toString(36),
    key,
    campaign: c,
    ts,
    first,
    last,
    email: (first + '.' + last + Math.floor(r() * 90 + 10)).toLowerCase() + '@' + pick(r, DOMAINS),
    phone: '555' + String(Math.floor(r() * 9000000 + 1000000)),
    booked,
    value: booked ? Math.round(between(r, valueRange)) : 0,
  };
}
/* ==== n8n:end ==== */

/* ==== n8n:extractMeta ==== */
// Shape mirrors the Meta Marketing API insights endpoint:
// GET /act_{ad_account_id}/insights?level=campaign&breakdowns=hourly_stats_aggregated_by_advertiser_time_zone
function extractMetaAds(nowMs) {
  const t0 = Date.now();
  const world = simulateWorld(nowMs);
  const rows = [];
  for (const h of world.hours) {
    const d = new Date(h.start);
    for (const x of h.rows) {
      if (x.campaign.channel !== 'Meta Ads') continue;
      const r = rng('mx' + h.start + x.campaign.id);
      const name = r() < 0.1 ? x.campaign.name.toUpperCase() + '  ' : r() < 0.15 ? '  ' + x.campaign.name : x.campaign.name;
      const row = {
        _source: 'meta_ads',
        campaign_name: name,
        date_start: isoDate(d),
        hourly_stats_aggregated_by_advertiser_time_zone: pad2(d.getHours()) + ':00:00 - ' + pad2(d.getHours()) + ':59:59',
        impressions: String(x.impressions),
        clicks: String(x.clicks),
        spend: r() < 0.03 ? null : x.spend.toFixed(2),
        actions: [{ action_type: 'lead', value: String(x.leads + x.overReport) }],
      };
      rows.push(row);
      // API pagination overlap occasionally returns the same row twice.
      if (r() < 0.04) rows.push(Object.assign({}, row));
    }
  }
  return { rows, ms: Date.now() - t0 };
}
/* ==== n8n:end ==== */

/* ==== n8n:extractGoogle ==== */
// Shape mirrors a Google Ads API searchStream (GAQL) result row:
// SELECT campaign.name, segments.date, segments.hour, metrics.impressions,
//        metrics.clicks, metrics.cost_micros, metrics.conversions FROM campaign
function extractGoogleAds(nowMs) {
  const t0 = Date.now();
  const world = simulateWorld(nowMs);
  const rows = [];
  for (const h of world.hours) {
    const d = new Date(h.start);
    for (const x of h.rows) {
      if (x.campaign.channel !== 'Google Ads') continue;
      const r = rng('gx' + h.start + x.campaign.id);
      const row = {
        _source: 'google_ads',
        campaign: { name: r() < 0.12 ? ' ' + x.campaign.name.toLowerCase() : x.campaign.name },
        segments: { date: isoDate(d), hour: d.getHours() },
        metrics: {
          impressions: String(x.impressions),
          clicks: String(x.clicks),
          cost_micros: String(Math.round(x.spend * 1e6)),
          conversions: x.leads + (r() < 0.15 ? 1 : 0),
        },
      };
      rows.push(row);
      if (r() < 0.03) rows.push(JSON.parse(JSON.stringify(row)));
    }
  }
  return { rows, ms: Date.now() - t0 };
}
/* ==== n8n:end ==== */

/* ==== n8n:extractGhl ==== */
// Shape mirrors GoHighLevel contacts + opportunity data:
// GET https://services.leadconnectorhq.com/contacts/?locationId=...
// Real CRM exports are messy: mixed formats, duplicates, test leads, missing UTMs.
function extractGhlContacts(nowMs) {
  const t0 = Date.now();
  const world = simulateWorld(nowMs);
  const metaLabels = ['facebook', 'Facebook Lead Ads', 'FB', 'instagram', 'Meta'];
  const googleLabels = ['google', 'Google Ads', 'adwords', 'google_cpc'];
  const organicLabels = ['website', 'Website Form', 'organic'];
  const rows = [];
  const toRaw = function (lead, r, overrides) {
    const c = lead.campaign;
    const d = new Date(lead.ts);
    const fmt = r();
    const dateAdded = fmt < 0.6 ? d.toISOString()
      : fmt < 0.85 ? pad2(d.getMonth() + 1) + '/' + pad2(d.getDate()) + '/' + d.getFullYear() + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes())
      : lead.ts;
    const p = lead.phone;
    const pf = r();
    const phone = pf < 0.05 ? '' : pf < 0.3 ? '(' + p.slice(0, 3) + ') ' + p.slice(3, 6) + '-' + p.slice(6)
      : pf < 0.55 ? p.slice(0, 3) + '.' + p.slice(3, 6) + '.' + p.slice(6)
      : pf < 0.8 ? '+1' + p : '1 ' + p;
    const ef = r();
    const email = ef < 0.04 ? pick(r, ['n/a', 'none', 'test@', ''])
      : ef < 0.3 ? '  ' + lead.email.replace(/^./, function (m) { return m.toUpperCase(); }).replace(/@.*$/, function (m) { return m.toUpperCase(); }) + ' '
      : lead.email;
    const labels = !c ? organicLabels : c.channel === 'Meta Ads' ? metaLabels : googleLabels;
    const raw = {
      _source: 'ghl',
      id: lead.id,
      firstName: r() < 0.2 ? lead.first.toLowerCase() + ' ' : lead.first,
      lastName: r() < 0.15 ? lead.last.toUpperCase() : lead.last,
      email,
      phone,
      source: pick(r, labels),
      tags: c ? [c.client.split(' ')[0].toLowerCase(), 'new lead'] : ['website'],
      dateAdded,
      customFields: { utm_campaign: c && r() > 0.08 ? c.utm : null },
      opportunity: {
        status: lead.booked ? 'won' : r() < 0.2 ? 'lost' : 'open',
        monetaryValue: lead.booked ? (r() < 0.5 ? lead.value.toLocaleString('en-US') + '.00' : lead.value) : null,
      },
    };
    return Object.assign(raw, overrides || {});
  };
  for (const lead of world.leads) {
    const r = rng('gh' + lead.key);
    rows.push(toRaw(lead, r));
    // Same person re-submits the form a few minutes later (duplicate contact).
    if (r() < 0.07) {
      const ts = lead.ts + Math.floor(2 + r() * 18) * 60000;
      if (ts <= world.now) {
        const dup = toRaw(Object.assign({}, lead, { ts }), rng('dup' + lead.key), { id: lead.id + 'd' });
        dup.email = '  ' + lead.email.toUpperCase();
        rows.push(dup);
      }
    }
  }
  // Staff test submissions that must never reach reporting.
  const firstHour = world.hours[0].start;
  for (let t = firstHour; t <= world.now; t += 6 * HOUR_MS) {
    const r = rng('test' + t);
    rows.push({
      _source: 'ghl', id: 'ct_test' + t.toString(36), firstName: 'Test', lastName: 'Lead',
      email: 'test@example.com', phone: '5555555555', source: 'Website Form', tags: ['test'],
      dateAdded: new Date(t + Math.floor(r() * HOUR_MS)).toISOString(),
      customFields: { utm_campaign: null }, opportunity: { status: 'open', monetaryValue: null },
    });
  }
  return { rows, ms: Date.now() - t0 };
}
/* ==== n8n:end ==== */

/* ==== n8n:clean ==== */
// Input: every raw row from the three sources (n8n Merge node output).
// Output: one object with clean ad rows, clean leads, quality stats and samples.
function cleanData(rawRows) {
  const t0 = Date.now();
  const q = {
    rawRows: rawRows.length, bySource: { meta_ads: 0, google_ads: 0, ghl: 0 },
    duplicatesRemoved: 0, testLeadsRemoved: 0, invalidEmails: 0, emailsNormalized: 0,
    phonesNormalized: 0, missingPhones: 0, sourcesMapped: 0, datesParsed: 0,
    nullSpendFilled: 0, campaignNamesFixed: 0, microsConverted: 0, cleanRows: 0,
  };
  const extractMs = {};
  const ads = [];
  const adKeys = new Set();
  const contacts = [];
  for (const row of rawRows) {
    const src = row._source;
    if (q.bySource[src] !== undefined) q.bySource[src]++;
    if (row._extractMs !== undefined) extractMs[src] = row._extractMs;
    if (src === 'meta_ads' || src === 'google_ads') {
      const isMeta = src === 'meta_ads';
      const rawName = isMeta ? row.campaign_name : row.campaign.name;
      const name = String(rawName || '').trim().replace(/\s+/g, ' ');
      const canonical = CAMPAIGNS.find(function (c) { return c.name.toLowerCase() === name.toLowerCase(); });
      if (rawName !== (canonical ? canonical.name : name)) q.campaignNamesFixed++;
      const date = isMeta ? row.date_start : row.segments.date;
      const hour = isMeta ? parseInt(row.hourly_stats_aggregated_by_advertiser_time_zone, 10) : Number(row.segments.hour);
      const key = src + '|' + name.toLowerCase() + '|' + date + '|' + hour;
      if (adKeys.has(key)) { q.duplicatesRemoved++; continue; }
      adKeys.add(key);
      let spend;
      if (isMeta) {
        if (row.spend === null || row.spend === undefined || row.spend === '') { spend = 0; q.nullSpendFilled++; } else spend = parseFloat(row.spend);
      } else { spend = Number(row.metrics.cost_micros) / 1e6; q.microsConverted++; }
      const leadAction = isMeta ? (row.actions || []).find(function (a) { return a.action_type === 'lead'; }) : null;
      ads.push({
        channel: isMeta ? 'Meta Ads' : 'Google Ads',
        campaign: canonical ? canonical.name : name,
        client: canonical ? canonical.client : 'Unknown',
        date, hour,
        hourStart: new Date(date + 'T' + pad2(hour) + ':00:00').getTime(),
        impressions: parseInt(isMeta ? row.impressions : row.metrics.impressions, 10) || 0,
        clicks: parseInt(isMeta ? row.clicks : row.metrics.clicks, 10) || 0,
        spend: round2(spend || 0),
        platformLeads: isMeta ? parseInt(leadAction ? leadAction.value : '0', 10) : Number(row.metrics.conversions) || 0,
      });
    } else if (src === 'ghl') {
      contacts.push(row);
    }
  }

  const sourceMap = function (s) {
    const v = String(s || '').toLowerCase().trim();
    if (/facebook|fb|instagram|meta/.test(v)) return 'Meta Ads';
    if (/google|adwords|cpc/.test(v)) return 'Google Ads';
    return 'Organic';
  };
  const parseDate = function (v) {
    if (typeof v === 'number') return v;
    const s = String(v).trim();
    const us = s.match(/^(\d{2})\/(\d{2})\/(\d{4}) (\d{2}):(\d{2})$/);
    if (us) return new Date(+us[3], +us[1] - 1, +us[2], +us[4], +us[5]).getTime();
    return new Date(s).getTime();
  };
  const normPhone = function (p) {
    const digits = String(p || '').replace(/\D/g, '');
    if (digits.length === 10) return '+1' + digits;
    if (digits.length === 11 && digits.charAt(0) === '1') return '+' + digits;
    return null;
  };
  const titleCase = function (s) { s = String(s || '').trim().toLowerCase(); return s.charAt(0).toUpperCase() + s.slice(1); };
  const emailRe = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

  const sorted = contacts.slice().sort(function (a, b) { return parseDate(a.dateAdded) - parseDate(b.dateAdded); });
  const seen = new Map();
  const leads = [];
  const samples = [];
  for (const row of sorted) {
    const issues = [];
    if (/^test$/i.test(String(row.firstName).trim()) || (row.tags || []).indexOf('test') >= 0) {
      q.testLeadsRemoved++;
      if (!samples.some(function (s) { return s.result === 'Removed: test lead'; })) samples.push({ raw: row, issues: ['test submission'], result: 'Removed: test lead' });
      continue;
    }
    const rawEmail = String(row.email || '');
    let email = rawEmail.trim().toLowerCase();
    if (email !== rawEmail) { q.emailsNormalized++; issues.push('email case/whitespace'); }
    if (!emailRe.test(email)) { q.invalidEmails++; issues.push('invalid email'); email = null; }
    const phone = normPhone(row.phone);
    if (phone && phone !== row.phone) { q.phonesNormalized++; issues.push('phone format'); }
    if (!phone) { q.missingPhones++; issues.push('missing phone'); }
    const ts = parseDate(row.dateAdded);
    if (typeof row.dateAdded !== 'string' || !/T/.test(row.dateAdded)) { q.datesParsed++; issues.push('date format'); }
    const channel = sourceMap(row.source);
    if (row.source !== channel) q.sourcesMapped++;
    const dedupeKey = email || phone || row.id;
    if (seen.has(dedupeKey)) {
      q.duplicatesRemoved++;
      if (!samples.some(function (s) { return s.result === 'Removed: duplicate'; })) samples.push({ raw: row, issues: issues.concat(['duplicate of ' + seen.get(dedupeKey)]), result: 'Removed: duplicate' });
      continue;
    }
    seen.set(dedupeKey, row.id);
    const mv = row.opportunity && row.opportunity.monetaryValue;
    const value = mv === null || mv === undefined ? 0 : parseFloat(String(mv).replace(/,/g, '')) || 0;
    const lead = {
      id: row.id,
      name: titleCase(row.firstName) + ' ' + titleCase(row.lastName),
      email, phone, channel,
      utm: row.customFields ? row.customFields.utm_campaign : null,
      ts, booked: row.opportunity && row.opportunity.status === 'won', value,
    };
    leads.push(lead);
    if (issues.length >= 2 && samples.filter(function (s) { return typeof s.result !== 'string'; }).length < 4) samples.push({ raw: row, issues, result: lead });
  }
  q.cleanRows = ads.length + leads.length;
  const fixes = q.emailsNormalized + q.invalidEmails + q.phonesNormalized + q.datesParsed + q.sourcesMapped + q.nullSpendFilled + q.campaignNamesFixed;
  q.score = Math.round(100 * q.cleanRows / Math.max(1, q.cleanRows + q.duplicatesRemoved + q.testLeadsRemoved + q.invalidEmails + q.missingPhones));
  q.fixes = fixes;
  return { ads, leads, quality: q, samples, timings: { extract: extractMs, clean: Date.now() - t0 } };
}
/* ==== n8n:end ==== */

/* ==== n8n:transform ==== */
// Joins CRM leads to ad campaigns through the UTM lookup table and models
// campaign-level and hour-level fact tables.
function transformData(cleaned) {
  const t0 = Date.now();
  const byUtm = {};
  CAMPAIGNS.forEach(function (c) { byUtm[c.utm] = c; });
  const facts = {};
  const factFor = function (campaign, channel, client) {
    const k = channel + '|' + campaign;
    if (!facts[k]) facts[k] = { campaign, channel, client, spend: 0, impressions: 0, clicks: 0, platformLeads: 0, leads: 0, booked: 0, revenue: 0 };
    return facts[k];
  };
  const hourKeys = [];
  const hourly = {};
  const nowHour = Math.floor(Date.now() / HOUR_MS);
  for (let hi = nowHour - WINDOW_HOURS + 1; hi <= nowHour; hi++) {
    hourKeys.push(hi * HOUR_MS);
    hourly[hi * HOUR_MS] = { start: hi * HOUR_MS, spend: 0, leads: { 'Meta Ads': 0, 'Google Ads': 0, Organic: 0 }, booked: 0 };
  }
  const bucket = function (ms) { return Math.floor(ms / HOUR_MS) * HOUR_MS; };
  for (const a of cleaned.ads) {
    const f = factFor(a.campaign, a.channel, a.client);
    f.spend += a.spend; f.impressions += a.impressions; f.clicks += a.clicks; f.platformLeads += a.platformLeads;
    const h = hourly[bucket(a.hourStart)];
    if (h) h.spend += a.spend;
  }
  let unattributed = 0;
  const enriched = cleaned.leads.map(function (l) {
    const c = l.utm ? byUtm[l.utm] : null;
    let f;
    if (c) f = factFor(c.name, c.channel, c.client);
    else if (l.channel === 'Organic') f = factFor('Website Form', 'Organic', 'All clients');
    else { unattributed++; f = factFor('(unattributed ' + l.channel + ' leads)', l.channel, 'Missing UTM'); }
    f.leads++; if (l.booked) { f.booked++; f.revenue += l.value; }
    const h = hourly[bucket(l.ts)];
    if (h) { h.leads[l.channel]++; if (l.booked) h.booked++; }
    return Object.assign({}, l, { campaign: f.campaign, client: f.client });
  });
  const campaignFacts = Object.keys(facts).map(function (k) {
    const f = facts[k];
    f.spend = round2(f.spend);
    return f;
  });
  return {
    campaignFacts,
    hourly: hourKeys.map(function (k) { const h = hourly[k]; h.spend = round2(h.spend); return h; }),
    leads: enriched,
    unattributed,
    quality: cleaned.quality,
    samples: cleaned.samples,
    timings: Object.assign({}, cleaned.timings, { transform: Date.now() - t0 }),
    counts: { adRows: cleaned.ads.length, leadRows: cleaned.leads.length, factRows: campaignFacts.length },
  };
}
/* ==== n8n:end ==== */

/* ==== n8n:analyze ==== */
// Builds the JSON payload the dashboard renders: KPIs, breakdowns, insights.
function analyzeData(model) {
  const t0 = Date.now();
  const sum = function (arr, k) { return arr.reduce(function (s, x) { return s + (x[k] || 0); }, 0); };
  const div = function (a, b) { return b ? a / b : null; };
  const F = model.campaignFacts;
  const paid = F.filter(function (f) { return f.channel !== 'Organic'; });
  const kpis = {
    spend: round2(sum(F, 'spend')), impressions: sum(F, 'impressions'), clicks: sum(F, 'clicks'),
    leads: sum(F, 'leads'), paidLeads: sum(paid, 'leads'), booked: sum(F, 'booked'), revenue: sum(F, 'revenue'),
  };
  kpis.cpl = round2(div(kpis.spend, kpis.paidLeads) || 0);
  kpis.ctr = div(kpis.clicks, kpis.impressions) || 0;
  kpis.bookingRate = div(kpis.booked, kpis.leads) || 0;
  kpis.roas = round2(div(sum(paid, 'revenue'), kpis.spend) || 0);

  const channels = ['Meta Ads', 'Google Ads', 'Organic'].map(function (ch) {
    const rows = F.filter(function (f) { return f.channel === ch; });
    const spend = round2(sum(rows, 'spend'));
    const leads = sum(rows, 'leads');
    const platformLeads = sum(rows, 'platformLeads');
    const revenue = sum(rows, 'revenue');
    return {
      channel: ch, spend, leads, platformLeads, booked: sum(rows, 'booked'), revenue,
      cpl: spend ? round2(div(spend, leads) || 0) : null,
      roas: spend ? round2(revenue / spend) : null,
    };
  });

  const campaigns = F.filter(function (f) { return f.channel !== 'Organic'; }).map(function (f) {
    return Object.assign({}, f, {
      cpl: f.leads && f.spend ? round2(f.spend / f.leads) : null,
      ctr: f.impressions ? f.clicks / f.impressions : 0,
      bookingRate: f.leads ? f.booked / f.leads : 0,
      roas: f.spend ? round2(f.revenue / f.spend) : null,
    });
  }).sort(function (a, b) { return b.spend - a.spend; });

  const insights = [];
  campaigns.forEach(function (c) {
    const ch = channels.find(function (x) { return x.channel === c.channel; });
    c.flag = null;
    if (c.campaign.indexOf('(unattributed') === 0) return;
    if (c.cpl !== null && ch.cpl && c.cpl > ch.cpl * 1.5 && c.spend > 50) {
      c.flag = 'high-cpl';
      insights.push({ level: 'warning', title: 'High cost per lead', text: c.campaign + ' (' + c.client + ') has a $' + c.cpl.toFixed(2) + ' cost per lead, ' + Math.round((c.cpl / ch.cpl - 1) * 100) + '% above the ' + c.channel + ' average. Review targeting or creative.' });
    } else if (c.leads === 0 && c.spend > 40) {
      c.flag = 'no-leads';
      insights.push({ level: 'critical', title: 'Spend with no leads', text: c.campaign + ' spent $' + c.spend.toFixed(2) + ' with no CRM leads in 24h. Check the form, tracking and UTM tags.' });
    } else if (c.roas !== null && c.roas >= 4) {
      c.flag = 'top';
    }
  });
  const best = campaigns.filter(function (c) { return c.roas !== null && c.leads > 0; }).sort(function (a, b) { return b.roas - a.roas; })[0];
  if (best) insights.unshift({ level: 'good', title: 'Opportunity', text: best.campaign + ' is the top performer at ' + best.roas.toFixed(1) + 'x ROAS ($' + best.revenue.toLocaleString('en-US') + ' booked from $' + best.spend.toFixed(0) + ' spend). Consider shifting budget here.' });
  channels.filter(function (c) { return c.spend; }).forEach(function (c) {
    if (!c.leads) return;
    const gap = (c.platformLeads - c.leads) / c.leads;
    if (gap > 0.08) insights.push({ level: 'info', title: 'Tracking gap', text: c.channel + ' reports ' + c.platformLeads + ' leads but the CRM received ' + c.leads + ' (' + Math.round(gap * 100) + '% over-reported). Use CRM leads as the source of truth for cost per lead.' });
  });
  if (model.unattributed > 0) insights.push({ level: 'info', title: 'Missing UTMs', text: model.unattributed + ' paid leads arrived without a utm_campaign value and could not be matched to a campaign. Fix the UTM template on those ads.' });
  const q = model.quality;
  insights.push({ level: q.score >= 90 ? 'good' : 'warning', title: 'Data quality', text: 'Data quality score ' + q.score + '%: removed ' + q.duplicatesRemoved + ' duplicates and ' + q.testLeadsRemoved + ' test leads, fixed ' + q.fixes + ' field issues before analysis.' });

  const feed = model.leads.slice().sort(function (a, b) { return b.ts - a.ts; }).slice(0, 10).map(function (l) {
    const parts = l.name.split(' ');
    return { name: parts[0] + ' ' + (parts[1] || '').charAt(0) + '.', campaign: l.campaign, client: l.client, channel: l.channel, ts: l.ts, booked: l.booked, value: l.value };
  });

  const timings = Object.assign({}, model.timings, { analyze: Date.now() - t0 });
  const ex = q.bySource;
  return {
    version: PIPELINE_VERSION,
    generatedAt: new Date().toISOString(),
    windowHours: WINDOW_HOURS,
    pipeline: [
      { key: 'extract', label: 'Extract', detail: ex.meta_ads + ' Meta · ' + ex.google_ads + ' Google · ' + ex.ghl + ' GHL rows', rows: q.rawRows, ms: Math.max(0, (timings.extract.meta_ads || 0) + (timings.extract.google_ads || 0) + (timings.extract.ghl || 0)) },
      { key: 'clean', label: 'Clean', detail: (q.duplicatesRemoved + q.testLeadsRemoved) + ' removed · ' + q.fixes + ' fixed', rows: q.cleanRows, ms: timings.clean },
      { key: 'transform', label: 'Transform', detail: model.counts.factRows + ' campaign facts · ' + model.hourly.length + ' hourly buckets', rows: model.counts.factRows, ms: timings.transform },
      { key: 'analyze', label: 'Analyze', detail: '8 KPIs · ' + insights.length + ' insights', rows: insights.length, ms: timings.analyze },
    ],
    kpis,
    channels,
    campaigns,
    hourly: model.hourly,
    funnel: [
      { stage: 'Impressions', value: kpis.impressions },
      { stage: 'Clicks', value: kpis.clicks },
      { stage: 'Paid leads', value: kpis.paidLeads },
      { stage: 'Booked', value: sum(paid, 'booked') },
    ],
    quality: q,
    samples: model.samples,
    feed,
    insights,
  };
}
/* ==== n8n:end ==== */

/* ==== browser-only ==== */
// Runs the whole workflow in the browser the same way n8n does:
// three extract branches -> merge -> clean -> transform -> analyze.
function runPipelineLocally(nowMs) {
  const tag = function (res) { return res.rows.map(function (r) { return Object.assign(r, { _extractMs: res.ms }); }); };
  const merged = [].concat(tag(extractMetaAds(nowMs)), tag(extractGoogleAds(nowMs)), tag(extractGhlContacts(nowMs)));
  return Object.assign(analyzeData(transformData(cleanData(merged))), { source: 'demo' });
}
if (typeof window !== 'undefined') window.LeadPipeline = { runPipelineLocally, CAMPAIGNS };
