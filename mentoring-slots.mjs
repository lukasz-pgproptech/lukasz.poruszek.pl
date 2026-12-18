/**
 * MENTORING SLOTS MANAGER (WIELOMIESIĘCZNY)
 * Obsługa grafiku dla bieżącego i kolejnego miesiąca, ~30% stałej puli wolnych terminów,
 * wykluczenie weekendów oraz polskich świąt (w tym 24, 25, 26, 31 grudnia),
 * godziny 14:00, 15:30, 17:00 (bez kolizji z warsztatami o 19:00)
 * oraz mechanizm odblokowywania kolejnych terminów po opłaconej rezerwacji.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DATA_DIR = path.join(__dirname, 'data');

export const DECEMBER_HOLIDAYS = [24, 25, 26, 31];
export const DAILY_HOURS = ['14:00', '15:30', '17:00'];

export function getWarsawDateParts(date = new Date()) {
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
    month: Number(map.month), // 1..12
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
  const month = Math.floor((h + l - 7 * m + 114) / 31); // 3 = March, 4 = April
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(Date.UTC(year, month - 1, day));
}

export function getPolishHolidaysForMonth(year, month1to12) {
  const holidays = new Set();
  const addIfMatch = (dt) => {
    if (dt.getUTCFullYear() === year && dt.getUTCMonth() + 1 === month1to12) {
      holidays.add(dt.getUTCDate());
    }
  };

  if (month1to12 === 1) {
    holidays.add(1);  // Nowy Rok
    holidays.add(6);  // Trzech Króli
  } else if (month1to12 === 5) {
    holidays.add(1);  // Święto Pracy
    holidays.add(3);  // Święto Konstytucji 3 Maja
  } else if (month1to12 === 8) {
    holidays.add(15); // Wniebowzięcie NMP
  } else if (month1to12 === 11) {
    holidays.add(1);  // Wszystkich Świętych
    holidays.add(11); // Święto Niepodległości
  } else if (month1to12 === 12) {
    DECEMBER_HOLIDAYS.forEach(d => holidays.add(d));
  }

  const easter = getEasterSunday(year);
  const easterMonday = new Date(easter.getTime() + 1 * 86400000);
  const corpusChristi = new Date(easter.getTime() + 60 * 86400000);
  addIfMatch(easter);
  addIfMatch(easterMonday);
  addIfMatch(corpusChristi);

  return Array.from(holidays).sort((a, b) => a - b);
}

export function isMonthOpenForMentoring(monthKey) {
  const m = /^(\d{4})-(\d{2})$/.exec(String(monthKey || ''));
  if (!m) return false;
  const reqTotal = Number(m[1]) * 12 + (Number(m[2]) - 1);
  const now = getWarsawDateParts();
  const curTotal = now.year * 12 + (now.month - 1);
  return reqTotal === curTotal || reqTotal === curTotal + 1;
}

function getSlotsFilePath(monthKey) {
  return path.join(DATA_DIR, `mentoring_slots_${monthKey.replace('-', '_')}.json`);
}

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

  // Deterministycznie ~35% dostępnych slotów o zróżnicowanych godzinach i liczbie na dzień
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

export function loadMonthSlots(monthKey) {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  const filePath = getSlotsFilePath(monthKey);
  if (!fs.existsSync(filePath)) {
    const initial = createInitialMonthSlots(monthKey);
    fs.writeFileSync(filePath, JSON.stringify(initial, null, 2), 'utf8');
    return initial;
  }

  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    const keys = Object.keys(parsed);
    const hasOldHours = keys.some(k => k.endsWith('_18:00')) && !keys.some(k => k.endsWith('_14:00'));
    if (hasOldHours) {
      const fresh = createInitialMonthSlots(monthKey);
      fs.writeFileSync(filePath, JSON.stringify(fresh, null, 2), 'utf8');
      return fresh;
    }
    return parsed;
  } catch (e) {
    console.error(`[MentoringSlots] Błąd odczytu ${filePath}:`, e);
    const initial = createInitialMonthSlots(monthKey);
    fs.writeFileSync(filePath, JSON.stringify(initial, null, 2), 'utf8');
    return initial;
  }
}

export function saveMonthSlots(monthKey, slots) {
  try {
    const filePath = getSlotsFilePath(monthKey);
    fs.writeFileSync(filePath, JSON.stringify(slots, null, 2), 'utf8');
  } catch (e) {
    console.error('[MentoringSlots] Błąd zapisu pliku slotów:', e);
  }
}

export function getPublicMonthSlots(monthKey) {
  const [yStr, mStr] = monthKey.split('-');
  const year = Number(yStr);
  const month1to12 = Number(mStr);
  const holidays = getPolishHolidaysForMonth(year, month1to12);
  const isOpen = isMonthOpenForMentoring(monthKey);

  if (!isOpen) {
    return {
      month: monthKey,
      isOpen: false,
      holidays,
      dailyHours: DAILY_HOURS,
      slots: {}
    };
  }

  const now = getWarsawDateParts();
  const slots = loadMonthSlots(monthKey);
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

  return {
    month: monthKey,
    isOpen: true,
    holidays,
    dailyHours: DAILY_HOURS,
    slots: publicList
  };
}

export function isSlotAvailableForBooking(slotId) {
  const m = /^(\d{4}-\d{2})-\d{2}_\d{2}:\d{2}$/.exec(String(slotId || ''));
  if (!m) {
    return { available: false, error: 'Nieprawidłowy identyfikator terminu.' };
  }
  const monthKey = m[1];
  if (!isMonthOpenForMentoring(monthKey)) {
    return { available: false, error: 'Wybrany miesiąc nie jest otwarty do rezerwacji.' };
  }
  const now = getWarsawDateParts();
  const slots = loadMonthSlots(monthKey);
  const target = slots[slotId];
  if (!target) {
    return { available: false, error: 'Nie znaleziono wybranego terminu.' };
  }
  if (target.date <= now.dateStr) {
    return { available: false, error: 'Ten termin już minął lub wymaga minimum 1 dnia wyprzedzenia.' };
  }
  if (target.status !== 'available') {
    return { available: false, error: 'Wybrany termin został już zarezerwowany.' };
  }
  return { available: true, monthKey, slot: target };
}

/**
 * Rezerwuje wybrany termin (wywoływane po opłaceniu lub przy rabacie 100%):
 * 1. Oznacza termin jako 'real_booked'
 * 2. Jeśli istnieją przyszłe terminy 'fake_booked', losuje JEDEN i zamienia go na 'available'
 */
export function bookMentoringSlot({ slotId, name, email, phone, reservationId }) {
  const m = /^(\d{4}-\d{2})-\d{2}_\d{2}:\d{2}$/.exec(String(slotId || ''));
  if (!m) {
    return { success: false, error: 'Nieprawidłowy identyfikator terminu.' };
  }
  const monthKey = m[1];
  const slots = loadMonthSlots(monthKey);
  const target = slots[slotId];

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
    console.log(`[MentoringEngine] Zarezerwowano ${slotId} (REAL). Odblokowano nowy termin: ${replenishedSlotId}`);
  }

  saveMonthSlots(monthKey, slots);

  return {
    success: true,
    slot: target,
    replenishedSlotId
  };
}
