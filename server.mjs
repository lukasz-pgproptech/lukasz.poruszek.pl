import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createAndRegisterInvoice, getInvoiceById, generateInvoiceHtml, SELLER_DATA } from './ksef-client.mjs';
import { sendReservationEmail, sendWaitlistNotificationEmail } from './email-service.mjs';
import { getPublicMonthSlots, isSlotAvailableForBooking, bookMentoringSlot, getWarsawDateParts } from './mentoring-slots.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Wczytaj zmienne środowiskowe z .env jeśli plik istnieje
const envPath = path.join(__dirname, '.env');
if (fs.existsSync(envPath)) {
  try {
    process.loadEnvFile(envPath);
    console.log('[Server] Załadowano konfigurację z pliku .env');
  } catch (e) {
    console.warn('[Server] Błąd ładowania .env:', e.message);
  }
}

const PORT = process.env.PORT || 4321;
const CAL_API_KEY = process.env.CAL_API_KEY || 'cal_live_c60e9d492b4c6ca4e69f6901d24b94b5';
const WORKSHOP_EVENT_TYPE_ID = 7790358;
const MENTORING_EVENT_TYPE_ID = Number(process.env.CAL_MENTORING_EVENT_TYPE_ID || WORKSHOP_EVENT_TYPE_ID);
const WAITLIST_EVENT_TYPE_ID = 7791068;

// Konfiguracja Paynow (mBank)
const PAYNOW_API_KEY = process.env.PAYNOW_API_KEY || '';
const PAYNOW_SIGNATURE_KEY = process.env.PAYNOW_SIGNATURE_KEY || '';
const PAYNOW_ENV = process.env.PAYNOW_ENV || 'production'; // 'sandbox' lub 'production'
const PAYNOW_API_URL = PAYNOW_ENV === 'sandbox'
  ? 'https://api.sandbox.paynow.pl'
  : 'https://api.paynow.pl';

// Kody rabatowe (dynamiczne w data/coupons.json + domyślny seed)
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

