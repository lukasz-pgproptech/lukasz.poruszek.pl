/**
 * Cloudflare Worker – lukasz.poruszek.pl API
 * Pełna obsługa API dla lukasz.poruszek.pl:
 *   - GET  /api/mentoring-slots
 *   - GET  /api/nip/:nip
 *   - POST /api/validate-coupon
 *   - POST /api/reserve-workshop
 *   - POST /api/reserve-mentoring
 *   - POST /api/waitlist
 *   - POST /api/propose-slot
 *   - GET  /api/invoices/:id
 */

import crypto from 'node:crypto';

const CAL_API_KEY = 'cal_live_c60e9d492b4c6ca4e69f6901d24b94b5';
const WORKSHOP_EVENT_TYPE_ID = 7790358;
const WAITLIST_EVENT_TYPE_ID = 7791068;
const ADMIN_EMAIL = 'lukasz.main@gmail.com';
const PAYNOW_API_URL = 'https://api.paynow.pl';

function calculatePaynowSignature(apiKey, signatureKey, idempotencyKey, rawBody) {
  const signaturePayload = {
    headers: {
      'Api-Key': apiKey,
      'Idempotency-Key': idempotencyKey
    },
    parameters: {},
    body: rawBody
  };
  return crypto
    .createHmac('sha256', signatureKey)
    .update(JSON.stringify(signaturePayload))
    .digest('base64');
}

function verifyPaynowWebhookSignature(signatureKey, rawBody, receivedSignature) {
  if (!signatureKey || !receivedSignature) return false;
  const expected = crypto
    .createHmac('sha256', signatureKey)
    .update(rawBody)
    .digest('base64');
  const a = Buffer.from(expected);
  const b = Buffer.from(String(receivedSignature).trim());
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

async function createPaynowPayment(env, { amountPln, externalId, description, buyer, continueUrl }) {
  const apiKey = env.PAYNOW_API_KEY;
  const signatureKey = env.PAYNOW_SIGNATURE_KEY;
  const idempotencyKey = crypto.randomUUID ? crypto.randomUUID() : `idem-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const payload = {
    amount: Math.round(amountPln * 100),
    currency: 'PLN',
    externalId,
    description: String(description).slice(0, 255),
    buyer: {
      email: buyer.email,
      firstName: (buyer.name || 'Klient').split(' ')[0] || 'Klient',
      lastName: (buyer.name || '').split(' ').slice(1).join(' ') || 'Uczestnik',
      ...(buyer.phone ? { phone: { prefix: '+48', number: String(buyer.phone).replace(/\D/g, '').slice(-9) } } : {})
    },
    continueUrl
  };
  const rawBody = JSON.stringify(payload);
  const signature = calculatePaynowSignature(apiKey, signatureKey, idempotencyKey, rawBody);
  const res = await fetch(`${PAYNOW_API_URL}/v3/payments`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Api-Key': apiKey,
      'Idempotency-Key': idempotencyKey,
      'Signature': signature
    },
    body: rawBody
  });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}

const BASE_WORKSHOP_PRICE = 1200;
const BASE_MENTORING_PRICE = 400;

const DEFAULT_COUPONS = {
  'CHORWACJA': { code: 'CHORWACJA', discountPercent: 50, label: '-50% (Rabat partnerski)', affiliateName: 'Partner Chorwacja', active: true, maxUses: null, createdAt: '2026-11-05T00:00:00.000Z' },
  'RESICRAFT': { code: 'RESICRAFT', discountPercent: 50, label: '-50% (Rabat partnerski)', affiliateName: 'Resicraft', active: true, maxUses: null, createdAt: '2026-11-05T00:00:00.000Z' },
  '432834145': { code: '432834145', discountPercent: 100, label: '-100% (Bezpłatny dostęp)', affiliateName: 'VIP / Wewnętrzny', active: true, maxUses: null, createdAt: '2026-11-05T00:00:00.000Z' },
  'ŚWIĘTA': { code: 'ŚWIĘTA', discountPercent: 50, label: '-50% (Promocja świąteczna — tylko warsztaty)', affiliateName: 'Kampania Świąteczna', active: true, maxUses: null, applicableTo: ['workshop'], createdAt: '2026-12-17T00:00:00.000Z' }
};

function isCouponApplicable(couponObj, context) {
  if (!couponObj) return false;
  if (!Array.isArray(couponObj.applicableTo) || couponObj.applicableTo.length === 0) return true;
  if (!context) return true;
  return couponObj.applicableTo.includes(context);
}

function isActiveCouponUsage(r) {
  if (!r) return false;
  const st = String(r.paymentStatus || '').toLowerCase();
  return !['rejected', 'expired', 'abandoned', 'cancelled'].includes(st);
}

function isCouponMaxUsesReached(couponObj, code, reservations) {
  if (!couponObj || couponObj.maxUses === null || couponObj.maxUses === undefined) return false;
  const max = Number(couponObj.maxUses);
  if (!(max > 0)) return false;
  const usedCount = (reservations || []).filter(r => r.coupon === code && isActiveCouponUsage(r)).length;
  return usedCount >= max;
}

async function createCalBookingSafe({ eventTypeId, startIso, name, email, phone, note }) {
  if (!startIso) return false;
  try {
    const calRes = await fetch('https://api.cal.com/v2/bookings', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${CAL_API_KEY}`,
        'Content-Type': 'application/json',
        'cal-api-version': '2024-08-13'
      },
      body: JSON.stringify({
        eventTypeId,
        start: startIso,
        attendee: {
          name,
          email,
          timeZone: 'Europe/Warsaw',
          phoneNumber: phone || undefined
        },
        metadata: {
          source: 'lukasz.poruszek.pl',
          note: note || ''
        }
      })
    });
    if (!calRes.ok) {
      const errTxt = await calRes.text().catch(() => '');
      console.warn(`[Cal.com] HTTP ${calRes.status}:`, errTxt);
      return false;
    }
    return true;
  } catch (err) {
    console.error('[Cal.com] Error:', err);
    return false;
  }
}

function getCouponScopeError(couponObj) {
  if (Array.isArray(couponObj?.applicableTo) && couponObj.applicableTo.length === 1 && couponObj.applicableTo[0] === 'workshop') {
    return 'Ten kod rabatowy obowiązuje wyłącznie na warsztaty.';
  }
  if (Array.isArray(couponObj?.applicableTo) && couponObj.applicableTo.length === 1 && couponObj.applicableTo[0] === 'mentoring') {
    return 'Ten kod rabatowy obowiązuje wyłącznie na mentoring 1:1.';
  }
  return 'Ten kod rabatowy nie obowiązuje dla wybranej usługi.';
}

async function getCouponsMap(env) {
  if (env && env.RESERVATIONS) {
    const stored = await env.RESERVATIONS.get('coupons_config', { type: 'json' });
    if (stored && typeof stored === 'object' && Object.keys(stored).length > 0) {
      if (!stored['ŚWIĘTA']) {
        const seeded = await env.RESERVATIONS.get('coupons_seeded_swieta');
        if (!seeded) {
          stored['ŚWIĘTA'] = DEFAULT_COUPONS['ŚWIĘTA'];
          await env.RESERVATIONS.put('coupons_config', JSON.stringify(stored));
          await env.RESERVATIONS.put('coupons_seeded_swieta', '1');
        }
      }
      return stored;
    }
    await env.RESERVATIONS.put('coupons_config', JSON.stringify(DEFAULT_COUPONS));
    await env.RESERVATIONS.put('coupons_seeded_swieta', '1');
  }
  return { ...DEFAULT_COUPONS };
}

async function saveCouponsMap(env, coupons) {
  if (env && env.RESERVATIONS) {
    await env.RESERVATIONS.put('coupons_config', JSON.stringify(coupons));
  }
}

async function listAllReservations(env) {
  const results = [];
  if (!env || !env.RESERVATIONS) return results;
  let cursor = undefined;
  do {
    const listed = await env.RESERVATIONS.list({ prefix: 'reservation:', cursor });
    for (const key of listed.keys) {
      const val = await env.RESERVATIONS.get(key.name, { type: 'json' });
      if (val) results.push({ id: key.name, ...val });
    }
    cursor = listed.list_complete ? undefined : listed.cursor;
  } while (cursor);
  results.sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
  return results;
}

const WORKSHOP_MAX_SEATS = 5;

const WORKSHOP_GROUPS_CONFIG = {
  december: {
    id: 'december',
    name: 'Grupa grudniowa',
    label: 'Grupa grudniowa (start 1.12.2026, 19:00)',
    startDateIso: '2026-12-01T18:00:00.000Z',
    manualClosed: true,
    maxSeats: WORKSHOP_MAX_SEATS
  },
  january: {
    id: 'january',
    name: 'Grupa styczniowa I',
    label: 'Grupa styczniowa I (start 12.01.2027, 19:00)',
    startDateIso: '2027-01-12T18:00:00.000Z',
    manualClosed: false,
    maxSeats: WORKSHOP_MAX_SEATS
  },
  january2: {
    id: 'january2',
    name: 'Grupa styczniowa II',
    label: 'Grupa styczniowa II (start 13.01.2027, 19:00)',
    startDateIso: '2027-01-13T18:00:00.000Z',
    manualClosed: false,
    maxSeats: WORKSHOP_MAX_SEATS
  },
  january3: {
    id: 'january3',
    name: 'Grupa styczniowa III',
    label: 'Grupa styczniowa III (start 14.01.2027, 19:00)',
    startDateIso: '2027-01-14T18:00:00.000Z',
    manualClosed: false,
    maxSeats: WORKSHOP_MAX_SEATS
  }
};

function resolveWorkshopGroupId(r) {
  if (!r) return null;
  if (r.type && r.type !== 'workshop') return null;
  if (!r.type && r.event && !String(r.event).toLowerCase().includes('warsztat')) return null;
  if (r.groupId && WORKSHOP_GROUPS_CONFIG[r.groupId]) return r.groupId;
  const g = String(r.group || '').toLowerCase();
  if (g.includes('grudniow') || g.includes('1.12.2026') || g.includes('1 grudnia 2026')) return 'december';
  if (g.includes('styczniowa iii') || g.includes('14.01.2027') || g.includes('14 stycznia 2027')) return 'january3';
  if (g.includes('styczniowa ii') || g.includes('13.01.2027') || g.includes('13 stycznia 2027')) return 'january2';
  if (g.includes('styczniowa i') || g.includes('12.01.2027') || g.includes('12 stycznia 2027')) return 'january';
  return null;
}

function isPaidWorkshopReservation(r) {
  return Boolean(r && (r.paymentStatus === 'confirmed' || r.paymentStatus === 'paid'));
}

function isPendingWorkshopReservation(r) {
  return Boolean(r && typeof r.paymentStatus === 'string' && r.paymentStatus.startsWith('pending'));
}

async function getWorkshopGroupsStatus(env, preloadedReservations = null) {
  const reservations = preloadedReservations || await listAllReservations(env);
  const counts = {};
  for (const id of Object.keys(WORKSHOP_GROUPS_CONFIG)) {
    counts[id] = { paidSeats: 0, pendingSeats: 0 };
  }
  for (const r of reservations) {
    const gid = resolveWorkshopGroupId(r);
    if (!gid || !counts[gid]) continue;
    if (isPaidWorkshopReservation(r)) counts[gid].paidSeats += 1;
    else if (isPendingWorkshopReservation(r)) counts[gid].pendingSeats += 1;
  }

  const nowMs = Date.now();
  const groups = {};
  for (const [id, cfg] of Object.entries(WORKSHOP_GROUPS_CONFIG)) {
    const paidSeats = counts[id].paidSeats;
    const pendingSeats = counts[id].pendingSeats;
    const maxSeats = cfg.maxSeats;
    const remainingSeats = Math.max(0, maxSeats - paidSeats);
    const isFull = paidSeats >= maxSeats;
    const isPastStart = Boolean(cfg.startDateIso && nowMs >= new Date(cfg.startDateIso).getTime());
    const manualClosed = Boolean(cfg.manualClosed || isPastStart);
    const isLastSeat = !manualClosed && remainingSeats === 1;
    const closed = Boolean(manualClosed || isFull);
    let statusText = 'Status: Zapisy otwarte';
    if (manualClosed) {
      statusText = 'Status: Zapisy zamknięte';
    } else if (isFull) {
      statusText = 'Status: Brak miejsc';
    } else if (isLastSeat) {
      statusText = 'Status: Zostało ostatnie 1 miejsce!';
    }
    groups[id] = {
      ...cfg,
      manualClosed,
      isPastStart,
      paidSeats,
      pendingSeats,
      remainingSeats,
      isFull,
      isLastSeat,
      closed,
      statusText
    };
  }
  return groups;
}

function toPublicWorkshopGroups(groups) {
  const pub = {};
  for (const [id, g] of Object.entries(groups)) {
    pub[id] = {
      id: g.id,
      name: g.name,
      label: g.label,
      startDateIso: g.startDateIso,
      manualClosed: g.manualClosed,
      isFull: g.isFull,
      isLastSeat: g.isLastSeat,
      remainingSeats: g.isLastSeat ? 1 : null,
      closed: g.closed,
      statusText: g.statusText
    };
  }
  return pub;
}

function isAdminAuthorized(request, env) {
  const expected = (env && env.ADMIN_KEY) ? env.ADMIN_KEY : 'lp-admin-2026';
  const headerKey = request.headers.get('X-Admin-Key') || '';
  const authHeader = request.headers.get('Authorization') || '';
  const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  return (headerKey && headerKey === expected) || (bearer && bearer === expected);
}

export const SELLER_DATA = {
  nip: '7963033913',
  name: 'POLSKA GRUPA PROPTECH SPÓŁKA Z OGRANICZONĄ ODPOWIEDZIALNOŚCIĄ',
  street: 'ul. Jacka Malczewskiego 29',
  postalCode: '26-600',
  city: 'Radom',
  countryCode: 'PL',
  krs: '0001147224',
  regon: '540528562',
  bankAccount: '46 1140 2004 0000 3902 8547 5429',
  rawAccount: '46114020040000390285475429'
};

export const DECEMBER_HOLIDAYS = [24, 25, 26, 31];
const DAILY_HOURS = ['14:00', '15:30', '17:00'];

function getWarsawDateParts(date = new Date()) {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Warsaw',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  });
  const parts = fmt.formatToParts(date);
  const map = {};
  for (const p of parts) map[p.type] = p.value;
  return {
    year: Number(map.year),
    month: Number(map.month),
    day: Number(map.day),
    dateStr: `${map.year}-${map.month}-${map.day}`,
    monthKey: `${map.year}-${map.month}`
  };
}

function getEasterSunday(year) {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(Date.UTC(year, month - 1, day));
}

function getPolishHolidaysForMonth(year, month1to12) {
  const holidays = new Set();
  const addIfMatch = (dt) => {
    if (dt.getUTCFullYear() === year && dt.getUTCMonth() + 1 === month1to12) {
      holidays.add(dt.getUTCDate());
    }
  };
  if (month1to12 === 1) { holidays.add(1); holidays.add(6); }
  else if (month1to12 === 5) { holidays.add(1); holidays.add(3); }
  else if (month1to12 === 8) { holidays.add(15); }
  else if (month1to12 === 11) { holidays.add(1); holidays.add(11); }
  else if (month1to12 === 12) { DECEMBER_HOLIDAYS.forEach(d => holidays.add(d)); }

  const easter = getEasterSunday(year);
  addIfMatch(easter);
  addIfMatch(new Date(easter.getTime() + 86400000));
  addIfMatch(new Date(easter.getTime() + 60 * 86400000));
  return Array.from(holidays).sort((a, b) => a - b);
}

function isMonthOpenForMentoring(monthKey) {
  const m = /^(\d{4})-(\d{2})$/.exec(String(monthKey || ''));
  if (!m) return false;
  const reqTotal = Number(m[1]) * 12 + (Number(m[2]) - 1);
  const now = getWarsawDateParts();
  const curTotal = now.year * 12 + (now.month - 1);
  return reqTotal === curTotal || reqTotal === curTotal + 1;
}

// Standard Rekomendacji ZBP 2D QR dla polskich aplikacji bankowych
export function generateZbpBankQrPayload({ nip = '7963033913', accountRaw, amountPln, recipientShort = 'PG Proptech Sp z oo', title }) {
  const cleanAccount = String(accountRaw || '').replace(/\D/g, '');
  const cleanNip = String(nip || '').replace(/\D/g, '');
  const amountGrosze = Math.round(Number(amountPln || 0) * 100);
  const formattedAmount = String(amountGrosze).padStart(6, '0');

  const cleanRecipient = String(recipientShort || 'PG Proptech Sp z oo')
    .replace(/\|/g, '')
    .trim()
    .slice(0, 20);

  const cleanTitle = String(title || 'Przelew')
    .replace(/\|/g, '')
    .trim()
    .slice(0, 32);

  const fields = [
    cleanNip,
    'PL',
    cleanAccount,
    formattedAmount,
    cleanRecipient,
    cleanTitle,
    '',
    '',
    ''
  ];

  return fields.join('|');
}

function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, HEAD, OPTIONS',
    'Access-Control-Allow-Headers': '*',
  };
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...corsHeaders() },
  });
}

function html(content, status = 200) {
  return new Response(content, {
    status,
    headers: { 'Content-Type': 'text/html; charset=utf-8', ...corsHeaders() },
  });
}