function isCouponMaxUsesReachedLocal(couponObj, code, reservations = loadReservationsList()) {
  if (!couponObj || couponObj.maxUses === null || couponObj.maxUses === undefined) return false;
  const max = Number(couponObj.maxUses);
  if (!(max > 0)) return false;
  const usedCount = reservations.filter(r => r.coupon === code && isActiveCouponUsage(r)).length;
  return usedCount >= max;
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

const COUPONS_FILE = path.join(__dirname, 'data', 'coupons.json');

function loadCouponsMap() {
  try {
    if (fs.existsSync(COUPONS_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(COUPONS_FILE, 'utf8'));
      if (parsed && typeof parsed === 'object' && Object.keys(parsed).length > 0) {
        return parsed;
      }
    }
  } catch (e) {
    console.warn('[Server] Błąd odczytu coupons.json:', e.message);
  }
  saveCouponsMap(DEFAULT_COUPONS);
  return { ...DEFAULT_COUPONS };
}

function saveCouponsMap(coupons) {
  try {
    const dir = path.dirname(COUPONS_FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(COUPONS_FILE, JSON.stringify(coupons, null, 2), 'utf8');
  } catch (e) {
    console.error('[Server] Błąd zapisu coupons.json:', e.message);
  }
}

function loadReservationsList() {
  try {
    const filePath = path.join(__dirname, 'data', 'reservations.json');
    if (fs.existsSync(filePath)) {
      const arr = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      if (Array.isArray(arr)) {
        return arr.sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
      }
    }
  } catch (e) {}
  return [];
}

function saveReservationsList(list) {
  const filePath = path.join(__dirname, 'data', 'reservations.json');
  fs.writeFileSync(filePath, JSON.stringify(list, null, 2), 'utf8');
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

function getWorkshopGroupsStatus(reservations = loadReservationsList()) {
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

function markInvoiceAsPaidLocal(invoiceId) {
  if (!invoiceId) return null;
  try {
    const invPath = path.join(DATA_DIR, 'invoices.json');
    if (!fs.existsSync(invPath)) return null;
    const list = JSON.parse(fs.readFileSync(invPath, 'utf8'));
    if (!Array.isArray(list)) return null;
    let updated = null;
    for (const inv of list) {
      if (inv.id === invoiceId) {
        inv.isProforma = false;
        inv.paymentMethod = 'Opłacono (potwierdzone)';
        inv.paidAt = new Date().toISOString();
        updated = inv;
      }
    }
    if (updated) fs.writeFileSync(invPath, JSON.stringify(list, null, 2), 'utf8');
    return updated;
  } catch (e) {
    console.warn('[Server] Błąd aktualizacji faktury:', e.message);
    return null;
  }
}

async function finalizePaidReservationLocal(target, paymentId = null) {
  if (!target) return;
  target.paymentStatus = 'confirmed';
  target.paidAt = target.paidAt || new Date().toISOString();
  if (paymentId) target.paymentId = paymentId;
  target.isProforma = false;

  let invoice = target.invoiceId ? markInvoiceAsPaidLocal(target.invoiceId) : null;
  if (!invoice) {
    const isMentoring = target.type === 'mentoring';
    const itemName = target.itemName || (isMentoring
      ? `Indywidualne szkolenie i konsultacje (90 min, ${target.date || ''}, ${target.time || ''})`
      : `Usługa szkoleniowa: Warsztaty praktyczne AI – ${target.group}`);
    invoice = await createAndRegisterInvoice({
      group: target.group,
      itemName,
      name: target.name,
      email: target.email,
      phone: target.phone || '',
      amountPln: Number(target.amountPln || 0),
      coupon: target.coupon || null,
      buyer: target.buyer,
      externalId: target.externalId,
      isProforma: false
    });
    target.invoiceId = invoice.id;
    target.invoiceNumber = invoice.invoiceNumber;
    target.ksefNumber = invoice.ksefNumber;
  }

  if (target.slotId) {
    bookMentoringSlot({
      slotId: target.slotId,
      name: target.name,
      email: target.email,
      phone: target.phone || '',
      reservationId: target.invoiceNumber || target.externalId || ''
    });
  }

  if (!target.calSynced) {
    try {
      const isMentoring = target.type === 'mentoring';
      let startIso = null;
      if (isMentoring && target.date && target.time) {
        startIso = new Date(`${target.date}T${target.time}:00+01:00`).toISOString();
      } else {
        const gid = resolveWorkshopGroupId(target);
        startIso = (gid && WORKSHOP_GROUPS_CONFIG[gid]?.startDateIso) || WORKSHOP_GROUPS_CONFIG.january.startDateIso;
      }
      if (startIso) {
        const calRes = await fetch('https://api.cal.com/v2/bookings', {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${CAL_API_KEY}`,
            'Content-Type': 'application/json',
            'cal-api-version': '2024-08-13'
          },
          body: JSON.stringify({
            eventTypeId: isMentoring ? MENTORING_EVENT_TYPE_ID : WORKSHOP_EVENT_TYPE_ID,
            start: startIso,
            attendee: {
              name: target.name,
              email: target.email,
              timeZone: 'Europe/Warsaw',
              phoneNumber: target.phone || undefined
            },
            metadata: {
              source: 'lukasz.poruszek.pl',
              note: `${target.group || target.event} | Opłacono (${target.paymentMode || 'confirmed'}) | Faktura: ${target.invoiceNumber}`
            }
          })
        });
        if (calRes.ok) {
          target.calSynced = true;
        } else {
          const calErrTxt = await calRes.text().catch(() => '');
          console.warn(`[Cal.com] Booking HTTP ${calRes.status}:`, calErrTxt);
        }
      }
    } catch (calErr) {
      console.error('[Cal.com] Finalize booking error:', calErr);
    }
  }

  try {
    const invoiceHtml = invoice ? generateInvoiceHtml(invoice) : '';
    await sendReservationEmail({
      to: target.email,
      name: target.name,
      group: target.group || target.event,
      amountPln: Number(target.amountPln || 0),
      invoiceNumber: target.invoiceNumber || 'Faktura VAT',
      invoiceId: target.invoiceId || '',
      invoiceHtml,
      isZeroPayment: false,
      isPaidPaynow: true,
      buyer: target.buyer,
      serviceType: target.type === 'mentoring' ? 'mentoring' : 'workshop'
    });
  } catch (mailErr) {
    console.error('[Server] Błąd wysyłki maila po opłaceniu:', mailErr);
  }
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

function isAdminAuthorized(req) {
  const expected = process.env.ADMIN_KEY || 'lp-admin-2026';
  const headerKey = req.headers['x-admin-key'] || '';
  const authHeader = req.headers['authorization'] || '';
  const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  return (headerKey && headerKey === expected) || (bearer && bearer === expected);
}

const BASE_WORKSHOP_PRICE = 1200; // PLN
const BASE_MENTORING_PRICE = 400; // PLN

// Sygnatura HMAC SHA-256 dla API v3 Paynow
function calculatePaynowSignature(apiKey, signatureKey, idempotencyKey, bodyObjOrRaw) {
  const rawBody = typeof bodyObjOrRaw === 'string' ? bodyObjOrRaw : JSON.stringify(bodyObjOrRaw);
  const signaturePayload = {
    headers: {
      'Api-Key': apiKey,
      'Idempotency-Key': idempotencyKey,
    },
    parameters: {},
    body: rawBody
  };
  return crypto
    .createHmac('sha256', signatureKey)
    .update(JSON.stringify(signaturePayload))
    .digest('base64');
}

/**
 * Generuje string przelewu QR zgodny w 100% ze standardem Rekomendacji ZBP 2D
 * dla polskich aplikacji bankowości mobilnej (mBank, PKO IKO, Santander, ING, Millennium, Alior itd.)
 *
 * Format pól oddzielonych znakiem '|':
 * 1. NIP odbiorcy (10 cyfr)
 * 2. Kod kraju ('PL')
 * 3. Numer rachunku NRB (26 cyfr bez spacji)
 * 4. Kwota w groszach (liczba całkowita, min. 6 cyfr z wiodącymi zerami, np. '020000' dla 200 PLN)
 * 5. Nazwa odbiorcy (max 20 znaków!)
 * 6. Tytuł przelewu (max 32 znaki!)
 * 7. Pole zarezerwowane 1 (puste '')
 * 8. Pole zarezerwowane 2 (puste '')
 * 9. Pole zarezerwowane 3 (puste '')
 */
export function generateZbpBankQrPayload({ nip = '7963033913', accountRaw, amountPln, recipientShort = 'PG Proptech Sp z oo', title }) {
  const cleanAccount = String(accountRaw || '').replace(/\D/g, '');
  const cleanNip = String(nip || '').replace(/\D/g, '');
  const amountGrosze = Math.round(Number(amountPln || 0) * 100);
  const formattedAmount = String(amountGrosze).padStart(6, '0');

  // Rekomendacja ZBP 2D: Nazwa odbiorcy max 20 znaków, tytuł max 32 znaki
  const cleanRecipient = String(recipientShort || 'PG Proptech Sp z oo')
    .replace(/\|/g, '')
    .trim()
    .slice(0, 20);

  const cleanTitle = String(title || 'Przelew')
    .replace(/\|/g, '')
    .trim()
    .slice(0, 32);

  const fields = [
    cleanNip,          // 1: NIP
    'PL',              // 2: Kod kraju
    cleanAccount,      // 3: 26-cyfrowy rachunek NRB
    formattedAmount,   // 4: Kwota w groszach (np. 020000 dla 200 PLN)
    cleanRecipient,    // 5: Nazwa odbiorcy (max 20 znaków)
    cleanTitle,        // 6: Tytuł przelewu (max 32 znaki)
    '',                // 7: Reserved 1
    '',                // 8: Reserved 2
    ''                 // 9: Reserved 3
  ];

  return fields.join('|');
}

// Upewnij się, że katalog na dane istnieje
const DATA_DIR = path.join(__dirname, 'data');
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

function saveJsonData(filename, entry) {
  const filePath = path.join(DATA_DIR, filename);
  let list = [];
  try {
    if (fs.existsSync(filePath)) {
      list = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    }
  } catch (e) {
    list = [];
  }
  list.push({ ...entry, createdAt: new Date().toISOString() });
  fs.writeFileSync(filePath, JSON.stringify(list, null, 2), 'utf8');
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.gltf': 'model/gltf+json; charset=utf-8',
  '.bin': 'application/octet-stream',
  '.ktx': 'application/octet-stream',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.webmanifest': 'application/manifest+json'
};

const server = http.createServer((req, res) => {
  // CORS & Cache headers
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, HEAD, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', '*');

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  let reqPath = decodeURIComponent(req.url.split('?')[0]);

  // -------------------------------------------------------------
  // API: WALIDACJA KODU RABATOWEGO (ZABEZPIECZONA PO STRONIE SERWERA)
  // -------------------------------------------------------------
  if (req.method === 'POST' && reqPath === '/api/validate-coupon') {
    let body = '';
    req.on('data', chunk => body += chunk);
    req.on('end', () => {
      try {
        const payload = JSON.parse(body || '{}');
        const rawCode = payload.code || payload.coupon || '';
        const code = String(rawCode).trim().toUpperCase();
        const context = payload.context ? String(payload.context).trim().toLowerCase() : null;

        if (!code) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ valid: false, message: 'Brak kodu.' }));
          return;
        }

        const coupons = loadCouponsMap();
        const couponObj = coupons[code];
        if (couponObj && couponObj.active !== false) {
          if (context && !isCouponApplicable(couponObj, context)) {
            const scopeError = getCouponScopeError(couponObj);
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ valid: false, error: scopeError, message: scopeError }));
            return;
          }
          if (isCouponMaxUsesReachedLocal(couponObj, code)) {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ valid: false, error: 'Limit użyć tego kodu rabatowego został wyczerpany.' }));
            return;
          }
          const discountPercent = Number(couponObj.discountPercent || 0);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            valid: true,
            code,
            discountPercent,
            label: couponObj.label || `-${discountPercent}%`,
            applicableTo: couponObj.applicableTo || null
          }));
        } else {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ valid: false, error: 'Nieprawidłowy lub nieaktywny kod rabatowy.' }));
        }
      } catch (e) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Nieprawidłowe zapytanie.' }));
      }
    });
    return;
  }

  // -------------------------------------------------------------
  // API: WYSZUKIWANIE DANYCH FIRMY PO NIP (Biała Lista VAT MF)
  // -------------------------------------------------------------
  if (req.method === 'GET' && (reqPath === '/api/nip-lookup' || reqPath.startsWith('/api/nip/'))) {
    const urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const rawNip = reqPath === '/api/nip-lookup'
      ? (urlObj.searchParams.get('nip') || '')
      : reqPath.replace('/api/nip/', '');
    const cleanNip = String(rawNip).replace(/\D/g, '');

    if (cleanNip.length !== 10) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'NIP musi zawierać dokładnie 10 cyfr.' }));
      return;
    }

    const today = new Date().toISOString().split('T')[0];
    const mfUrl = `https://wl-api.mf.gov.pl/api/search/nip/${cleanNip}?date=${today}`;

    (async () => {
      try {
        const mfRes = await fetch(mfUrl);
        const mfData = await mfRes.json();

        if (mfRes.ok && mfData.result && mfData.result.subject) {
          const subj = mfData.result.subject;
          const fullAddress = subj.residenceAddress || subj.workingAddress || '';
          
          let street = fullAddress;
          let postalCode = '';
          let city = '';
          const postalMatch = fullAddress.match(/(\d{2}-\d{3})\s+([^,]+)/);
          if (postalMatch) {
            postalCode = postalMatch[1];
            city = postalMatch[2].trim();
            street = fullAddress.replace(/,?\s*\d{2}-\d{3}\s+[^,]+/, '').trim();
          }

          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            success: true,
            name: subj.name,
            nip: cleanNip,
            regon: subj.regon || '',
            krs: subj.krs || '',
            statusVat: subj.statusVat,
            fullAddress,
            street,
            postalCode,
            city
          }));
        } else {
          res.writeHead(404, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            error: (mfData.message || 'Nie znaleziono firmy o podanym numerze NIP w rejestrze MF.')
          }));
        }
      } catch (err) {
        console.error('Błąd NIP lookup:', err);
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Błąd połączenia z rejestrem MF.' }));
      }
    })();
    return;
  }

  // -------------------------------------------------------------
  // API: POBIERANIE WIZUALIZACJI FAKTURY KSEF (HTML / DRUK)
  // -------------------------------------------------------------
  if ((req.method === 'GET' || req.method === 'HEAD') && reqPath.startsWith('/api/invoices/')) {
    const invId = reqPath.replace('/api/invoices/', '');
    const invoice = getInvoiceById(invId);
    if (!invoice) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Faktura nie została znaleziona.');
      return;
    }
    const html = generateInvoiceHtml(invoice);
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    res.end(html);
    return;
  }

  // -------------------------------------------------------------
  // API: KONFIGURACJA METODY PŁATNOŚCI (PAYNOW VS PRZELEW BANKOWY)
  // -------------------------------------------------------------
  if (req.method === 'GET' && reqPath === '/api/payment-config') {
    const isPaynowActive = Boolean(PAYNOW_API_KEY && PAYNOW_SIGNATURE_KEY && (process.env.PAYMENT_MODE !== 'bank_transfer'));
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      mode: isPaynowActive ? 'paynow' : 'bank_transfer',
      accountNumber: '46 1140 2004 0000 3902 8547 5429',
      recipient: 'POLSKA GRUPA PROPTECH SP. Z O.O.'
    }));
    return;
  }

  // -------------------------------------------------------------
  // API: PUBLICZNY STATUS ZAMÓWIENIA (BEZPIECZNE POLA DLA POWROTU Z PAYNOW)
  // -------------------------------------------------------------
  if (req.method === 'GET' && reqPath === '/api/order-status') {
    const urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const orderId = String(urlObj.searchParams.get('order') || '').trim();
    if (!orderId) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ found: false }));
      return;
    }
    const list = loadReservationsList();
    const rec = list.find(r => r.externalId === orderId);
    if (!rec) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ found: false }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      found: true,
      status: rec.paymentStatus || 'pending',
      amountPln: Number(rec.amountPln ?? rec.finalPricePln ?? 0),
      type: rec.type || (orderId.startsWith('ment-') ? 'mentoring' : 'workshop'),
      invoiceNumber: rec.invoiceNumber || null,
      invoiceUrl: rec.invoiceId ? `/api/invoices/${rec.invoiceId}` : null,
      isProforma: Boolean(rec.isProforma)
    }));
    return;
  }

  // -------------------------------------------------------------
  // API: DOSTĘPNOŚĆ GRUP WARSZTATOWYCH (LIMIT 5 OPŁACONYCH MIEJSC)
  // -------------------------------------------------------------
  if (req.method === 'GET' && reqPath === '/api/workshop-groups') {
    const groups = toPublicWorkshopGroups(getWorkshopGroupsStatus());
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      success: true,
      groups
    }));
    return;
  }

  // -------------------------------------------------------------
  // API: REZERWACJA WARSZTATÓW AI + PŁATNOŚĆ PAYNOW + KODY + KSEF
  // -------------------------------------------------------------
  if (req.method === 'POST' && reqPath === '/api/reserve-workshop') {
    let body = '';
    req.on('data', chunk => body += chunk);
    req.on('end', async () => {
      try {
        const payload = JSON.parse(body || '{}');
        const {
          name, email, phone, group, groupId, coupon,
          buyerType = 'individual',
          invoiceNip,
          invoiceCompanyName,
          invoiceStreet,
          invoicePostalCode,
          invoiceCity,
          consentImmediateExecution = false
        } = payload;

        if (!email || !name) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Brak imienia lub adresu e-mail.' }));
          return;
        }

        const resolvedGroupId = resolveWorkshopGroupId({ type: 'workshop', groupId, group });
        if (!resolvedGroupId || !WORKSHOP_GROUPS_CONFIG[resolvedGroupId]) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Wybrano nieprawidłową grupę warsztatową.' }));
          return;
        }

        const groupsStatus = getWorkshopGroupsStatus();
        const groupStatus = groupsStatus[resolvedGroupId];
        if (groupStatus && groupStatus.manualClosed) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: `Zapisy na grupę „${groupStatus.name}” zostały zamknięte.` }));
          return;
        }
        if (groupStatus && groupStatus.isFull) {
          res.writeHead(409, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            error: `Wszystkie miejsca w grupie „${groupStatus.name}” zostały już zajęte. Wybierz inną grupę.`,
            groupFull: true
          }));
          return;
        }

        const selectedGroup = group || groupStatus?.label || 'Grupa styczniowa I (start 12.01.2027, 19:00)';
        const workshopDate = WORKSHOP_GROUPS_CONFIG[resolvedGroupId]?.startDateIso || WORKSHOP_GROUPS_CONFIG.january.startDateIso;
        const workshopItemName = `Usługa szkoleniowa: Warsztaty praktyczne AI – ${selectedGroup}`;

        // Obliczenie ceny z uwzględnieniem kodu rabatowego (walidacja serwera)
        let discountPercent = 0;
        const normalizedCoupon = coupon ? String(coupon).trim().toUpperCase() : null;
        const coupons = loadCouponsMap();
        const appliedCouponObj = (normalizedCoupon && coupons[normalizedCoupon] && coupons[normalizedCoupon].active !== false && isCouponApplicable(coupons[normalizedCoupon], 'workshop'))
          ? coupons[normalizedCoupon]
          : null;
        if (appliedCouponObj && isCouponMaxUsesReachedLocal(appliedCouponObj, normalizedCoupon)) {
          res.writeHead(409, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Limit użyć tego kodu rabatowego został wyczerpany.' }));
          return;
        }
        if (appliedCouponObj) {
          discountPercent = Number(appliedCouponObj.discountPercent || 0);
        }

        const finalPricePln = Math.max(0, Math.round(BASE_WORKSHOP_PRICE * (1 - discountPercent / 100)));
        const finalPriceGrosze = finalPricePln * 100;
        const externalId = `ws-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

        const isCompany = buyerType === 'company';
        const buyer = {
          type: buyerType,
          name: isCompany ? (invoiceCompanyName || name) : name,
          email,
          phone,
          nip: isCompany ? (invoiceNip || '').replace(/\D/g, '') : null,
          street: invoiceStreet || '',
          postalCode: invoicePostalCode || '',
          city: invoiceCity || ''
        };

        // SCENARIUSZ A: Kwota 0 PLN (kod 100% rabatu) -> Natychmiastowa e-Faktura KSeF i potwierdzenie
        if (finalPricePln === 0) {
          const invoice = await createAndRegisterInvoice({
            group: selectedGroup,
            itemName: workshopItemName,
            name,
            email,
            phone,
            amountPln: 0,
            coupon: normalizedCoupon,
            buyer,
            externalId,
            isProforma: false
          });

          saveJsonData('reservations.json', {
            type: 'workshop',
            event: 'Warsztaty AI',
            group: selectedGroup,
            groupId: resolvedGroupId,
            itemName: workshopItemName,
            name,
            email,
            phone: phone || '',
            coupon: appliedCouponObj ? appliedCouponObj.code : null,
            discountPercent,
            affiliateName: appliedCouponObj ? (appliedCouponObj.affiliateName || '') : '',
            basePricePln: BASE_WORKSHOP_PRICE,
            amountPln: 0,
            paymentStatus: 'free_100_percent_discount',
            externalId,
            buyer,
            consentImmediateExecution: Boolean(consentImmediateExecution),
            invoiceNumber: invoice.invoiceNumber,
            ksefNumber: invoice.ksefNumber,
            isProforma: false,
            invoiceId: invoice.id
          });

          // Cal.com notification
          let calBookingResult = null;
          try {
            const calRes = await fetch('https://api.cal.com/v2/bookings', {
              method: 'POST',
              headers: {
                'Authorization': `Bearer ${CAL_API_KEY}`,
                'Content-Type': 'application/json',
                'cal-api-version': '2024-08-13'
              },
              body: JSON.stringify({
                eventTypeId: WORKSHOP_EVENT_TYPE_ID,
                start: workshopDate,
                attendee: {
                  name: name,
                  email: email,
                  timeZone: 'Europe/Warsaw',
                  phoneNumber: phone || undefined
                },
                metadata: {
                  source: 'lukasz.poruszek.pl',
                  note: `Rezerwacja Warsztatów AI (${selectedGroup}) - Rabat 100% (Kod: ${normalizedCoupon}) | Faktura KSeF: ${invoice.invoiceNumber}`
                }
              })
            });
            if (calRes.ok) calBookingResult = await calRes.json();
          } catch (calErr) {
            console.error('Cal.com API error:', calErr);
          }

          // Automatyczna wysyłka e-mail z potwierdzeniem (Resend)
          try {
            const invoiceHtml = generateInvoiceHtml(invoice);
            sendReservationEmail({
              to: email,
              name,
              group: selectedGroup,
              amountPln: 0,
              invoiceNumber: invoice.invoiceNumber,
              invoiceId: invoice.id,
              invoiceHtml,
              isZeroPayment: true,
              buyer
            }).catch(mailErr => console.error('[Server] Błąd asynchronicznej wysyłki e-mail (free):', mailErr));
          } catch (e) {
            console.warn('[Server] Błąd przygotowania maila:', e.message);
          }

          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            success: true,
            isZeroPayment: true,
            message: 'Rezerwacja przyjęta bezpłatnie (kod 100%).',
            invoiceNumber: invoice.invoiceNumber,
            ksefNumber: invoice.ksefNumber,
            invoiceUrl: `/api/invoices/${invoice.id}`,
            calSynced: Boolean(calBookingResult)
          }));
          return;
        }

        // SCENARIUSZ B: Płatność online przez Paynow
        const isPaynowActive = Boolean(PAYNOW_API_KEY && PAYNOW_SIGNATURE_KEY && (process.env.PAYMENT_MODE !== 'bank_transfer'));
        if (isPaynowActive) {
          try {
            const origin = req.headers.origin || `http://${req.headers.host || 'localhost:4321'}`;
            const idempotencyKey = crypto.randomUUID ? crypto.randomUUID() : `idem-${Date.now()}-${Math.random().toString(36).slice(2)}`;
            const paymentPayload = {
              amount: finalPriceGrosze,
              currency: 'PLN',
              externalId: externalId,
              description: `Warsztaty AI - ${selectedGroup}`,
              buyer: {
                email: email,
                firstName: name.split(' ')[0] || name,
                lastName: name.split(' ').slice(1).join(' ') || 'Uczestnik',
                phone: phone || undefined
              },
              continueUrl: `${origin}/?payment=success&order=${externalId}`
            };

            const signature = calculatePaynowSignature(PAYNOW_API_KEY, PAYNOW_SIGNATURE_KEY, idempotencyKey, paymentPayload);

            const paynowRes = await fetch(`${PAYNOW_API_URL}/v3/payments`, {
              method: 'POST',
              headers: {
                'Api-Key': PAYNOW_API_KEY,
                'Signature': signature,
                'Idempotency-Key': idempotencyKey,
                'Content-Type': 'application/json',
                'Accept': 'application/json'
              },
              body: JSON.stringify(paymentPayload)
            });

            const paynowData = await paynowRes.json();

            if (paynowRes.ok && paynowData.redirectUrl) {
              saveJsonData('reservations.json', {
                type: 'workshop',
                event: 'Warsztaty AI',
                group: selectedGroup,
                groupId: resolvedGroupId,
                itemName: workshopItemName,
                name,
                email,
                phone: phone || '',
                coupon: appliedCouponObj ? appliedCouponObj.code : null,
                discountPercent,
                affiliateName: appliedCouponObj ? (appliedCouponObj.affiliateName || '') : '',
                basePricePln: BASE_WORKSHOP_PRICE,
                amountPln: finalPricePln,
                externalId,
                paymentId: paynowData.paymentId,
                paymentMode: 'paynow',
                paymentStatus: 'pending_paynow',
                consentImmediateExecution: Boolean(consentImmediateExecution),
                buyer
              });

              res.writeHead(200, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({
                success: true,
                paymentMode: 'paynow',
                redirectUrl: paynowData.redirectUrl,
                paymentId: paynowData.paymentId,
                externalId,
                amountPln: finalPricePln
              }));
              return;
            } else {
              console.warn('[Paynow] Błąd tworzenia płatności:', paynowRes.status, paynowData);
              res.writeHead(400, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({
                error: 'Błąd bramki Paynow: ' + (paynowData.message || 'Spróbuj ponownie później.')
              }));
              return;
            }
          } catch (payErr) {
            console.error('[Paynow] Wyjątek połączenia:', payErr);
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'Błąd połączenia z bramką płatności Paynow.' }));
            return;
          }
        }

        // SCENARIUSZ C: Płatność bezpośrednim przelewem bankowym + kod QR
        const invoice = await createAndRegisterInvoice({
          group: selectedGroup,
          itemName: workshopItemName,
          name,
          email,
          phone,
          amountPln: finalPricePln,
          coupon: normalizedCoupon,
          buyer,
          externalId,
          isProforma: true
        });

        const rawAccount = '46114020040000390285475429';
        const formattedAccount = '46 1140 2004 0000 3902 8547 5429';
        const transferTitle = `Warsztaty AI ${invoice.invoiceNumber}`;
        const recipientName = 'POLSKA GRUPA PROPTECH SP. Z O.O.';
        const recipientShort = 'PG Proptech Sp z oo';

        const qrPayload = generateZbpBankQrPayload({
          nip: '7963033913',
          accountRaw: rawAccount,
          amountPln: finalPricePln,
          recipientShort,
          title: transferTitle
        });

        console.log(`[Bank Transfer] Rezerwacja przyjęta. Wygenerowano Proformę: ${invoice.invoiceNumber}. Kwota: ${finalPricePln} PLN`);
        saveJsonData('reservations.json', {
          type: 'workshop',
          event: 'Warsztaty AI',
          group: selectedGroup,
          groupId: resolvedGroupId,
          itemName: workshopItemName,
          name,
          email,
          phone: phone || '',
          coupon: appliedCouponObj ? appliedCouponObj.code : null,
          discountPercent,
          affiliateName: appliedCouponObj ? (appliedCouponObj.affiliateName || '') : '',
          basePricePln: BASE_WORKSHOP_PRICE,
          amountPln: finalPricePln,
          externalId,
          paymentMode: 'bank_transfer',
          paymentStatus: 'pending_bank_transfer',
          consentImmediateExecution: Boolean(consentImmediateExecution),
          buyer,
          invoiceNumber: invoice.invoiceNumber,
          isProforma: true,
          invoiceId: invoice.id
        });

        // Automatyczna wysyłka e-mail z fakturą proforma w PDF (Resend)
        try {
          const invoiceHtml = generateInvoiceHtml(invoice);
          sendReservationEmail({
            to: email,
            name,
            group: selectedGroup,
            amountPln: finalPricePln,
            invoiceNumber: invoice.invoiceNumber,
            invoiceId: invoice.id,
            invoiceHtml,
            transfer: {
              recipient: recipientName,
              accountFormatted: formattedAccount,
              title: transferTitle,
              amountFormatted: `${finalPricePln.toLocaleString('pl-PL')} PLN`
            },
            isZeroPayment: false,
            buyer
          }).catch(mailErr => console.error('[Server] Błąd asynchronicznej wysyłki e-mail (proforma):', mailErr));
        } catch (mailPrepErr) {
          console.warn('[Server] Błąd przygotowania e-maila z proformą:', mailPrepErr.message);
        }

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          success: true,
          paymentMode: 'bank_transfer',
          amountPln: finalPricePln,
          invoiceNumber: invoice.invoiceNumber,
          invoiceUrl: `/api/invoices/${invoice.id}`,
          isProforma: true,
          invoice: {
            invoiceId: invoice.id,
            invoiceNumber: invoice.invoiceNumber,
            downloadUrl: `/api/invoices/${invoice.id}`
          },
          transfer: {
            recipient: recipientName,
            recipientShort: recipientShort,
            account: formattedAccount,
            accountFormatted: formattedAccount,
            accountRaw: rawAccount,
            rawAccount: rawAccount,
            title: transferTitle,
            amount: finalPricePln,
            amountPln: finalPricePln,
            amountFormatted: `${finalPricePln.toLocaleString('pl-PL')} PLN`,
            nip: '7963033913',
            qrPayload: qrPayload
          },
          message: 'Faktura proforma wygenerowana (ważna 24h). Miejsce zostanie zagwarantowane po zaksięgowaniu wpłaty.'
        }));
      } catch (err) {
        console.error('Error parsing reservation body:', err);
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Błąd serwera.' }));
      }
    });
    return;
  }

  // -------------------------------------------------------------
  // API: GRAFIK MENTORINGU (BIEŻĄCY I KOLEJNY MIESIĄC)
  // -------------------------------------------------------------
  if (req.method === 'GET' && reqPath === '/api/mentoring-slots') {
    const urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const monthParam = urlObj.searchParams.get('month') || getWarsawDateParts().monthKey;
    const data = getPublicMonthSlots(monthParam);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      success: true,
      ...data
    }));
    return;
  }

  // -------------------------------------------------------------
  // API: REZERWACJA MENTORINGU 1:1 (BLOKOWANIE SLOTU PO OPŁACENIU)
  // -------------------------------------------------------------
  if (req.method === 'POST' && reqPath === '/api/reserve-mentoring') {
    let body = '';
    req.on('data', chunk => body += chunk);
    req.on('end', async () => {
      try {
        const payload = JSON.parse(body || '{}');
        const {
          name, email, phone, slotId, type, mentoringType,
          coupon,
          buyerType = 'individual',
          invoiceNip,
          invoiceCompanyName,
          invoiceStreet,
          invoicePostalCode,
          invoiceCity,
          consentImmediateExecution = false
        } = payload;

        const resolvedType = type || mentoringType || 'Mentoring biznesowy';

        if (!email || !name || !slotId) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Brak wymaganych danych rezerwacji (imię, e-mail lub termin).' }));
          return;
        }

        // 1. Weryfikacja dostępności slotu (bez blokowania przed opłaceniem!)
        const availCheck = isSlotAvailableForBooking(slotId);
        if (!availCheck.available) {
          res.writeHead(409, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: availCheck.error }));
          return;
        }

        const externalId = `ment-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

        // 2. Kalkulacja kwoty z kodem rabatowym (400 PLN bazowo)
        let discountPercent = 0;
        const normalizedCoupon = coupon ? String(coupon).trim().toUpperCase() : null;
        const coupons = loadCouponsMap();
        const appliedCouponObj = (normalizedCoupon && coupons[normalizedCoupon] && coupons[normalizedCoupon].active !== false && isCouponApplicable(coupons[normalizedCoupon], 'mentoring'))
          ? coupons[normalizedCoupon]
          : null;
        if (appliedCouponObj && isCouponMaxUsesReachedLocal(appliedCouponObj, normalizedCoupon)) {
          res.writeHead(409, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Limit użyć tego kodu rabatowego został wyczerpany.' }));
          return;
        }
        if (appliedCouponObj) {
          discountPercent = Number(appliedCouponObj.discountPercent || 0);
        }

        const finalPricePln = Math.max(0, Math.round(BASE_MENTORING_PRICE * (1 - discountPercent / 100)));
        const isCompany = buyerType === 'company';
        const buyer = {
          type: buyerType,
          name: isCompany ? (invoiceCompanyName || name) : name,
          email,
          phone,
          nip: isCompany ? (invoiceNip || '').replace(/\D/g, '') : null,
          street: invoiceStreet || '',
          postalCode: invoicePostalCode || '',
          city: invoiceCity || ''
        };

        const eventDescription = `${resolvedType} (${availCheck.slot.date}, godz. ${availCheck.slot.time})`;
        const invoiceItemName = `Indywidualne szkolenie i konsultacje (90 min, ${availCheck.slot.date}, ${availCheck.slot.time})`;

        // SCENARIUSZ A: Kwota 0 PLN (rabat 100%) -> Od razu blokada slotu, faktura VAT, Cal.com i e-mail
        if (finalPricePln === 0) {
          const bookResult = bookMentoringSlot({
            slotId,
            name,
            email,
            phone,
            reservationId: externalId
          });
          if (!bookResult.success) {
            res.writeHead(409, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: bookResult.error }));
            return;
          }

          const invoice = await createAndRegisterInvoice({
            group: eventDescription,
            itemName: invoiceItemName,
            name,
            email,
            phone,
            amountPln: 0,
            coupon: normalizedCoupon,
            buyer,
            externalId,
            isProforma: false
          });

          saveJsonData('reservations.json', {
            type: 'mentoring',
            event: resolvedType,
            slotId,
            date: bookResult.slot.date,
            time: bookResult.slot.time,
            group: eventDescription,
            name,
            email,
            phone: phone || '',
            coupon: appliedCouponObj ? appliedCouponObj.code : null,
            discountPercent,
            affiliateName: appliedCouponObj ? (appliedCouponObj.affiliateName || '') : '',
            basePricePln: BASE_MENTORING_PRICE,
            amountPln: 0,
            externalId,
            paymentMode: 'free',
            paymentStatus: 'free_100_percent_discount',
            buyer,
            invoiceNumber: invoice.invoiceNumber,
            isProforma: false,
            invoiceId: invoice.id
          });

          try {
            const startIso = new Date(`${bookResult.slot.date}T${bookResult.slot.time}:00+01:00`).toISOString();
            await fetch('https://api.cal.com/v2/bookings', {
              method: 'POST',
              headers: {
                'Authorization': `Bearer ${CAL_API_KEY}`,
                'Content-Type': 'application/json',
                'cal-api-version': '2024-08-13'
              },
              body: JSON.stringify({
                eventTypeId: MENTORING_EVENT_TYPE_ID,
                start: startIso,
                attendee: { name, email, timeZone: 'Europe/Warsaw', phoneNumber: phone || undefined },
                metadata: {
                  source: 'lukasz.poruszek.pl',
                  note: `${eventDescription} - Rabat 100% (Kod: ${normalizedCoupon}) | Faktura: ${invoice.invoiceNumber}`
                }
              })
            });
          } catch (calErr) {
            console.error('[Cal.com] Mentoring booking error:', calErr);
          }

          try {
            const invoiceHtml = generateInvoiceHtml(invoice);
            sendReservationEmail({
              to: email,
              name,
              group: eventDescription,
              amountPln: 0,
              invoiceNumber: invoice.invoiceNumber,
              invoiceId: invoice.id,
              invoiceHtml,
              isZeroPayment: true,
              buyer,
              serviceType: 'mentoring'
            }).catch(mailErr => console.error('[Server] Błąd wysyłki e-mail mentoringu (free):', mailErr));
          } catch (e) {}

          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            success: true,
            isZeroPayment: true,
            amountPln: 0,
            replenishedSlotId: bookResult.replenishedSlotId,
            invoiceNumber: invoice.invoiceNumber,
            invoiceUrl: `/api/invoices/${invoice.id}`,
            invoice: { invoiceId: invoice.id, invoiceNumber: invoice.invoiceNumber, downloadUrl: `/api/invoices/${invoice.id}` },
            slot: bookResult.slot
          }));
          return;
        }

        // SCENARIUSZ B: Płatność online Paynow (slot blokowany dopiero po webhooku CONFIRMED)
        const isPaynowActive = Boolean(PAYNOW_API_KEY && PAYNOW_SIGNATURE_KEY && (process.env.PAYMENT_MODE !== 'bank_transfer'));
        if (isPaynowActive) {
          try {
            const origin = req.headers.origin || `http://${req.headers.host || 'localhost:4321'}`;
            const idempotencyKey = crypto.randomUUID ? crypto.randomUUID() : `idem-${Date.now()}-${Math.random().toString(36).slice(2)}`;
            const paymentPayload = {
              amount: finalPricePln * 100,
              currency: 'PLN',
              externalId,
              description: invoiceItemName,
              buyer: {
                email,
                firstName: name.split(' ')[0] || name,
                lastName: name.split(' ').slice(1).join(' ') || 'Uczestnik',
                phone: phone || undefined
              },
              continueUrl: `${origin}/?payment=success&order=${externalId}`
            };

            const signature = calculatePaynowSignature(PAYNOW_API_KEY, PAYNOW_SIGNATURE_KEY, idempotencyKey, paymentPayload);
            const paynowRes = await fetch(`${PAYNOW_API_URL}/v3/payments`, {
              method: 'POST',
              headers: {
                'Api-Key': PAYNOW_API_KEY,
                'Signature': signature,
                'Idempotency-Key': idempotencyKey,
                'Content-Type': 'application/json',
                'Accept': 'application/json'
              },
              body: JSON.stringify(paymentPayload)
            });

            const paynowData = await paynowRes.json();
            if (paynowRes.ok && paynowData.redirectUrl) {
              saveJsonData('reservations.json', {
                type: 'mentoring',
                event: resolvedType,
                slotId,
                date: availCheck.slot.date,
                time: availCheck.slot.time,
                group: eventDescription,
                itemName: invoiceItemName,
                name,
                email,
                phone: phone || '',
                coupon: appliedCouponObj ? appliedCouponObj.code : null,
                discountPercent,
                affiliateName: appliedCouponObj ? (appliedCouponObj.affiliateName || '') : '',
                basePricePln: BASE_MENTORING_PRICE,
                amountPln: finalPricePln,
                externalId,
                paymentId: paynowData.paymentId,
                paymentMode: 'paynow',
                paymentStatus: 'pending_paynow',
                consentImmediateExecution: Boolean(consentImmediateExecution),
                buyer
              });

              res.writeHead(200, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({
                success: true,
                paymentMode: 'paynow',
                redirectUrl: paynowData.redirectUrl,
                paymentId: paynowData.paymentId,
                externalId,
                amountPln: finalPricePln
              }));
              return;
            } else {
              res.writeHead(400, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({
                error: 'Błąd bramki Paynow: ' + (paynowData.message || 'Spróbuj ponownie później.')
              }));
              return;
            }
          } catch (payErr) {
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'Błąd połączenia z bramką płatności Paynow.' }));
            return;
          }
        }

        // SCENARIUSZ C: Przelew bankowy + Proforma (slot blokowany dopiero po potwierdzeniu wpłaty w adminie)
        const invoice = await createAndRegisterInvoice({
          group: eventDescription,
          itemName: invoiceItemName,
          name,
          email,
          phone,
          amountPln: finalPricePln,
          coupon: normalizedCoupon,
          buyer,
          externalId,
          isProforma: true
        });

        const rawAccount = '46114020040000390285475429';
        const formattedAccount = '46 1140 2004 0000 3902 8547 5429';
        const transferTitle = `Mentoring ${invoice.invoiceNumber}`;
        const recipientName = 'POLSKA GRUPA PROPTECH SP. Z O.O.';
        const recipientShort = 'PG Proptech Sp z oo';

        const qrPayload = generateZbpBankQrPayload({
          nip: '7963033913',
          accountRaw: rawAccount,
          amountPln: finalPricePln,
          recipientShort,
          title: transferTitle
        });

        saveJsonData('reservations.json', {
          type: 'mentoring',
          event: resolvedType,
          slotId,
          date: availCheck.slot.date,
          time: availCheck.slot.time,
          group: eventDescription,
          itemName: invoiceItemName,
          name,
          email,
          phone: phone || '',
          coupon: appliedCouponObj ? appliedCouponObj.code : null,
          discountPercent,
          affiliateName: appliedCouponObj ? (appliedCouponObj.affiliateName || '') : '',
          basePricePln: BASE_MENTORING_PRICE,
          amountPln: finalPricePln,
          externalId,
          paymentMode: 'bank_transfer',
          paymentStatus: 'pending_bank_transfer',
          consentImmediateExecution: Boolean(consentImmediateExecution),
          buyer,
          invoiceNumber: invoice.invoiceNumber,
          isProforma: true,
          invoiceId: invoice.id
        });

        try {
          const invoiceHtml = generateInvoiceHtml(invoice);
          sendReservationEmail({
            to: email,
            name,
            group: eventDescription,
            amountPln: finalPricePln,
            invoiceNumber: invoice.invoiceNumber,
            invoiceId: invoice.id,
            invoiceHtml,
            transfer: {
              recipient: recipientName,
              accountFormatted: formattedAccount,
              title: transferTitle,
              amountFormatted: `${finalPricePln.toLocaleString('pl-PL')} PLN`
            },
            isZeroPayment: false,
            buyer,
            serviceType: 'mentoring'
          }).catch(mailErr => console.error('[Server] Błąd asynchronicznej wysyłki e-mail mentoringu:', mailErr));
        } catch (mailPrepErr) {
          console.warn('[Server] Błąd przygotowania e-maila mentoringu:', mailPrepErr.message);
        }

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          success: true,
          paymentMode: 'bank_transfer',
          amountPln: finalPricePln,
          invoiceNumber: invoice.invoiceNumber,
          invoiceUrl: `/api/invoices/${invoice.id}`,
          isProforma: true,
          invoice: {
            invoiceId: invoice.id,
            invoiceNumber: invoice.invoiceNumber,
            downloadUrl: `/api/invoices/${invoice.id}`
          },
          slot: availCheck.slot,
          transfer: {
            recipient: recipientName,
            recipientShort: recipientShort,
            account: formattedAccount,
            accountFormatted: formattedAccount,
            accountRaw: rawAccount,
            rawAccount: rawAccount,
            title: transferTitle,
            amount: finalPricePln,
            amountPln: finalPricePln,
            amountFormatted: `${finalPricePln.toLocaleString('pl-PL')} PLN`,
            nip: '7963033913',
            qrPayload: qrPayload
          },
          message: 'Faktura proforma wygenerowana (ważna 24h). Termin zostanie zagwarantowany po zaksięgowaniu wpłaty.'
        }));
      } catch (err) {
        console.error('Błąd rezerwacji mentoringu:', err);
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Błąd serwera podczas rezerwacji.' }));
      }
    });
    return;
  }

  // -------------------------------------------------------------
  // API: PROPOZYCJA TERMINU LUB ZAPIS NA LISTĘ OCZEKUJĄCYCH
  // -------------------------------------------------------------
  if (req.method === 'POST' && (reqPath === '/api/waitlist' || reqPath === '/api/propose-slot')) {
    let body = '';
    req.on('data', chunk => body += chunk);
    req.on('end', async () => {
      try {
        const payload = JSON.parse(body || '{}');
        const { email, note, type, month, isProposal } = payload;

        if (!email) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Brak adresu e-mail.' }));
          return;
        }

        const isCustomProposal = Boolean(reqPath === '/api/propose-slot' || isProposal);

        // 1. Zapis lokalny do pliku JSON
        saveJsonData('waitlist.json', {
          email,
          note: note || '',
          type: type || 'Mentoring biznesowy',
          month: month || 'Listopad 2026',
          isProposal: isCustomProposal
        });

        // 2. Natychmiastowe powiadomienie e-mail przez Resend do Łukasza
        try {
          sendWaitlistNotificationEmail({
            email,
            note,
            type: type || 'Mentoring biznesowy',
            month: month || 'Listopad 2026',
            isProposal: isCustomProposal
          }).catch(err => console.error('[Server] Błąd wysyłki e-mail waitlist:', err));
        } catch (e) {
          console.warn('[Server] Błąd przygotowania maila waitlist:', e.message);
        }

        // 3. Utworzenie wpisu w Cal.com
        let calWaitlistResult = null;
        try {
          const slotDate = new Date();
          slotDate.setUTCDate(slotDate.getUTCDate() + 1);
          slotDate.setUTCHours(12, 0, 0, 0);

          const calRes = await fetch('https://api.cal.com/v2/bookings', {
            method: 'POST',
            headers: {
              'Authorization': `Bearer ${CAL_API_KEY}`,
              'Content-Type': 'application/json',
              'cal-api-version': '2024-08-13'
            },
            body: JSON.stringify({
              eventTypeId: WAITLIST_EVENT_TYPE_ID,
              start: slotDate.toISOString(),
              attendee: {
                name: `${isCustomProposal ? 'Propozycja Terminu' : 'Lista Rezerwowa'} (${type || 'Mentoring'})`,
                email: email,
                timeZone: 'Europe/Warsaw'
              },
              metadata: {
                notatka: note || 'Brak notatki',
                typ_mentoringu: type || 'Mentoring',
                miesiac: month || 'Bieżący',
                rodzaj: isCustomProposal ? 'Własna propozycja terminu' : 'Lista rezerwowa'
              }
            })
          });

          if (calRes.ok) {
            calWaitlistResult = await calRes.json();
          }
        } catch (calErr) {
          console.error('Cal.com waitlist API error:', calErr);
        }

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ 
          success: true, 
          message: isCustomProposal ? 'Dziękujemy! Twoja propozycja terminu została przekazana.' : 'Zapisano na listę rezerwową.',
          calSynced: Boolean(calWaitlistResult)
        }));
      } catch (err) {
        console.error('Error parsing waitlist body:', err);
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Błąd serwera.' }));
      }
    });
    return;
  }

  // -------------------------------------------------------------
  // ADMIN API: ZARZĄDZANIE KODAMI RABATOWYMI I AFILIACJA
  // -------------------------------------------------------------
  if (reqPath.startsWith('/api/admin/')) {
    if (!isAdminAuthorized(req)) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Brak autoryzacji (nieprawidłowy klucz administratora).' }));
      return;
    }

    if (req.method === 'GET' && reqPath === '/api/admin/coupons') {
      const coupons = loadCouponsMap();
      const reservations = loadReservationsList();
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
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, coupons: list }));
      return;
    }

    if (req.method === 'POST' && reqPath === '/api/admin/coupons') {
      let body = '';
      req.on('data', chunk => body += chunk);
      req.on('end', () => {
        try {
          const payload = JSON.parse(body || '{}');
          const code = String(payload.code || '').trim().toUpperCase().replace(/[^A-ZĄĆĘŁŃÓŚŹŻ0-9_-]/g, '');
          const discountPercent = Number(payload.discountPercent);
          if (!code || isNaN(discountPercent) || discountPercent < 1 || discountPercent > 100) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'Podaj poprawny kod (litery, cyfry, -, _) oraz rabat od 1 do 100%.' }));
            return;
          }
          const coupons = loadCouponsMap();
          const existing = coupons[code];
          const applicableTo = Array.isArray(payload.applicableTo)
            ? payload.applicableTo.map(s => String(s).trim().toLowerCase()).filter(Boolean)
            : (payload.applicableTo === null ? null : (existing?.applicableTo || null));
          coupons[code] = {
            code,
            discountPercent,
            label: String(payload.label || `-${discountPercent}%${payload.affiliateName ? ` (Partner: ${payload.affiliateName})` : ''}`).trim(),
            affiliateName: String(payload.affiliateName || '').trim(),
            active: payload.active !== undefined ? Boolean(payload.active) : true,
            maxUses: (payload.maxUses !== null && payload.maxUses !== undefined && payload.maxUses !== '') ? Number(payload.maxUses) : null,
            ...(applicableTo && applicableTo.length > 0 ? { applicableTo } : {}),
            createdAt: existing?.createdAt || new Date().toISOString(),
            updatedAt: new Date().toISOString()
          };
          saveCouponsMap(coupons);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: true, coupon: coupons[code] }));
        } catch (e) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Nieprawidłowy JSON.' }));
        }
      });
      return;
    }

    if (req.method === 'DELETE' && reqPath.startsWith('/api/admin/coupons/')) {
      const code = decodeURIComponent(reqPath.replace('/api/admin/coupons/', '')).trim().toUpperCase();
      const coupons = loadCouponsMap();
      if (!coupons[code]) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Nie znaleziono kodu.' }));
        return;
      }
      delete coupons[code];
      saveCouponsMap(coupons);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, deleted: code }));
      return;
    }

    if (req.method === 'GET' && reqPath === '/api/admin/reservations') {
      const reservations = loadReservationsList();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, reservations }));
      return;
    }

    if (req.method === 'GET' && reqPath === '/api/admin/workshop-groups') {
      const groups = getWorkshopGroupsStatus();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, maxSeats: WORKSHOP_MAX_SEATS, groups }));
      return;
    }

    if (req.method === 'POST' && reqPath === '/api/admin/reservations/status') {
      let body = '';
      req.on('data', chunk => body += chunk);
      req.on('end', async () => {
        try {
          const payload = JSON.parse(body || '{}');
          const { externalId, invoiceId, createdAt, paymentStatus } = payload;
          const allowed = ['confirmed', 'pending_bank_transfer', 'pending_paynow', 'cancelled'];
          if (!allowed.includes(paymentStatus)) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'Nieprawidłowy status płatności.' }));
            return;
          }

          const filePath = path.join(DATA_DIR, 'reservations.json');
          const list = fs.existsSync(filePath) ? JSON.parse(fs.readFileSync(filePath, 'utf8')) : [];
          const idx = list.findIndex(r =>
            (externalId && r.externalId === externalId) ||
            (invoiceId && r.invoiceId === invoiceId) ||
            (createdAt && r.createdAt === createdAt)
          );
          if (idx === -1) {
            res.writeHead(404, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'Nie znaleziono rezerwacji.' }));
            return;
          }

          const target = list[idx];
          const wasPaid = target.paymentStatus === 'confirmed' || target.paymentStatus === 'paid' || target.paymentStatus === 'free_100_percent_discount';
          if (paymentStatus === 'confirmed') {
            if (!wasPaid) {
              await finalizePaidReservationLocal(target);
            } else {
              target.paymentStatus = 'confirmed';
              target.paidAt = target.paidAt || new Date().toISOString();
              target.isProforma = false;
              markInvoiceAsPaidLocal(target.invoiceId);
            }
          } else {
            target.paymentStatus = paymentStatus;
            delete target.paidAt;
          }
          target.updatedAt = new Date().toISOString();
          saveReservationsList(list);

          const groups = getWorkshopGroupsStatus(list);
          const gid = resolveWorkshopGroupId(target);
          const groupInfo = gid ? groups[gid] : null;
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            success: true,
            reservation: target,
            group: groupInfo,
            groups
          }));
        } catch (e) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Nieprawidłowy JSON.' }));
        }
      });
      return;
    }
  }

  // -------------------------------------------------------------
  // API: PAYNOW WEBHOOK (Lokalna obsługa potwierdzeń płatności)
  // -------------------------------------------------------------
  if (req.method === 'POST' && reqPath === '/api/paynow-webhook') {
    let rawBody = '';
    req.on('data', chunk => rawBody += chunk);
    req.on('end', async () => {
      try {
        const signature = req.headers['signature'] || req.headers['Signature'] || '';
        if (!verifyPaynowWebhookSignature(PAYNOW_SIGNATURE_KEY, rawBody, signature)) {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Invalid signature' }));
          return;
        }
        const event = JSON.parse(rawBody || '{}');
        const { externalId, paymentId, status } = event;
        if (externalId) {
          const filePath = path.join(DATA_DIR, 'reservations.json');
          const list = fs.existsSync(filePath) ? JSON.parse(fs.readFileSync(filePath, 'utf8')) : [];
          const target = list.find(r => r.externalId === externalId);
          if (target) {
            if (status === 'CONFIRMED' && target.paymentStatus !== 'confirmed') {
              await finalizePaidReservationLocal(target, paymentId);
              saveReservationsList(list);
            } else if (['REJECTED', 'EXPIRED', 'ABANDONED'].includes(status) && target.paymentStatus !== 'confirmed') {
              target.paymentStatus = String(status).toLowerCase();
              saveReservationsList(list);
            }
          }
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ received: true }));
      } catch (e) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Invalid JSON' }));
      }
    });
    return;
  }

  // -------------------------------------------------------------
  // STATYCZNE SERWOWANIE PLIKÓW
  // -------------------------------------------------------------
  if (reqPath === '/widget' || reqPath === '/widget/' || reqPath === '/sandbox') {
    reqPath = '/widget-dev.html';
  } else if (reqPath === '/admin' || reqPath === '/admin/') {
    reqPath = '/admin.html';
  } else if (reqPath === '/regulamin' || reqPath === '/regulamin/') {
    reqPath = '/regulamin.html';
  } else if (reqPath === '/polityka-prywatnosci' || reqPath === '/polityka-prywatnosci/') {
    reqPath = '/polityka-prywatnosci.html';
  } else if (reqPath === '/' || reqPath === '') {
    reqPath = fs.existsSync(path.join(__dirname, 'index.3d.html')) ? '/index.3d.html' : '/index.html';
  }

  const filePath = path.join(__dirname, reqPath);

  if (!filePath.startsWith(__dirname)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  fs.stat(filePath, (err, stats) => {
    if (err || !stats.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(`404 Not Found: ${reqPath}`);
      return;
    }

    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME[ext] || 'application/octet-stream';

    res.writeHead(200, {
      'Content-Type': contentType,
      'Content-Length': stats.size,
      'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0',
      'Pragma': 'no-cache',
      'Expires': '0'
    });

    const stream = fs.createReadStream(filePath);
    stream.pipe(res);
  });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Corn Revolution local server running at http://localhost:${PORT}/`);
});