// --------------------------------------------------------------------------
// MENTORING SLOTS (WIELOMIESIĘCZNY) Z UTRZYMANIEM W KV
// --------------------------------------------------------------------------
function hashMonthKey(monthKey) {
  let h = 2166136261;
  for (let i = 0; i < monthKey.length; i++) {
    h ^= monthKey.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function createSeededRng(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function createInitialMonthSlots(monthKey) {
  const [yStr, mStr] = monthKey.split('-');
  const year = Number(yStr);
  const month1to12 = Number(mStr);
  const daysInMonth = new Date(year, month1to12, 0).getDate();
  const holidays = getPolishHolidaysForMonth(year, month1to12);

  const slots = {};
  const workingDays = [];
  for (let day = 1; day <= daysInMonth; day++) {
    const d = new Date(year, month1to12 - 1, day);
    const dow = d.getDay();
    if (dow !== 0 && dow !== 6 && !holidays.includes(day)) {
      workingDays.push(day);
    }
  }

  const allIds = [];
  workingDays.forEach(day => {
    const dayStr = String(day).padStart(2, '0');
    DAILY_HOURS.forEach(time => {
      const id = `${monthKey}-${dayStr}_${time}`;
      allIds.push(id);
      slots[id] = {
        id,
        day,
        date: `${monthKey}-${dayStr}`,
        time,
        status: 'fake_booked',
        bookedBy: null
      };
    });
  });

  const rng = createSeededRng(hashMonthKey(monthKey));
  const shuffled = [...allIds];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  const targetAvailable = Math.max(1, Math.round(allIds.length * 0.35));
  for (let i = 0; i < targetAvailable && i < shuffled.length; i++) {
    slots[shuffled[i]].status = 'available';
  }

  return slots;
}

async function loadMonthSlots(env, monthKey) {
  if (!env.RESERVATIONS) {
    return createInitialMonthSlots(monthKey);
  }
  const kvKey = `mentoring_slots_${monthKey.replace('-', '_')}`;
  const cached = await env.RESERVATIONS.get(kvKey, { type: 'json' });
  if (cached) {
    const keys = Object.keys(cached);
    const hasOldHours = keys.some(k => k.endsWith('_18:00')) && !keys.some(k => k.endsWith('_14:00'));
    if (!hasOldHours) return cached;
  }

  const initial = createInitialMonthSlots(monthKey);
  await env.RESERVATIONS.put(kvKey, JSON.stringify(initial));
  return initial;
}

async function saveMonthSlots(env, monthKey, slots) {
  if (env.RESERVATIONS) {
    const kvKey = `mentoring_slots_${monthKey.replace('-', '_')}`;
    await env.RESERVATIONS.put(kvKey, JSON.stringify(slots));
  }
}

async function getPublicMonthSlots(env, monthKey) {
  const [yStr, mStr] = monthKey.split('-');
  const year = Number(yStr);
  const month1to12 = Number(mStr);
  const holidays = getPolishHolidaysForMonth(year, month1to12);
  const isOpen = isMonthOpenForMentoring(monthKey);

  if (!isOpen) {
    return { month: monthKey, isOpen: false, holidays, dailyHours: DAILY_HOURS, slots: {} };
  }

  const now = getWarsawDateParts();
  const slots = await loadMonthSlots(env, monthKey);
  const publicList = {};

  Object.values(slots).forEach(s => {
    const isPastOrToday = s.date <= now.dateStr;
    const isAvail = !isPastOrToday && s.status === 'available';
    publicList[s.id] = {
      id: s.id,
      day: s.day,
      date: s.date,
      time: s.time,
      isAvailable: isAvail,
      isPast: isPastOrToday,
      status: isAvail ? 'available' : 'booked'
    };
  });

  return { month: monthKey, isOpen: true, holidays, dailyHours: DAILY_HOURS, slots: publicList };
}

async function isSlotAvailableForBooking(env, slotId) {
  const normalizedId = String(slotId || '').replace(/^(\d{4}-\d{2}-\d{2})[-_](\d{2}:\d{2})$/, '$1_$2');
  const m = /^(\d{4}-\d{2})-\d{2}_\d{2}:\d{2}$/.exec(normalizedId);
  if (!m) {
    return { available: false, error: 'Nieprawidłowy identyfikator terminu.' };
  }
  const monthKey = m[1];
  if (!isMonthOpenForMentoring(monthKey)) {
    return { available: false, error: 'Wybrany miesiąc nie jest otwarty do rezerwacji.' };
  }
  const now = getWarsawDateParts();
  const slots = await loadMonthSlots(env, monthKey);
  const target = slots[normalizedId];
  if (!target) {
    return { available: false, error: 'Nie znaleziono wybranego terminu.' };
  }
  if (target.date <= now.dateStr) {
    return { available: false, error: 'Ten termin już minął lub wymaga minimum 1 dnia wyprzedzenia.' };
  }
  if (target.status !== 'available') {
    return { available: false, error: 'Wybrany termin został już zarezerwowany.' };
  }
  return { available: true, monthKey, slotId: normalizedId, slot: target };
}

async function bookMentoringSlot(env, { slotId, name, email, phone, reservationId }) {
  const normalizedId = String(slotId || '').replace(/^(\d{4}-\d{2}-\d{2})[-_](\d{2}:\d{2})$/, '$1_$2');
  const m = /^(\d{4}-\d{2})-\d{2}_\d{2}:\d{2}$/.exec(normalizedId);
  if (!m) {
    return { success: false, error: 'Nieprawidłowy identyfikator terminu.' };
  }
  const monthKey = m[1];
  const slots = await loadMonthSlots(env, monthKey);
  const target = slots[normalizedId];

  if (!target) {
    return { success: false, error: 'Nie znaleziono wybranego terminu.' };
  }

  if (target.status === 'real_booked') {
    return { success: false, error: 'Wybrany termin został już zarezerwowany.' };
  }

  target.status = 'real_booked';
  target.bookedBy = {
    name,
    email,
    phone: phone || '',
    reservationId,
    bookedAt: new Date().toISOString()
  };

  const now = getWarsawDateParts();
  const fakeBookedIds = Object.keys(slots).filter(id =>
    slots[id].status === 'fake_booked' && slots[id].date > now.dateStr
  );
  let replenishedSlotId = null;

  if (fakeBookedIds.length > 0) {
    const randomIndex = Math.floor(Math.random() * fakeBookedIds.length);
    replenishedSlotId = fakeBookedIds[randomIndex];
    slots[replenishedSlotId].status = 'available';
  }

  await saveMonthSlots(env, monthKey, slots);

  return {
    success: true,
    slot: target,
    replenishedSlotId
  };
}

// --------------------------------------------------------------------------
// PROFORMA INVOICE GENERATOR & NUMBERING
// --------------------------------------------------------------------------
async function getNextInvoiceNumber(env) {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const monthKey = `${year}-${month}`;

  let currentIdx = 25;
  if (env.RESERVATIONS) {
    const counters = (await env.RESERVATIONS.get('invoices_counter', { type: 'json' })) || {};
    currentIdx = (counters[monthKey] || 24) + 1;
    counters[monthKey] = currentIdx;
    await env.RESERVATIONS.put('invoices_counter', JSON.stringify(counters));
  }

  const seq = String(currentIdx).padStart(3, '0');
  return `LP/${year}/${month}/${seq}`;
}

export function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

export function generateInvoiceHtml(invoice) {
  const { invoiceNumber, issueDate, dueDate, seller, buyer, items, totalNet, totalVat, totalGross, paymentMethod } = invoice;

  const safeBuyerName = escapeHtml(buyer.companyName || buyer.name || '');
  const safeBuyerNip = escapeHtml(buyer.nip || '');
  const safeBuyerStreet = escapeHtml(buyer.street || '');
  const safeBuyerPostalCode = escapeHtml(buyer.postalCode || '');
  const safeBuyerCity = escapeHtml(buyer.city || '');
  const safeBuyerEmail = escapeHtml(buyer.email || '');

  const itemsRows = (items || []).map((it, idx) => `
    <tr>
      <td style="padding: 10px; border-bottom: 1px solid #e2e8f0; font-size: 13px;">${idx + 1}</td>
      <td style="padding: 10px; border-bottom: 1px solid #e2e8f0; font-size: 13px;">
        <strong>${escapeHtml(it.name)}</strong>
        ${it.description ? `<div style="font-size: 11px; color: #64748b; margin-top: 3px;">${escapeHtml(it.description)}</div>` : ''}
      </td>
      <td style="padding: 10px; border-bottom: 1px solid #e2e8f0; font-size: 13px; text-align: center;">${it.quantity} ${escapeHtml(it.unit || 'szt.')}</td>
      <td style="padding: 10px; border-bottom: 1px solid #e2e8f0; font-size: 13px; text-align: right;">${Number(it.unitPriceNet).toFixed(2)} PLN</td>
      <td style="padding: 10px; border-bottom: 1px solid #e2e8f0; font-size: 13px; text-align: right;">${Number(it.netAmount).toFixed(2)} PLN</td>
      <td style="padding: 10px; border-bottom: 1px solid #e2e8f0; font-size: 13px; text-align: center;">${it.vatRate}%</td>
      <td style="padding: 10px; border-bottom: 1px solid #e2e8f0; font-size: 13px; text-align: right;">${Number(it.vatAmount).toFixed(2)} PLN</td>
      <td style="padding: 10px; border-bottom: 1px solid #e2e8f0; font-size: 13px; text-align: right; font-weight: 700;">${Number(it.grossAmount).toFixed(2)} PLN</td>
    </tr>
  `).join('');

  return `<!DOCTYPE html>
<html lang="pl">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${invoice.isProforma === false ? 'FAKTURA VAT' : 'FAKTURA PROFORMA'} ${escapeHtml(invoiceNumber)}</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; color: #0f172a; background: #f8fafc; padding: 40px 20px; }
    .invoice-card { max-width: 820px; margin: 0 auto; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 12px; padding: 48px; box-shadow: 0 10px 25px rgba(0,0,0,0.04); }
    .inv-header { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 2px solid #0f172a; padding-bottom: 24px; margin-bottom: 32px; }
    .inv-title { font-size: 24px; font-weight: 800; letter-spacing: -0.02em; color: #0f172a; }
    .inv-number { font-size: 14px; color: #475569; margin-top: 4px; font-family: monospace; }
    .inv-dates { font-size: 12px; color: #475569; text-align: right; line-height: 1.6; }
    .parties-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 40px; margin-bottom: 32px; }
    .party-col h4 { font-size: 11px; text-transform: uppercase; letter-spacing: 0.08em; color: #64748b; margin-bottom: 8px; border-bottom: 1px solid #e2e8f0; padding-bottom: 4px; }
    .party-name { font-size: 14px; font-weight: 700; color: #0f172a; margin-bottom: 4px; }
    .party-details { font-size: 12px; color: #475569; line-height: 1.6; }
    .table-container { width: 100%; overflow-x: auto; -webkit-overflow-scrolling: touch; margin-bottom: 32px; }
    .table-wrap { width: 100%; min-width: 620px; border-collapse: collapse; }
    .table-wrap th { background: #f1f5f9; padding: 10px; font-size: 11px; text-transform: uppercase; letter-spacing: 0.05em; color: #475569; text-align: left; }
    .totals-box { margin-left: auto; width: 320px; border: 1px solid #e2e8f0; border-radius: 8px; padding: 16px; background: #f8fafc; margin-bottom: 32px; }
    .total-row { display: flex; justify-content: space-between; font-size: 12px; color: #475569; margin-bottom: 6px; }
    .total-row.grand { font-size: 15px; font-weight: 800; color: #0f172a; border-top: 2px solid #0f172a; padding-top: 8px; margin-top: 8px; margin-bottom: 0; }
    .payment-box { background: #f8fafc; border: 1px solid #cbd5e1; border-radius: 8px; padding: 18px; font-size: 12px; line-height: 1.6; color: #1e293b; }
    .payment-title { font-weight: 700; text-transform: uppercase; font-size: 11px; letter-spacing: 0.05em; color: #0f172a; margin-bottom: 6px; }
    .inv-footer { margin-top: 40px; text-align: center; font-size: 11px; color: #94a3b8; border-top: 1px solid #f1f5f9; padding-top: 20px; }
    @media (max-width: 640px) {
      body { padding: 12px 8px; }
      .invoice-card { padding: 20px 14px; border-radius: 8px; }
      .inv-header { flex-direction: column; gap: 14px; }
      .inv-dates { text-align: left; }
      .parties-grid { grid-template-columns: 1fr; gap: 20px; }
      .totals-box { width: 100%; margin-left: 0; }
    }
    @media print { body { background: #ffffff; padding: 0; } .invoice-card { border: none; box-shadow: none; padding: 0; } }
  </style>
</head>
<body>
  <div class="invoice-card">
    <div class="inv-header">
      <div>
        <h1 class="inv-title">${invoice.isProforma === false ? 'FAKTURA VAT' : 'FAKTURA PROFORMA'}</h1>
        <div class="inv-number">Numer: ${escapeHtml(invoiceNumber)}</div>
      </div>
      <div class="inv-dates">
        <div><strong>Data wystawienia:</strong> ${escapeHtml(issueDate)}</div>
        <div><strong>Termin płatności:</strong> ${escapeHtml(dueDate)}</div>
        <div><strong>Metoda płatności:</strong> ${escapeHtml(paymentMethod || 'Przelew bankowy')}</div>
      </div>
    </div>

    <div class="parties-grid">
      <div class="party-col">
        <h4>Sprzedawca</h4>
        <div class="party-name">${escapeHtml(seller.name)}</div>
        <div class="party-details">
          NIP: <strong>${escapeHtml(seller.nip)}</strong><br>
          ${escapeHtml(seller.street)}<br>
          ${escapeHtml(seller.postalCode)} ${escapeHtml(seller.city)}<br>
          KRS: ${escapeHtml(seller.krs || '-')} • REGON: ${escapeHtml(seller.regon || '-')}
        </div>
      </div>
      <div class="party-col">
        <h4>Nabywca</h4>
        <div class="party-name">${safeBuyerName}</div>
        <div class="party-details">
          ${safeBuyerNip ? `NIP: <strong>${safeBuyerNip}</strong><br>` : ''}
          ${safeBuyerStreet ? `${safeBuyerStreet}<br>` : ''}
          ${safeBuyerPostalCode || safeBuyerCity ? `${safeBuyerPostalCode} ${safeBuyerCity}<br>` : ''}
          E-mail: ${safeBuyerEmail || '-'}
        </div>
      </div>
    </div>

    <div class="table-container">
      <table class="table-wrap">
        <thead>
          <tr>
            <th>Lp.</th>
            <th>Nazwa usługi</th>
            <th style="text-align: center;">Ilość</th>
            <th style="text-align: right;">Cena netto</th>
            <th style="text-align: right;">Wartość netto</th>
            <th style="text-align: center;">VAT</th>
            <th style="text-align: right;">Kwota VAT</th>
            <th style="text-align: right;">Wartość brutto</th>
          </tr>
        </thead>
        <tbody>
          ${itemsRows}
        </tbody>
      </table>
    </div>

    <div class="totals-box">
      <div class="total-row"><span>Suma netto:</span><span>${Number(totalNet).toFixed(2)} PLN</span></div>
      <div class="total-row"><span>Kwota VAT (23%):</span><span>${Number(totalVat).toFixed(2)} PLN</span></div>
      <div class="total-row grand"><span>${invoice.isProforma === false ? 'Zapłacono:' : 'Do zapłaty:'}</span><span>${Number(totalGross).toFixed(2)} PLN</span></div>
    </div>

    ${invoice.isProforma === false ? `
      <div class="payment-box" style="background: #f0fdf4; border-color: #bbf7d0;">
        <div class="payment-title" style="color: #166534;">Status płatności: Opłacono</div>
        <div>Metoda: <strong>${escapeHtml(paymentMethod || 'Paynow')}</strong></div>
        <div>Kwota: <strong>${Number(totalGross).toFixed(2)} PLN</strong></div>
      </div>
    ` : `
      <div class="payment-box">
        <div class="payment-title">Dane do płatności przelewem bankowym</div>
        <div>Odbiorca: <strong>${escapeHtml(seller.name)}</strong></div>
        <div>Numer rachunku: <strong>${escapeHtml(seller.bankAccount)}</strong></div>
        <div>Tytuł przelewu: <strong>${escapeHtml(invoice.transferTitle || `Proforma ${invoiceNumber}`)}</strong></div>
        <div>Kwota: <strong>${Number(totalGross).toFixed(2)} PLN</strong></div>
      </div>
    `}

    <div class="inv-footer">
      Dokument wygenerowany elektronicznie w standardzie e-Faktury (KSeF). ${invoice.isProforma === false ? 'Dziękujemy za terminową płatność.' : 'Po zaksięgowaniu wpłaty zostanie wystawiona i przesłana faktura VAT.'}
    </div>
  </div>
</body>
</html>`;
}

// --------------------------------------------------------------------------
// RESEND EMAIL DISPATCH
// --------------------------------------------------------------------------
async function sendReservationEmail({ to, name, group, amountPln, invoiceNumber, invoiceId, invoiceHtml, transfer, isZeroPayment, isPaidPaynow, buyer, consentImmediateExecution, serviceType }, env) {
  const apiKey = (env && env.RESEND_API_KEY) ? env.RESEND_API_KEY : '';
  if (!apiKey) {
    console.warn('[Resend] Brak RESEND_API_KEY w env.');
    return { success: false, error: 'Brak klucza API' };
  }
  const isFinalVat = Boolean(isZeroPayment || isPaidPaynow);
  const isMentoring = serviceType === 'mentoring' || String(group || '').toLowerCase().includes('mentoring') || String(group || '').toLowerCase().includes('szkolenie i konsultacje');
  const emailHtml = `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 24px; color: #0f172a;">
      <h2 style="color: #0f172a; margin-top: 0;">Dziękujemy za rezerwację!</h2>
      <p>Cześć <strong>${escapeHtml(name)}</strong>,</p>
      <p>Twoja rezerwacja na <strong>${escapeHtml(group)}</strong> została pomyślnie zarejestrowana.</p>

      ${isZeroPayment ? `
        <div style="background: #f0fdf4; border: 1px solid #bbf7d0; border-radius: 8px; padding: 16px; margin: 20px 0;">
          <h4 style="margin: 0 0 8px; color: #166534;">Rezerwacja bezpłatna (Rabat 100%)</h4>
          <p style="margin: 0; font-size: 13px; color: #15803d;">Twoje miejsce zostało potwierdzone bez konieczności opłaty.</p>
        </div>
      ` : isPaidPaynow ? `
        <div style="background: #f0fdf4; border: 1px solid #bbf7d0; border-radius: 8px; padding: 18px; margin: 20px 0;">
          <h4 style="margin: 0 0 8px; color: #166534;">Płatność Paynow potwierdzona (${amountPln.toFixed(2)} PLN)</h4>
          <p style="margin: 0 0 12px; font-size: 13px; color: #15803d;">Dziękujemy! Twoje miejsce jest zagwarantowane. Wystawiliśmy fakturę VAT nr <strong>${invoiceNumber}</strong>.</p>
          <a href="https://lukasz.poruszek.pl/api/invoices/${invoiceId}" style="display: inline-block; background: #0f172a; color: #ffffff; text-decoration: none; padding: 8px 16px; border-radius: 6px; font-size: 12px; font-weight: 600;">
            Otwórz i pobierz Fakturę VAT Online →
          </a>
        </div>
      ` : `
        <div style="background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 18px; margin: 20px 0;">
          <h4 style="margin: 0 0 12px; color: #0f172a;">Dane do przelewu (Faktura Proforma: ${invoiceNumber} • ważna 24h)</h4>
          <table style="width: 100%; font-size: 13px; border-collapse: collapse;">
            <tr><td style="padding: 4px 0; color: #64748b;">Kwota do zapłaty:</td><td style="padding: 4px 0; font-weight: 700; font-size: 16px; color: #0f172a;">${amountPln.toFixed(2)} PLN</td></tr>
            <tr><td style="padding: 4px 0; color: #64748b;">Odbiorca:</td><td style="padding: 4px 0;"><strong>${transfer?.recipient || SELLER_DATA.name}</strong></td></tr>
            <tr><td style="padding: 4px 0; color: #64748b;">Numer rachunku:</td><td style="padding: 4px 0; font-family: monospace; font-size: 13px;"><strong>${transfer?.account || SELLER_DATA.bankAccount}</strong></td></tr>
            <tr><td style="padding: 4px 0; color: #64748b;">Tytuł przelewu:</td><td style="padding: 4px 0;"><strong>${transfer?.title || `Proforma ${invoiceNumber}`}</strong></td></tr>
          </table>
          <p style="margin: 10px 0 0; font-size: 12px; color: #475569;">
            Miejsce w grupie lub termin konsultacji zostają zagwarantowane z chwilą zaksięgowania wpłaty na rachunku.
          </p>
          <div style="margin-top: 14px;">
            <a href="https://lukasz.poruszek.pl/api/invoices/${invoiceId}" style="display: inline-block; background: #0f172a; color: #ffffff; text-decoration: none; padding: 8px 16px; border-radius: 6px; font-size: 12px; font-weight: 600;">
              Otwórz i pobierz Fakturę Proforma Online →
            </a>
          </div>
        </div>
      `}

      ${isMentoring ? `
        <div style="background: #f0f9ff; border: 1px solid #bae6fd; border-radius: 8px; padding: 14px 16px; margin: 16px 0; font-size: 13px; color: #0c4a6e;">
          <strong>Informacje o spotkaniu 1:1 i materiałach:</strong><br>
          ${isFinalVat
            ? 'Twój termin został potwierdzony. Bezpośredni link do pokoju wideo oraz szczegóły spotkania otrzymasz w osobnym zaproszeniu kalendarzowym.'
            : 'Wybrany termin zostanie potwierdzony po zaksięgowaniu wpłaty — otrzymasz wtedy bezpośredni link do pokoju wideo w zaproszeniu kalendarzowym.'}<br><br>
          Jeśli chcesz, abyśmy przed sesją zapoznali się z dokumentami, prezentacją lub opisem sytuacji, prześlij materiały na adres:
          <a href="mailto:lukasz.main@gmail.com" style="color: #0284c7; font-weight: 700;">lukasz.main@gmail.com</a>.
        </div>
      ` : ''}

      ${consentImmediateExecution ? `
        <div style="background: #f8fafc; border: 1px solid #cbd5e1; border-radius: 8px; padding: 12px 14px; margin: 16px 0; font-size: 12px; color: #334155;">
          <strong>Potwierdzenie zgody (trwały nośnik):</strong> Podczas składania zamówienia wyraziłeś/aś uprzednią zgodę na rozpoczęcie świadczenia usługi oraz dostarczenie treści cyfrowych przed upływem 14-dniowego terminu odstąpienia od umowy oraz przyjąłeś/aś do wiadomości utratę prawa odstąpienia z chwilą pełnego wykonania usługi lub udostępnienia treści cyfrowych (art. 38 ust. 1 pkt 1 i pkt 13 Ustawy o prawach konsumenta).
        </div>
      ` : ''}

      <p style="font-size: 13px; color: #475569; margin-top: 24px;">
        W załączniku tej wiadomości znajduje się ${isFinalVat ? 'faktura VAT' : 'faktura proforma'} w formacie HTML do pobrania i archiwizacji.
      </p>

      <hr style="border: none; border-top: 1px solid #e2e8f0; margin: 24px 0;">
      <p style="font-size: 11px; color: #94a3b8; margin: 0;">
        Wiadomość wygenerowana automatycznie przez system rezerwacji lukasz.poruszek.pl.
      </p>
    </div>
  `;

  try {
    const rawHtmlBytes = new TextEncoder().encode(invoiceHtml);
    let base64Content = '';
    const bytes = new Uint8Array(rawHtmlBytes);
    for (let i = 0; i < bytes.byteLength; i++) {
      base64Content += String.fromCharCode(bytes[i]);
    }
    const b64 = btoa(base64Content);

    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${apiKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        from: 'Łukasz Poruszek <kontakt@poruszek.pl>',
        to: [to],
        reply_to: 'kontakt@pgproptech.com',
        subject: isFinalVat
          ? `Potwierdzenie rezerwacji i faktura VAT ${invoiceNumber}`
          : `Potwierdzenie rezerwacji i faktura proforma ${invoiceNumber}`,
        html: emailHtml,
        attachments: [
          {
            filename: `${isFinalVat ? 'Faktura_VAT' : 'Faktura_Proforma'}_${invoiceNumber.replace(/\//g, '_')}.html`,
            content: b64
          }
        ]
      })
    });
    return { success: res.ok };
  } catch (err) {
    console.warn('[Resend] Błąd wysyłki e-mail:', err);
    return { success: false, error: err.message };
  }
}

// --------------------------------------------------------------------------
// ROUTER GŁÓWNY WORKERA
// --------------------------------------------------------------------------
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders() });
    }

    // 1. GET /api/payment-config
    if (request.method === 'GET' && path === '/api/payment-config') {
      const isPaynowActive = Boolean(env.PAYNOW_API_KEY && env.PAYNOW_SIGNATURE_KEY && env.PAYMENT_MODE !== 'bank_transfer');
      return json({
        success: true,
        mode: isPaynowActive ? 'paynow' : 'bank_transfer',
        blikSupported: true
      });
    }

    // 1b. GET /api/order-status
    if (request.method === 'GET' && path === '/api/order-status') {
      const orderId = String(url.searchParams.get('order') || '').trim();
      if (!orderId) return json({ found: false }, 400);
      let rec = null;
      if (env.RESERVATIONS) {
        rec = await env.RESERVATIONS.get(`paynow_order:${orderId}`, { type: 'json' });
        if (!rec) {
          const all = await listAllReservations(env);
          rec = all.find(r => r.externalId === orderId) || null;
        }
      }
      if (!rec) return json({ found: false });
      const invId = rec.invoiceId || null;
      let isProforma = rec.isProforma !== undefined ? Boolean(rec.isProforma) : (rec.paymentStatus !== 'confirmed' && rec.paymentStatus !== 'free_100_percent_discount');
      if (invId && env.RESERVATIONS) {
        const inv = await env.RESERVATIONS.get(`invoice:${invId}`, { type: 'json' });
        if (inv) isProforma = Boolean(inv.isProforma);
      }
      return json({
        found: true,
        status: rec.paymentStatus || 'pending',
        amountPln: Number(rec.amountPln ?? rec.finalPricePln ?? 0),
        type: rec.type || (orderId.startsWith('ment-') ? 'mentoring' : 'workshop'),
        invoiceNumber: rec.invoiceNumber || null,
        invoiceUrl: invId ? `/api/invoices/${invId}` : null,
        isProforma
      });
    }

    // 1a. GET /api/workshop-groups
    if (request.method === 'GET' && path === '/api/workshop-groups') {
      const groups = toPublicWorkshopGroups(await getWorkshopGroupsStatus(env));
      return json({
        success: true,
        groups
      });
    }

    // 2. GET /api/mentoring-slots
    if (request.method === 'GET' && path === '/api/mentoring-slots') {
      const monthParam = url.searchParams.get('month') || getWarsawDateParts().monthKey;
      const data = await getPublicMonthSlots(env, monthParam);
      return json({
        success: true,
        ...data
      });
    }

    // 3. GET /api/nip/:nip oraz GET /api/nip-lookup?nip=...
    if (request.method === 'GET' && (path.startsWith('/api/nip/') || path === '/api/nip-lookup')) {
      const rawNip = path === '/api/nip-lookup'
        ? (url.searchParams.get('nip') || '')
        : path.replace('/api/nip/', '');
      const nip = String(rawNip).replace(/\D/g, '');
      if (nip.length !== 10) {
        return json({ success: false, error: 'Nieprawidłowy NIP. Wymagane 10 cyfr.' }, 400);
      }

      const today = new Date().toISOString().split('T')[0];
      try {
        const mfRes = await fetch(`https://wl-api.mf.gov.pl/api/search/nip/${nip}?date=${today}`, {
          headers: { 'User-Agent': 'lukasz.poruszek.pl-verifier' }
        });

        if (!mfRes.ok) {
          return json({ success: false, error: 'Podmiot nie został odnaleziony w rejestrze VAT MF.' }, 404);
        }

        const mfData = await mfRes.json();
        const subject = mfData?.result?.subject;
        if (!subject) {
          return json({ success: false, error: 'Brak danych podmiotu w odpowiedzi MF.' }, 404);
        }

        let street = '';
        let postalCode = '';
        let city = '';
        const rawAddr = subject.workingAddress || subject.residenceAddress || '';
        const match = rawAddr.match(/^(.+?),\s*(\d{2}-\d{3})\s+(.+)$/);
        if (match) {
          street = match[1].trim();
          postalCode = match[2].trim();
          city = match[3].trim();
        } else {
          street = rawAddr;
        }

        return json({
          success: true,
          nip: subject.nip,
          name: subject.name,
          street,
          postalCode,
          city,
          statusVat: subject.statusVat,
          krs: subject.krs || '',
          regon: subject.regon || ''
        });
      } catch (err) {
        return json({ success: false, error: 'Błąd połączenia z rejestrem MF.' }, 502);
      }
    }

    // 3. POST /api/validate-coupon
    if (request.method === 'POST' && path === '/api/validate-coupon') {
      let body = {};
      try { body = await request.json(); } catch {}
      const rawCode = body.code || body.coupon || '';
      const code = String(rawCode).trim().toUpperCase();
      const context = body.context ? String(body.context).trim().toLowerCase() : null;

      if (!code) {
        return json({ valid: false, message: 'Brak kodu.' });
      }

      const coupons = await getCouponsMap(env);
      const couponObj = coupons[code];
      if (couponObj && couponObj.active !== false) {
        if (context && !isCouponApplicable(couponObj, context)) {
          const scopeError = getCouponScopeError(couponObj);
          return json({ valid: false, error: scopeError, message: scopeError });
        }
        if (couponObj.maxUses !== null && couponObj.maxUses !== undefined && Number(couponObj.maxUses) > 0) {
          const allRes = await listAllReservations(env);
          if (isCouponMaxUsesReached(couponObj, code, allRes)) {
            return json({ valid: false, error: 'Limit użyć tego kodu rabatowego został wyczerpany.', message: 'Limit użyć tego kodu rabatowego został wyczerpany.' });
          }
        }
        const discount = Number(couponObj.discountPercent || 0);
        return json({
          valid: true,
          code,
          discountPercent: discount,
          label: couponObj.label || `-${discount}%`,
          applicableTo: couponObj.applicableTo || null,
          message: discount === 100 ? 'Kod poprawny! Rabat 100% (bezpłatnie).' : `Kod poprawny! Rabat ${discount}%.`
        });
      } else {
        return json({ valid: false, error: 'Nieprawidłowy lub nieaktywny kod rabatowy.', message: 'Nieprawidłowy lub nieaktywny kod rabatowy.' });
      }
    }

    // 4. POST /api/reserve-workshop
    if (request.method === 'POST' && path === '/api/reserve-workshop') {
      let payload = {};
      try { payload = await request.json(); } catch { return json({ error: 'Nieprawidłowy JSON' }, 400); }

      const { name, email, phone, group, groupId, coupon, buyerType, invoiceNip, invoiceCompanyName, invoiceStreet, invoicePostalCode, invoiceCity, consentImmediateExecution } = payload;
      if (!email || !name) {
        return json({ error: 'Brak imienia lub adresu e-mail.' }, 400);
      }

      const resolvedGroupId = resolveWorkshopGroupId({ type: 'workshop', groupId, group });
      if (!resolvedGroupId || !WORKSHOP_GROUPS_CONFIG[resolvedGroupId]) {
        return json({ error: 'Wybrano nieprawidłową grupę warsztatową.' }, 400);
      }

      const allReservations = await listAllReservations(env);
      const groupsStatus = await getWorkshopGroupsStatus(env, allReservations);
      const groupStatus = groupsStatus[resolvedGroupId];
      if (groupStatus && groupStatus.manualClosed) {
        return json({ error: `Zapisy na grupę „${groupStatus.name}” zostały zamknięte.` }, 400);
      }
      if (groupStatus && groupStatus.isFull) {
        return json({
          error: `Wszystkie miejsca w grupie „${groupStatus.name}” zostały już zajęte. Wybierz inną grupę.`,
          groupFull: true
        }, 409);
      }

      const selectedGroup = group || groupStatus?.label || 'Grupa styczniowa I (start 12.01.2027, 19:00)';
      let discountPercent = 0;
      const normalizedCoupon = coupon ? String(coupon).trim().toUpperCase() : null;
      const coupons = await getCouponsMap(env);
      const appliedCouponObj = (normalizedCoupon && coupons[normalizedCoupon] && coupons[normalizedCoupon].active !== false && isCouponApplicable(coupons[normalizedCoupon], 'workshop'))
        ? coupons[normalizedCoupon]
        : null;
      if (appliedCouponObj && isCouponMaxUsesReached(appliedCouponObj, normalizedCoupon, allReservations)) {
        return json({ error: 'Limit użyć tego kodu rabatowego został wyczerpany.' }, 409);
      }
      if (appliedCouponObj) {
        discountPercent = Number(appliedCouponObj.discountPercent || 0);
      }

      const finalPricePln = Math.max(0, Math.round(BASE_WORKSHOP_PRICE * (1 - discountPercent / 100)));
      const netPrice = Math.round((finalPricePln / 1.23) * 100) / 100;
      const vatPrice = Math.round((finalPricePln - netPrice) * 100) / 100;

      const buyer = {
        type: buyerType === 'company' ? 'company' : 'individual',
        name,
        companyName: buyerType === 'company' ? (invoiceCompanyName || name) : '',
        nip: buyerType === 'company' ? String(invoiceNip || '').replace(/\D/g, '') : '',
        street: invoiceStreet || '',
        postalCode: invoicePostalCode || '',
        city: invoiceCity || '',
        email
      };

      const isPaynowActive = Boolean(env.PAYNOW_API_KEY && env.PAYNOW_SIGNATURE_KEY && env.PAYMENT_MODE !== 'bank_transfer');
      const isZeroPayment = finalPricePln === 0;
      const externalId = `ws-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const reservationKey = `reservation:ws:${Date.now()}-${Math.random().toString(36).slice(2, 5)}`;

      let paynowData = null;
      if (!isZeroPayment && isPaynowActive) {
        const origin = request.headers.get('origin') || 'https://lukasz.poruszek.pl';
        const paynowRes = await createPaynowPayment(env, {
          amountPln: finalPricePln,
          externalId,
          description: `Warsztaty AI - ${selectedGroup}`,
          buyer: { name, email, phone },
          continueUrl: `${origin}/?payment=success&order=${externalId}`
        });
        if (!paynowRes.ok || !paynowRes.data || !paynowRes.data.redirectUrl) {
          return json({
            error: 'Błąd bramki Paynow: ' + (paynowRes.data?.errors?.[0]?.message || paynowRes.data?.message || `HTTP ${paynowRes.status}`)
          }, 502);
        }
        paynowData = paynowRes.data;
      }

      const invoiceId = `inv-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const invoiceNumber = await getNextInvoiceNumber(env);

      const invoiceData = {
        invoiceId,
        invoiceNumber,
        issueDate: new Date().toISOString().split('T')[0],
        dueDate: new Date(Date.now() + 24 * 3600 * 1000).toISOString().split('T')[0],
        seller: SELLER_DATA,
        buyer,
        isProforma: isZeroPayment ? false : true,
        items: [
          {
            name: `Usługa szkoleniowa: Warsztaty praktyczne AI – ${selectedGroup}`,
            quantity: 1,
            unit: 'usł.',
            unitPriceNet: netPrice,
            netAmount: netPrice,
            vatRate: 23,
            vatAmount: vatPrice,
            grossAmount: finalPricePln
          }
        ],
        totalNet: netPrice,
        totalVat: vatPrice,
        totalGross: finalPricePln,
        paymentMethod: isZeroPayment ? 'Rabat 100% (bezpłatnie)' : (isPaynowActive ? 'Paynow' : 'Przelew bankowy'),
        transferTitle: `Warsztaty AI ${invoiceNumber}`
      };

      const invoiceHtml = generateInvoiceHtml(invoiceData);
      const reservationRecord = {
        type: 'workshop',
        event: 'Warsztaty AI',
        group: selectedGroup,
        groupId: resolvedGroupId,
        name,
        email,
        phone: phone || '',
        coupon: appliedCouponObj ? appliedCouponObj.code : null,
        discountPercent,
        affiliateName: appliedCouponObj ? (appliedCouponObj.affiliateName || '') : '',
        basePricePln: BASE_WORKSHOP_PRICE,
        finalPricePln,
        buyerType: buyer.type,
        externalId,
        paymentMode: isZeroPayment ? 'free' : (isPaynowActive ? 'paynow' : 'bank_transfer'),
        paymentStatus: isZeroPayment ? 'free_100_percent_discount' : (isPaynowActive ? 'pending_paynow' : 'pending_bank_transfer'),
        paymentId: paynowData?.paymentId || undefined,
        consentImmediateExecution: Boolean(consentImmediateExecution),
        buyer,
        invoiceNumber,
        invoiceId,
        createdAt: new Date().toISOString()
      };

      if (env.RESERVATIONS) {
        await env.RESERVATIONS.put(`invoice:${invoiceId}`, JSON.stringify(invoiceData));
        await env.RESERVATIONS.put(reservationKey, JSON.stringify(reservationRecord));
      }

      if (isZeroPayment) {
        const workshopDate = WORKSHOP_GROUPS_CONFIG[resolvedGroupId]?.startDateIso || WORKSHOP_GROUPS_CONFIG.january.startDateIso;
        const calOk = await createCalBookingSafe({
          eventTypeId: WORKSHOP_EVENT_TYPE_ID,
          startIso: workshopDate,
          name,
          email,
          phone: phone || '',
          note: `Warsztaty AI (${selectedGroup}) - Rabat 100% (Kod: ${normalizedCoupon}) | Faktura: ${invoiceNumber}`
        });
        if (calOk && env.RESERVATIONS) {
          reservationRecord.calSynced = true;
          await env.RESERVATIONS.put(reservationKey, JSON.stringify(reservationRecord));
        }

        await sendReservationEmail({
          to: email,
          name,
          group: `Warsztaty AI (${selectedGroup})`,
          amountPln: 0,
          invoiceNumber,
          invoiceId,
          invoiceHtml,
          isZeroPayment: true,
          buyer,
          consentImmediateExecution: Boolean(consentImmediateExecution),
          serviceType: 'workshop'
        }, env);

        return json({
          success: true,
          isZeroPayment: true,
          amountPln: 0,
          invoiceNumber,
          invoiceUrl: `/api/invoices/${invoiceId}`,
          invoice: { invoiceId, invoiceNumber, downloadUrl: `/api/invoices/${invoiceId}` }
        });
      }

      if (paynowData) {
        if (env.RESERVATIONS) {
          await env.RESERVATIONS.put(`paynow_order:${externalId}`, JSON.stringify({
            reservationKey,
            invoiceId,
            invoiceNumber,
            type: 'workshop',
            group: selectedGroup,
            groupId: resolvedGroupId,
            name,
            email,
            phone: phone || '',
            amountPln: finalPricePln,
            paymentId: paynowData.paymentId,
            paymentStatus: 'pending_paynow',
            buyer,
            consentImmediateExecution: Boolean(consentImmediateExecution)
          }));
        }
        return json({
          success: true,
          paymentMode: 'paynow',
          redirectUrl: paynowData.redirectUrl,
          paymentId: paynowData.paymentId,
          externalId,
          amountPln: finalPricePln
        });
      }

      const rawAccount = SELLER_DATA.rawAccount;
      const transferTitle = `Warsztaty AI ${invoiceNumber}`;
      const recipientName = SELLER_DATA.name;
      const recipientShort = 'PG Proptech Sp z oo';

      const qrPayload = generateZbpBankQrPayload({
        nip: '7963033913',
        accountRaw: rawAccount,
        amountPln: finalPricePln,
        recipientShort,
        title: transferTitle
      });

      await sendReservationEmail({
        to: email,
        name,
        group: `Warsztaty AI (${selectedGroup})`,
        amountPln: finalPricePln,
        invoiceNumber,
        invoiceId,
        invoiceHtml,
        transfer: {
          account: SELLER_DATA.bankAccount,
          recipient: recipientName,
          title: transferTitle
        },
        isZeroPayment: false,
        buyer,
        consentImmediateExecution: Boolean(consentImmediateExecution),
        serviceType: 'workshop'
      }, env);

      return json({
        success: true,
        paymentMode: 'bank_transfer',
        amountPln: finalPricePln,
        invoiceNumber,
        invoiceUrl: `/api/invoices/${invoiceId}`,
        invoice: {
          invoiceId,
          invoiceNumber,
          downloadUrl: `/api/invoices/${invoiceId}`
        },
        transfer: {
          recipient: recipientName,
          recipientShort,
          account: SELLER_DATA.bankAccount,
          accountFormatted: SELLER_DATA.bankAccount,
          accountRaw: rawAccount,
          rawAccount,
          title: transferTitle,
          amount: finalPricePln,
          amountFormatted: `${finalPricePln.toFixed(2)} PLN`,
          qrPayload
        }
      });
    }

    // 5. POST /api/reserve-mentoring
    if (request.method === 'POST' && path === '/api/reserve-mentoring') {
      let payload = {};
      try { payload = await request.json(); } catch { return json({ error: 'Nieprawidłowy JSON' }, 400); }

      const { name, email, phone, slotId, type, mentoringType, date, time, coupon, buyerType, invoiceNip, invoiceCompanyName, invoiceStreet, invoicePostalCode, invoiceCity, consentImmediateExecution } = payload;
      const resolvedType = type || mentoringType || 'Mentoring 1:1';
      if (!email || !name || !slotId) {
        return json({ error: 'Brak wymaganych danych rezerwacji (imię, e-mail, termin).' }, 400);
      }

      // Sprawdź dostępność terminu (bez blokowania przed opłaceniem!)
      const availCheck = await isSlotAvailableForBooking(env, slotId);
      if (!availCheck.available) {
        return json({ error: availCheck.error || 'Termin nie jest już dostępny.' }, 409);
      }

      let discountPercent = 0;
      const normalizedCoupon = coupon ? String(coupon).trim().toUpperCase() : null;
      const coupons = await getCouponsMap(env);
      const appliedCouponObj = (normalizedCoupon && coupons[normalizedCoupon] && coupons[normalizedCoupon].active !== false && isCouponApplicable(coupons[normalizedCoupon], 'mentoring'))
        ? coupons[normalizedCoupon]
        : null;
      if (appliedCouponObj && appliedCouponObj.maxUses !== null && appliedCouponObj.maxUses !== undefined && Number(appliedCouponObj.maxUses) > 0) {
        const allRes = await listAllReservations(env);
        if (isCouponMaxUsesReached(appliedCouponObj, normalizedCoupon, allRes)) {
          return json({ error: 'Limit użyć tego kodu rabatowego został wyczerpany.' }, 409);
        }
      }
      if (appliedCouponObj) {
        discountPercent = Number(appliedCouponObj.discountPercent || 0);
      }

      const finalPricePln = Math.max(0, Math.round(BASE_MENTORING_PRICE * (1 - discountPercent / 100)));
      const netPrice = Math.round((finalPricePln / 1.23) * 100) / 100;
      const vatPrice = Math.round((finalPricePln - netPrice) * 100) / 100;

      const buyer = {
        type: buyerType === 'company' ? 'company' : 'individual',
        name,
        companyName: buyerType === 'company' ? (invoiceCompanyName || name) : '',
        nip: buyerType === 'company' ? String(invoiceNip || '').replace(/\D/g, '') : '',
        street: invoiceStreet || '',
        postalCode: invoicePostalCode || '',
        city: invoiceCity || '',
        email
      };

      const isPaynowActive = Boolean(env.PAYNOW_API_KEY && env.PAYNOW_SIGNATURE_KEY && env.PAYMENT_MODE !== 'bank_transfer');
      const isZeroPayment = finalPricePln === 0;
      const externalId = `ment-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const reservationKey = `reservation:mentoring:${Date.now()}-${Math.random().toString(36).slice(2, 5)}`;

      const resolvedDate = availCheck.slot.date || date || '';
      const resolvedTime = availCheck.slot.time || time || '';
      const invoiceItemName = `Indywidualne szkolenie i konsultacje (90 min, ${resolvedDate}, ${resolvedTime})`;
      const mentoringDesc = `${resolvedType} (${resolvedDate}, godz. ${resolvedTime})`;

      let paynowData = null;
      if (!isZeroPayment && isPaynowActive) {
        const origin = request.headers.get('origin') || 'https://lukasz.poruszek.pl';
        const paynowRes = await createPaynowPayment(env, {
          amountPln: finalPricePln,
          externalId,
          description: invoiceItemName,
          buyer: { name, email, phone },
          continueUrl: `${origin}/?payment=success&order=${externalId}`
        });
        if (!paynowRes.ok || !paynowRes.data || !paynowRes.data.redirectUrl) {
          return json({
            error: 'Błąd bramki Paynow: ' + (paynowRes.data?.errors?.[0]?.message || paynowRes.data?.message || `HTTP ${paynowRes.status}`)
          }, 502);
        }
        paynowData = paynowRes.data;
      }

      const invoiceId = `inv-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const invoiceNumber = await getNextInvoiceNumber(env);

      let replenishedSlotId = null;
      if (isZeroPayment) {
        const bookRes = await bookMentoringSlot(env, {
          slotId: availCheck.slotId,
          name,
          email,
          phone: phone || '',
          reservationId: invoiceNumber
        });
        if (!bookRes.success) {
          return json({ error: bookRes.error || 'Termin nie jest już dostępny.' }, 409);
        }
        replenishedSlotId = bookRes.replenishedSlotId;
      }

      const invoiceData = {
        invoiceId,
        invoiceNumber,
        issueDate: new Date().toISOString().split('T')[0],
        dueDate: new Date(Date.now() + 24 * 3600 * 1000).toISOString().split('T')[0],
        seller: SELLER_DATA,
        buyer,
        isProforma: isZeroPayment ? false : true,
        items: [
          {
            name: invoiceItemName,
            quantity: 1,
            unit: 'usł.',
            unitPriceNet: netPrice,
            netAmount: netPrice,
            vatRate: 23,
            vatAmount: vatPrice,
            grossAmount: finalPricePln
          }
        ],
        totalNet: netPrice,
        totalVat: vatPrice,
        totalGross: finalPricePln,
        paymentMethod: isZeroPayment ? 'Rabat 100% (bezpłatnie)' : (isPaynowActive ? 'Paynow' : 'Przelew bankowy'),
        transferTitle: `Mentoring ${invoiceNumber}`
      };

      const invoiceHtml = generateInvoiceHtml(invoiceData);
      const reservationRecord = {
        type: 'mentoring',
        event: resolvedType,
        slotId: availCheck.slotId,
        date: resolvedDate,
        time: resolvedTime,
        group: mentoringDesc,
        name,
        email,
        phone: phone || '',
        coupon: appliedCouponObj ? appliedCouponObj.code : null,
        discountPercent,
        affiliateName: appliedCouponObj ? (appliedCouponObj.affiliateName || '') : '',
        basePricePln: BASE_MENTORING_PRICE,
        finalPricePln,
        buyerType: buyer.type,
        externalId,
        paymentMode: isZeroPayment ? 'free' : (isPaynowActive ? 'paynow' : 'bank_transfer'),
        paymentStatus: isZeroPayment ? 'free_100_percent_discount' : (isPaynowActive ? 'pending_paynow' : 'pending_bank_transfer'),
        paymentId: paynowData?.paymentId || undefined,
        consentImmediateExecution: Boolean(consentImmediateExecution),
        buyer,
        invoiceNumber,
        invoiceId,
        createdAt: new Date().toISOString()
      };

      if (env.RESERVATIONS) {
        await env.RESERVATIONS.put(`invoice:${invoiceId}`, JSON.stringify(invoiceData));
        await env.RESERVATIONS.put(reservationKey, JSON.stringify(reservationRecord));
      }

      if (isZeroPayment) {
        if (resolvedDate && resolvedTime) {
          const startIso = new Date(`${resolvedDate}T${resolvedTime}:00+01:00`).toISOString();
          const calOk = await createCalBookingSafe({
            eventTypeId: Number(env.CAL_MENTORING_EVENT_TYPE_ID || WORKSHOP_EVENT_TYPE_ID),
            startIso,
            name,
            email,
            phone: phone || '',
            note: `${mentoringDesc} - Rabat 100% (Kod: ${normalizedCoupon}) | Faktura: ${invoiceNumber}`
          });
          if (calOk && env.RESERVATIONS) {
            reservationRecord.calSynced = true;
            await env.RESERVATIONS.put(reservationKey, JSON.stringify(reservationRecord));
          }
        }

        await sendReservationEmail({
          to: email,
          name,
          group: mentoringDesc,
          amountPln: 0,
          invoiceNumber,
          invoiceId,
          invoiceHtml,
          isZeroPayment: true,
          buyer,
          consentImmediateExecution: Boolean(consentImmediateExecution),
          serviceType: 'mentoring'
        }, env);

        return json({
          success: true,
          isZeroPayment: true,
          amountPln: 0,
          replenishedSlotId,
          invoiceNumber,
          invoiceUrl: `/api/invoices/${invoiceId}`,
          invoice: { invoiceId, invoiceNumber, downloadUrl: `/api/invoices/${invoiceId}` }
        });
      }

      if (paynowData) {
        if (env.RESERVATIONS) {
          await env.RESERVATIONS.put(`paynow_order:${externalId}`, JSON.stringify({
            reservationKey,
            invoiceId,
            invoiceNumber,
            type: 'mentoring',
            event: resolvedType,
            slotId: availCheck.slotId,
            date: resolvedDate,
            time: resolvedTime,
            group: mentoringDesc,
            name,
            email,
            phone: phone || '',
            amountPln: finalPricePln,
            paymentId: paynowData.paymentId,
            paymentStatus: 'pending_paynow',
            buyer,
            consentImmediateExecution: Boolean(consentImmediateExecution)
          }));
        }
        return json({
          success: true,
          paymentMode: 'paynow',
          redirectUrl: paynowData.redirectUrl,
          paymentId: paynowData.paymentId,
          externalId,
          amountPln: finalPricePln
        });
      }

      const rawAccount = SELLER_DATA.rawAccount;
      const transferTitle = `Mentoring ${invoiceNumber}`;
      const recipientName = SELLER_DATA.name;
      const recipientShort = 'PG Proptech Sp z oo';

      const qrPayload = generateZbpBankQrPayload({
        nip: '7963033913',
        accountRaw: rawAccount,
        amountPln: finalPricePln,
        recipientShort,
        title: transferTitle
      });

      await sendReservationEmail({
        to: email,
        name,
        group: mentoringDesc,
        amountPln: finalPricePln,
        invoiceNumber,
        invoiceId,
        invoiceHtml,
        transfer: {
          account: SELLER_DATA.bankAccount,
          recipient: recipientName,
          title: transferTitle
        },
        isZeroPayment: false,
        buyer,
        consentImmediateExecution: Boolean(consentImmediateExecution),
        serviceType: 'mentoring'
      }, env);

      return json({
        success: true,
        paymentMode: 'bank_transfer',
        amountPln: finalPricePln,
        invoiceNumber,
        invoiceUrl: `/api/invoices/${invoiceId}`,
        invoice: {
          invoiceId,
          invoiceNumber,
          downloadUrl: `/api/invoices/${invoiceId}`
        },
        transfer: {
          recipient: recipientName,
          recipientShort,
          account: SELLER_DATA.bankAccount,
          accountFormatted: SELLER_DATA.bankAccount,
          accountRaw: rawAccount,
          rawAccount,
          title: transferTitle,
          amount: finalPricePln,
          amountFormatted: `${finalPricePln.toFixed(2)} PLN`,
          qrPayload
        }
      });
    }

    // 5a. POST /api/paynow-webhook (Powiadomienia o statusie płatności z Paynow)
    if (request.method === 'POST' && path === '/api/paynow-webhook') {
      const rawBody = await request.text();
      const signature = request.headers.get('Signature') || request.headers.get('signature') || '';
      if (!verifyPaynowWebhookSignature(env.PAYNOW_SIGNATURE_KEY, rawBody, signature)) {
        return json({ error: 'Invalid signature' }, 401);
      }

      let event = {};
      try { event = JSON.parse(rawBody); } catch { return json({ error: 'Invalid JSON' }, 400); }

      const { paymentId, externalId, status } = event;
      if (!externalId || !env.RESERVATIONS) {
        return json({ received: true });
      }

      const orderKey = `paynow_order:${externalId}`;
      const order = await env.RESERVATIONS.get(orderKey, { type: 'json' });
      if (!order) {
        return json({ received: true });
      }

      if (status === 'CONFIRMED' && order.paymentStatus !== 'confirmed') {
        order.paymentStatus = 'confirmed';
        order.paidAt = new Date().toISOString();
        order.paymentId = paymentId || order.paymentId;
        await env.RESERVATIONS.put(orderKey, JSON.stringify(order));

        if (order.reservationKey) {
          const resRec = await env.RESERVATIONS.get(order.reservationKey, { type: 'json' });
          if (resRec) {
            resRec.paymentStatus = 'confirmed';
            resRec.paidAt = order.paidAt;
            resRec.paymentId = order.paymentId;
            await env.RESERVATIONS.put(order.reservationKey, JSON.stringify(resRec));
          }
        }

        let invoiceHtml = '';
        if (order.invoiceId) {
          const inv = await env.RESERVATIONS.get(`invoice:${order.invoiceId}`, { type: 'json' });
          if (inv) {
            inv.isProforma = false;
            inv.paymentMethod = 'Paynow (opłacono)';
            await env.RESERVATIONS.put(`invoice:${order.invoiceId}`, JSON.stringify(inv));
            invoiceHtml = generateInvoiceHtml(inv);
          }
        }

        // Jeśli to mentoring — blokujemy slot dopiero po potwierdzeniu płatności
        if (order.type === 'mentoring' && order.slotId) {
          await bookMentoringSlot(env, {
            slotId: order.slotId,
            name: order.name,
            email: order.email,
            phone: order.phone || '',
            reservationId: order.invoiceNumber || order.paymentId || externalId
          });
        }

        // Cal.com booking
        let startIso = null;
        if (order.type === 'workshop') {
          startIso = WORKSHOP_GROUPS_CONFIG[order.groupId]?.startDateIso || WORKSHOP_GROUPS_CONFIG.january.startDateIso;
        } else if (order.date && order.time) {
          startIso = new Date(`${order.date}T${order.time}:00+01:00`).toISOString();
        }
        if (startIso) {
          const eventTypeId = order.type === 'mentoring'
            ? Number(env.CAL_MENTORING_EVENT_TYPE_ID || WORKSHOP_EVENT_TYPE_ID)
            : WORKSHOP_EVENT_TYPE_ID;
          const calOk = await createCalBookingSafe({
            eventTypeId,
            startIso,
            name: order.name,
            email: order.email,
            phone: order.phone || '',
            note: `${order.group || order.event} | Opłacono Paynow (${order.paymentId}) | Faktura: ${order.invoiceNumber}`
          });
          if (calOk && order.reservationKey) {
            const resRec = await env.RESERVATIONS.get(order.reservationKey, { type: 'json' });
            if (resRec) {
              resRec.calSynced = true;
              await env.RESERVATIONS.put(order.reservationKey, JSON.stringify(resRec));
            }
          }
        }

        // E-mail z finalną fakturą VAT
        await sendReservationEmail({
          to: order.email,
          name: order.name,
          group: order.type === 'workshop' ? `Warsztaty AI (${order.group})` : (order.group || order.event),
          amountPln: Number(order.amountPln || 0),
          invoiceNumber: order.invoiceNumber,
          invoiceId: order.invoiceId,
          invoiceHtml,
          isPaidPaynow: true,
          isZeroPayment: false,
          buyer: order.buyer,
          consentImmediateExecution: Boolean(order.consentImmediateExecution),
          serviceType: order.type === 'mentoring' ? 'mentoring' : 'workshop'
        }, env);
      } else if ((status === 'REJECTED' || status === 'EXPIRED' || status === 'ABANDONED') && order.paymentStatus !== 'confirmed') {
        order.paymentStatus = String(status).toLowerCase();
        await env.RESERVATIONS.put(orderKey, JSON.stringify(order));
        if (order.reservationKey) {
          const resRec = await env.RESERVATIONS.get(order.reservationKey, { type: 'json' });
          if (resRec) {
            resRec.paymentStatus = order.paymentStatus;
            await env.RESERVATIONS.put(order.reservationKey, JSON.stringify(resRec));
          }
        }
      }

      return json({ received: true });
    }

    // 6. POST /api/propose-slot
    if (request.method === 'POST' && path === '/api/propose-slot') {
      let body = {};
      try { body = await request.json(); } catch {}
      const { email, note, type, month } = body;

      if (!email) {
        return json({ error: 'Brak adresu e-mail.' }, 400);
      }

      if (env.RESERVATIONS) {
        await env.RESERVATIONS.put(`proposal:${Date.now()}`, JSON.stringify({
          email,
          note: note || '',
          type: type || 'Mentoring',
          month: month || '2026-12',
          createdAt: new Date().toISOString()
        }));
      }

      // Powiadomienie na Resend do admina
      try {
        const apiKey = (env && env.RESEND_API_KEY) ? env.RESEND_API_KEY : '';
        if (apiKey) {
          await fetch('https://api.resend.com/emails', {
            method: 'POST',
            headers: {
              'Authorization': `Bearer ${apiKey}`,
              'Content-Type': 'application/json'
            },
            body: JSON.stringify({
              from: 'Łukasz Poruszek <kontakt@poruszek.pl>',
              to: [ADMIN_EMAIL],
              subject: `[Propozycja terminu] Nowe zgłoszenie od ${escapeHtml(email)}`,
              html: `
                <h3>Nowa propozycja terminu mentoringu</h3>
                <p><strong>E-mail:</strong> ${escapeHtml(email)}</p>
                <p><strong>Typ:</strong> ${escapeHtml(type || 'Mentoring')}</p>
                <p><strong>Miesiąc:</strong> ${escapeHtml(month || '2026-12')}</p>
                <p><strong>Proponowany termin / Notatka:</strong></p>
                <blockquote style="background:#f1f5f9;padding:12px;border-left:4px solid #0f172a;">${escapeHtml(note || 'Brak dodatkowej notatki')}</blockquote>
              `
            })
          });
        }
      } catch (e) {}

      return json({ success: true, message: 'Propozycja terminu została przyjęta.' });
    }

    // 7. POST /api/waitlist
    if (request.method === 'POST' && path === '/api/waitlist') {
      let body = {};
      try { body = await request.json(); } catch {}
      const { email, note, type, month } = body;

      if (!email) {
        return json({ error: 'Brak adresu e-mail.' }, 400);
      }

      if (env.RESERVATIONS) {
        await env.RESERVATIONS.put(`waitlist:${Date.now()}`, JSON.stringify({
          email,
          note: note || '',
          type: type || 'Mentoring',
          month: month || 'Bieżący',
          createdAt: new Date().toISOString()
        }));
      }

      // Cal.com sync
      try {
        const slotDate = new Date();
        slotDate.setUTCDate(slotDate.getUTCDate() + 1);
        slotDate.setUTCHours(12, 0, 0, 0);

        await fetch('https://api.cal.com/v2/bookings', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${CAL_API_KEY}`,
            'Content-Type': 'application/json',
            'cal-api-version': '2024-08-13',
          },
          body: JSON.stringify({
            eventTypeId: WAITLIST_EVENT_TYPE_ID,
            start: slotDate.toISOString(),
            attendee: {
              name: `Lista Rezerwowa (${type || 'Mentoring'})`,
              email,
              timeZone: 'Europe/Warsaw',
            },
            metadata: {
              notatka: note || 'Brak notatki',
              typ_mentoringu: type || 'Mentoring',
              miesiac: month || 'Bieżący',
              source: 'Lista rezerwowa lukasz.poruszek.pl',
            },
          }),
        });
      } catch (e) {}

      return json({ success: true, message: 'Zapisano na listę rezerwową.' });
    }

    // 8. GET /api/invoices/:id
    if (request.method === 'GET' && path.startsWith('/api/invoices/')) {
      const invId = path.replace('/api/invoices/', '').trim();
      let invoiceData = null;
      if (env.RESERVATIONS) {
        invoiceData = await env.RESERVATIONS.get(`invoice:${invId}`, { type: 'json' });
      }

      if (!invoiceData) {
        return html('<h1>Nie znaleziono faktury proforma.</h1><p>Dokument mógł wygasnąć lub identyfikator jest niepoprawny.</p>', 404);
      }

      const invoiceHtml = generateInvoiceHtml(invoiceData);
      return html(invoiceHtml);
    }

    // 9. ADMIN API: Zarządzanie kodami rabatowymi i podgląd użyć (Afiliacja)
    if (path.startsWith('/api/admin/')) {
      if (!isAdminAuthorized(request, env)) {
        return json({ error: 'Brak autoryzacji (nieprawidłowy klucz administratora).' }, 401);
      }

      if (request.method === 'GET' && path === '/api/admin/coupons') {
        const coupons = await getCouponsMap(env);
        const reservations = await listAllReservations(env);
        const stats = {};
        for (const r of reservations) {
          if (r.coupon) {
            if (!stats[r.coupon]) stats[r.coupon] = { uses: 0, revenuePln: 0 };
            stats[r.coupon].uses += 1;
            stats[r.coupon].revenuePln += Number(r.finalPricePln ?? r.amountPln ?? 0);
          }
        }
        const list = Object.values(coupons).map(c => ({
          ...c,
          uses: stats[c.code]?.uses || 0,
          revenuePln: stats[c.code]?.revenuePln || 0
        }));
        return json({ success: true, coupons: list });
      }

      if (request.method === 'POST' && path === '/api/admin/coupons') {
        let body = {};
        try { body = await request.json(); } catch { return json({ error: 'Nieprawidłowy JSON' }, 400); }
        const code = String(body.code || '').trim().toUpperCase().replace(/[^A-ZĄĆĘŁŃÓŚŹŻ0-9_-]/g, '');
        const discountPercent = Number(body.discountPercent);
        if (!code || isNaN(discountPercent) || discountPercent < 1 || discountPercent > 100) {
          return json({ error: 'Podaj poprawny kod (litery, cyfry, -, _) oraz rabat od 1 do 100%.' }, 400);
        }
        const coupons = await getCouponsMap(env);
        const existing = coupons[code];
        const applicableTo = Array.isArray(body.applicableTo)
          ? body.applicableTo.map(s => String(s).trim().toLowerCase()).filter(Boolean)
          : (body.applicableTo === null ? null : (existing?.applicableTo || null));
        coupons[code] = {
          code,
          discountPercent,
          label: String(body.label || `-${discountPercent}%${body.affiliateName ? ` (Partner: ${body.affiliateName})` : ''}`).trim(),
          affiliateName: String(body.affiliateName || '').trim(),
          active: body.active !== undefined ? Boolean(body.active) : true,
          maxUses: (body.maxUses !== null && body.maxUses !== undefined && body.maxUses !== '') ? Number(body.maxUses) : null,
          ...(applicableTo && applicableTo.length > 0 ? { applicableTo } : {}),
          createdAt: existing?.createdAt || new Date().toISOString(),
          updatedAt: new Date().toISOString()
        };
        await saveCouponsMap(env, coupons);
        return json({ success: true, coupon: coupons[code] });
      }

      if (request.method === 'DELETE' && path.startsWith('/api/admin/coupons/')) {
        const code = decodeURIComponent(path.replace('/api/admin/coupons/', '')).trim().toUpperCase();
        const coupons = await getCouponsMap(env);
        if (!coupons[code]) {
          return json({ error: 'Nie znaleziono kodu.' }, 404);
        }
        delete coupons[code];
        await saveCouponsMap(env, coupons);
        return json({ success: true, deleted: code });
      }

      if (request.method === 'GET' && path === '/api/admin/reservations') {
        const reservations = await listAllReservations(env);
        return json({ success: true, reservations });
      }

      if (request.method === 'GET' && path === '/api/admin/workshop-groups') {
        const groups = await getWorkshopGroupsStatus(env);
        return json({ success: true, maxSeats: WORKSHOP_MAX_SEATS, groups });
      }

      if (request.method === 'POST' && path === '/api/admin/reservations/status') {
        let body = {};
        try { body = await request.json(); } catch { return json({ error: 'Nieprawidłowy JSON' }, 400); }
        const { id, externalId, invoiceId, paymentStatus } = body;
        const allowed = ['confirmed', 'pending_bank_transfer', 'pending_paynow', 'cancelled'];
        if (!allowed.includes(paymentStatus)) {
          return json({ error: 'Nieprawidłowy status płatności.' }, 400);
        }
        if (!env.RESERVATIONS) {
          return json({ error: 'Brak magazynu KV.' }, 500);
        }

        const all = await listAllReservations(env);
        const match = all.find(r =>
          (id && r.id === id) ||
          (externalId && r.externalId === externalId) ||
          (invoiceId && r.invoiceId === invoiceId)
        );
        if (!match || !match.id) {
          return json({ error: 'Nie znaleziono rezerwacji.' }, 404);
        }

        const stored = await env.RESERVATIONS.get(match.id, { type: 'json' });
        if (!stored) {
          return json({ error: 'Nie znaleziono rekordu w KV.' }, 404);
        }

        const wasPaid = stored.paymentStatus === 'confirmed' || stored.paymentStatus === 'paid' || stored.paymentStatus === 'free_100_percent_discount';
        stored.paymentStatus = paymentStatus;
        if (paymentStatus === 'confirmed') {
          stored.paidAt = stored.paidAt || new Date().toISOString();
          let invoiceHtml = '';
          let buyer = stored.buyer || { name: stored.name, email: stored.email };
          if (stored.invoiceId) {
            const inv = await env.RESERVATIONS.get(`invoice:${stored.invoiceId}`, { type: 'json' });
            if (inv) {
              inv.isProforma = false;
              inv.paymentMethod = stored.paymentMode === 'paynow' ? 'Paynow (opłacono)' : 'Przelew bankowy (opłacono)';
              await env.RESERVATIONS.put(`invoice:${stored.invoiceId}`, JSON.stringify(inv));
              invoiceHtml = generateInvoiceHtml(inv);
              if (inv.buyer) buyer = inv.buyer;
            }
          }
          if (stored.externalId) {
            const order = await env.RESERVATIONS.get(`paynow_order:${stored.externalId}`, { type: 'json' });
            if (order) {
              order.paymentStatus = 'confirmed';
              order.paidAt = stored.paidAt;
              await env.RESERVATIONS.put(`paynow_order:${stored.externalId}`, JSON.stringify(order));
            }
          }
          if (stored.slotId) {
            await bookMentoringSlot(env, {
              slotId: stored.slotId,
              name: stored.name,
              email: stored.email,
              phone: stored.phone || '',
              reservationId: stored.invoiceNumber || stored.externalId || match.id
            });
          }

          if (!wasPaid) {
            if (!stored.calSynced) {
              const isMentoring = stored.type === 'mentoring';
              let startIso = null;
              if (isMentoring && stored.date && stored.time) {
                startIso = new Date(`${stored.date}T${stored.time}:00+01:00`).toISOString();
              } else {
                const gid = resolveWorkshopGroupId(stored);
                startIso = (gid && WORKSHOP_GROUPS_CONFIG[gid]?.startDateIso) || WORKSHOP_GROUPS_CONFIG.january.startDateIso;
              }
              const eventTypeId = isMentoring
                ? Number(env.CAL_MENTORING_EVENT_TYPE_ID || WORKSHOP_EVENT_TYPE_ID)
                : WORKSHOP_EVENT_TYPE_ID;
              const calOk = await createCalBookingSafe({
                eventTypeId,
                startIso,
                name: stored.name,
                email: stored.email,
                phone: stored.phone || '',
                note: `${stored.group || stored.event} | Opłacono (potwierdzone) | Faktura: ${stored.invoiceNumber || ''}`
              });
              if (calOk) stored.calSynced = true;
            }

            await sendReservationEmail({
              to: stored.email,
              name: stored.name,
              group: stored.type === 'workshop' ? `Warsztaty AI (${stored.group})` : (stored.group || stored.event || 'Konsultacja 1:1'),
              amountPln: Number(stored.finalPricePln ?? stored.amountPln ?? 0),
              invoiceNumber: stored.invoiceNumber || 'Faktura VAT',
              invoiceId: stored.invoiceId || '',
              invoiceHtml,
              isPaidPaynow: true,
              isZeroPayment: false,
              buyer,
              consentImmediateExecution: Boolean(stored.consentImmediateExecution),
              serviceType: stored.type === 'mentoring' ? 'mentoring' : 'workshop'
            }, env);
          }
        } else {
          delete stored.paidAt;
        }
        stored.updatedAt = new Date().toISOString();
        await env.RESERVATIONS.put(match.id, JSON.stringify(stored));

        const updatedAll = all.map(r => (r.id === match.id ? { ...stored, id: match.id } : r));
        const groups = await getWorkshopGroupsStatus(env, updatedAll);
        const gid = resolveWorkshopGroupId(stored);
        return json({
          success: true,
          reservation: { ...stored, id: match.id },
          group: gid ? groups[gid] : null,
          groups
        });
      }

      return json({ error: 'Not found' }, 404);
    }

    return json({ error: 'Not found' }, 404);
  },
};
