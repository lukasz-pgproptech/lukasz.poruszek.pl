/**
 * BOOKING & WORKSHOPS GLASS WIDGET CONTROLLER
 * Standard: Resn / Pioneer Monochromatic Glassmorphism (28-32% opacity)
 * Syncs seamlessly with Three.js state (hotspotDna)
 */

(function () {
  'use strict';

  // Bieżąca data w strefie Europe/Warsaw
  function getWarsawToday() {
    const fmt = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Europe/Warsaw',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    });
    const parts = fmt.formatToParts(new Date());
    const map = {};
    for (const p of parts) map[p.type] = p.value;
    const year = Number(map.year);
    const month1 = Number(map.month); // 1..12
    const day = Number(map.day);
    return {
      year,
      month: month1 - 1, // 0..11
      day,
      dateStr: `${map.year}-${map.month}-${map.day}`,
      monthKey: `${map.year}-${map.month}`
    };
  }

  function formatMonthKey(year, month0) {
    return `${year}-${String(month0 + 1).padStart(2, '0')}`;
  }

  function formatDateKey(year, month0, day) {
    return `${year}-${String(month0 + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  }

  const DAILY_HOURS = ['14:00', '15:30', '17:00'];
  const initToday = getWarsawToday();

  let currentYear = initToday.year;
  let currentMonth = initToday.month;
  let selectedDay = initToday.day + 1;
  let isModalOpen = false;

  // Jeśli dziś jest ostatni dzień miesiąca, domyślnie otwórz kolejny miesiąc
  const daysInInitMonth = new Date(currentYear, currentMonth + 1, 0).getDate();
  if (selectedDay > daysInInitMonth) {
    currentMonth += 1;
    if (currentMonth > 11) {
      currentMonth = 0;
      currentYear += 1;
    }
    selectedDay = 1;
  }

  const mentoringSlotsByMonth = {};
  let bookingContext = 'workshop'; // 'workshop' | 'mentoring'
  let selectedMentoringSlot = null; // { slotId, dateStr, time, title, basePrice }

  const monthsNames = [
    "Styczeń", "Luty", "Marzec", "Kwiecień", "Maj", "Czerwiec",
    "Lipiec", "Sierpień", "Wrzesień", "Październik", "Listopad", "Grudzień"
  ];

  const daysNamesShort = ["niedz.", "pon.", "wt.", "śr.", "czw.", "pt.", "sob."];
  const monthsShort = ["sty", "lut", "mar", "kwi", "maj", "cze", "lip", "sie", "wrz", "paź", "lis", "gru"];

  function isCurrentOrPastMonth(year, month0) {
    const today = getWarsawToday();
    return (year * 12 + month0) <= (today.year * 12 + today.month);
  }

  function isMonthOpen(year, month0) {
    const today = getWarsawToday();
    const curTotal = today.year * 12 + today.month;
    const targetTotal = year * 12 + month0;
    return targetTotal === curTotal || targetTotal === curTotal + 1;
  }

  const monthsNamesGenitive = [
    "stycznia", "lutego", "marca", "kwietnia", "maja", "czerwca",
    "lipca", "sierpnia", "września", "października", "listopada", "grudnia"
  ];

  function formatPolishDate(dateStr) {
    if (!dateStr) return '';
    const parts = dateStr.split('-');
    const year = parseInt(parts[0], 10);
    const month = parseInt(parts[1], 10) - 1;
    const day = parseInt(parts[2], 10);
    const d = new Date(year, month, day);
    const dayName = ["niedziela", "poniedziałek", "wtorek", "środa", "czwartek", "piątek", "sobota"][d.getDay()];
    return `${dayName}, ${day} ${monthsNamesGenitive[month]} ${year}`;
  }

  async function loadMentoringSlots(monthKey = formatMonthKey(currentYear, currentMonth), force = false) {
    if (mentoringSlotsByMonth[monthKey] && !force) return mentoringSlotsByMonth[monthKey];
    try {
      const res = await fetch(`/api/mentoring-slots?month=${encodeURIComponent(monthKey)}`, { cache: 'no-store' });
      const data = await res.json();
      if (data && data.success) {
        mentoringSlotsByMonth[monthKey] = data;
        if (formatMonthKey(currentYear, currentMonth) === monthKey && !selectedMentoringSlot) {
          renderCalendar();
        }
        return data;
      }
    } catch (err) {
      console.warn('Błąd ładowania slotów mentoringu:', err);
    }
    return null;
  }

  function resetWaitlistForm() {
    const formEl = document.getElementById('waitlist-form');
    const successEl = document.getElementById('waitlist-success');
    const btn = document.getElementById('waitlist-btn');
    if (formEl) formEl.style.display = '';
    if (successEl) successEl.style.display = 'none';
    if (btn) btn.disabled = false;
  }

  function updateWaitlistSidebar(isProposal) {
    const label = document.querySelector('.waitlist-label');
    const textarea = document.getElementById('waitlist-note');
    const btn = document.getElementById('waitlist-btn');
    const successMsg = document.getElementById('waitlist-success');

    if (label) {
      label.textContent = isProposal ? 'Własna propozycja terminu' : 'Lista rezerwowa';
    }
    if (textarea) {
      textarea.placeholder = isProposal
        ? 'Napisz, jaki dzień i godzina najbardziej Ci odpowiada...'
        : 'Notatka (opcjonalnie: preferowany dzień, godziny lub temat)...';
    }
    if (btn && !btn.disabled) {
      btn.textContent = isProposal ? 'Wyślij propozycję terminu' : 'Zapisz na listę rezerwową';
    }
    if (successMsg) {
      successMsg.textContent = isProposal
        ? '✓ Dziękujemy! Otrzymaliśmy Twoją propozycję terminu. Skontaktujemy się z Tobą mailowo.'
        : '✓ Zapisano! Powiadomimy Cię e-mailem, gdy zwolni się termin. Twoja notatka została przekazana.';
    }
  }

  function renderCalendar() {
    const monthDisplay = document.getElementById('cal-month-display');
    if (!monthDisplay) return;
    monthDisplay.textContent = `${monthsNames[currentMonth]} ${currentYear}`;

    const today = getWarsawToday();
    const monthKey = formatMonthKey(currentYear, currentMonth);
    const monthOpen = isMonthOpen(currentYear, currentMonth);
    const monthData = mentoringSlotsByMonth[monthKey] || null;
    const holidays = Array.isArray(monthData?.holidays) ? monthData.holidays : [];

    if (monthOpen && !monthData) {
      loadMentoringSlots(monthKey);
    }

    // Blokada powrotu przed bieżący miesiąc
    const prevBtn = document.getElementById('cal-prev-btn');
    if (prevBtn) {
      prevBtn.disabled = isCurrentOrPastMonth(currentYear, currentMonth);
    }

    // Aktualizacja lewego banera oraz bocznego formularza (Propozycja terminu vs Lista rezerwowa)
    const bannerTitle = document.getElementById('mentoring-status-title');
    const bannerDesc = document.getElementById('mentoring-status-desc');
    if (bannerTitle && bannerDesc) {
      if (monthOpen) {
        bannerTitle.innerHTML = `<span class="status-sold-dot" style="background:#059669;box-shadow:0 0 8px rgba(5,150,105,0.5);"></span> Zapisy otwarte (${monthsNames[currentMonth]})`;
        bannerDesc.textContent = `Dostępne wolne sloty na ${monthsNames[currentMonth].toLowerCase()} ${currentYear}. Wybierz dzień od jutra wzwyż lub złóż propozycję.`;
        updateWaitlistSidebar(true);
      } else {
        bannerTitle.innerHTML = '<span class="status-sold-dot" style="opacity:0.4;"></span> Grafik nieotwarty';
        bannerDesc.textContent = `Terminy na ${monthsNames[currentMonth]} ${currentYear} zostaną opublikowane wkrótce.`;
        updateWaitlistSidebar(false);
      }
    }

    const grid = document.getElementById('calendar-days-grid');
    if (!grid) return;
    grid.innerHTML = '';

    const firstDayIndex = new Date(currentYear, currentMonth, 1).getDay();
    const startingCol = (firstDayIndex === 0) ? 6 : firstDayIndex - 1;
    const daysInMonth = new Date(currentYear, currentMonth + 1, 0).getDate();

    // Upewnij się, że selectedDay wskazuje dzień możliwy do wyboru (nie weekend i nie <= dziś)
    const isDaySelectable = (d) => {
      if (d < 1 || d > daysInMonth) return false;
      const dow = new Date(currentYear, currentMonth, d).getDay();
      if (dow === 0 || dow === 6) return false;
      const dStr = formatDateKey(currentYear, currentMonth, d);
      return dStr > today.dateStr;
    };

    if (!isDaySelectable(selectedDay)) {
      let found = null;
      for (let d = 1; d <= daysInMonth; d++) {
        if (isDaySelectable(d)) {
          const dStr = formatDateKey(currentYear, currentMonth, d);
          const hasAvail = monthData?.slots && DAILY_HOURS.some(t => monthData.slots[`${dStr}_${t}`]?.status === 'available');
          if (hasAvail || !found) {
            found = d;
            if (hasAvail) break;
          }
        }
      }
      if (found !== null) selectedDay = found;
    }

    for (let i = 0; i < startingCol; i++) {
      const emptyCell = document.createElement('div');
      emptyCell.className = 'cal-day-cell weekend';
      grid.appendChild(emptyCell);
    }

    for (let day = 1; day <= daysInMonth; day++) {
      const dayDate = new Date(currentYear, currentMonth, day);
      const dayOfWeek = dayDate.getDay();
      const isWeekend = (dayOfWeek === 0 || dayOfWeek === 6);
      const dateStr = formatDateKey(currentYear, currentMonth, day);
      const isPastOrToday = dateStr <= today.dateStr;
      const isHoliday = holidays.includes(day);

      const cell = document.createElement('div');
      const cellClasses = ['cal-day-cell'];

      if (isWeekend) {
        cellClasses.push('weekend');
      } else if (isPastOrToday) {
        cellClasses.push('past-day');
        cell.title = dateStr === today.dateStr
          ? 'Rezerwacja wymaga minimum 1 dnia wyprzedzenia'
          : 'Termin miniony';
      } else if (isHoliday) {
        cellClasses.push('holiday');
        cell.title = 'Dzień świąteczny — brak konsultacji';
      } else if (monthOpen && monthData?.slots) {
        const hasAvailable = DAILY_HOURS.some(time => {
          const id = `${dateStr}_${time}`;
          return monthData.slots[id] && monthData.slots[id].status === 'available';
        });
        cellClasses.push(hasAvailable ? 'has-available-dot' : 'has-sold-dot');
      }

      if (day === selectedDay && !isWeekend && !isPastOrToday) {
        cellClasses.push('active');
      }

      cell.className = cellClasses.join(' ');
      cell.textContent = day;

      if (!isWeekend && !isPastOrToday) {
        cell.onclick = () => {
          selectedDay = day;
          renderCalendar();
          renderSlots(dayDate);
        };
      }

      grid.appendChild(cell);
    }

    renderSlots(new Date(currentYear, currentMonth, selectedDay));
  }

  function renderSlots(dateObj) {
    const dayOfWeek = dateObj.getDay();
    const dayName = daysNamesShort[dayOfWeek];
    const dayNum = dateObj.getDate();
    const mName = monthsShort[dateObj.getMonth()];

    const label = document.getElementById('selected-date-label');
    if (label) {
      label.textContent = `${dayName} ${dayNum} ${mName}`;
    }

    const container = document.getElementById('slots-container');
    const noteText = document.getElementById('slots-note-text');
    if (!container) return;
    container.innerHTML = '';

    const today = getWarsawToday();
    const monthKey = formatMonthKey(currentYear, currentMonth);
    const dateStr = formatDateKey(currentYear, currentMonth, dayNum);
    const monthOpen = isMonthOpen(currentYear, currentMonth);
    const monthData = mentoringSlotsByMonth[monthKey] || null;
    const holidays = Array.isArray(monthData?.holidays) ? monthData.holidays : [];

    if (!monthOpen) {
      container.innerHTML = `
        <div class="slots-unopened-view">
          <span class="slots-unopened-badge">Grafik nieotwarty</span>
          <p class="slots-unopened-text">
            Terminy na <strong>${monthsNames[currentMonth]} ${currentYear}</strong> nie zostały jeszcze udostępnione do rezerwacji.
          </p>
          <p class="slots-unopened-text" style="font-size:11px; opacity:0.8;">
            Kalendarz obejmuje zawsze bieżący oraz kolejny miesiąc. Możesz zapisać się na listę rezerwową po lewej.
          </p>
        </div>
      `;
      if (noteText) noteText.style.display = 'none';
      return;
    }

    if (dateStr <= today.dateStr) {
      container.innerHTML = `
        <div class="slots-unopened-view">
          <span class="slots-unopened-badge">Termin niedostępny</span>
          <p class="slots-unopened-text">
            Konsultacje można rezerwować najwcześniej od kolejnego dnia roboczego (wymagane minimum 1 dzień wyprzedzenia).
          </p>
        </div>
      `;
      if (noteText) noteText.style.display = 'none';
      return;
    }

    if (holidays.includes(dayNum)) {
      container.innerHTML = `
        <div class="slots-unopened-view">
          <span class="slots-unopened-badge" style="background: rgba(234, 88, 12, 0.1); color: #ea580c; border: 1px solid rgba(234, 88, 12, 0.25);">Dzień świąteczny</span>
          <p class="slots-unopened-text">
            W dniach świątecznych nie prowadzimy sesji konsultacyjnych.
          </p>
          <p class="slots-unopened-text" style="font-size:11px; opacity:0.8;">
            Wybierz inny dostępny dzień w kalendarzu lub złóż własną propozycję terminu.
          </p>
        </div>
      `;
      if (noteText) noteText.style.display = 'none';
      return;
    }

    const hours = Array.isArray(monthData?.dailyHours) ? monthData.dailyHours : DAILY_HOURS;
    let availableCount = 0;

    hours.forEach(time => {
      const slotId = `${dateStr}_${time}`;
      const slotData = monthData?.slots ? monthData.slots[slotId] : null;
      const isAvailable = Boolean(slotData && slotData.status === 'available');

      if (isAvailable) {
        availableCount++;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'slot-item-available';
        btn.innerHTML = `
          <span class="slot-time-text">${time}</span>
          <span class="slot-badge-available">Zarezerwuj →</span>
        `;
        btn.onclick = () => {
          window.startMentoringReservation(slotId, dateStr, time);
        };
        container.appendChild(btn);
      } else {
        const item = document.createElement('div');
        item.className = 'slot-item-booked';
        item.innerHTML = `
          <span class="slot-time-text">${time}</span>
          <span class="slot-badge-sold">WYKUPIONE</span>
        `;
        container.appendChild(item);
      }
    });

    if (noteText) {
      noteText.style.display = 'block';
      if (!monthData) {
        noteText.textContent = 'Ładowanie dostępnych terminów...';
      } else if (availableCount > 0) {
        noteText.textContent = `Dostępne terminy w tym dniu: ${availableCount}. Kliknij „Zarezerwuj →”, aby przejść do płatności.`;
      } else {
        noteText.textContent = 'Wszystkie godziny w tym dniu są wykupione. Możesz wybrać inny dzień lub złożyć własną propozycję.';
      }
    }
  }

  window.changeBookingMonth = function (delta) {
    if (delta < 0 && isCurrentOrPastMonth(currentYear, currentMonth)) {
      return;
    }

    currentMonth += delta;
    if (currentMonth > 11) {
      currentMonth = 0;
      currentYear++;
    } else if (currentMonth < 0) {
      currentMonth = 11;
      currentYear--;
    }
    selectedDay = 1;
    resetWaitlistForm();
    const monthKey = formatMonthKey(currentYear, currentMonth);
    if (isMonthOpen(currentYear, currentMonth)) {
      loadMentoringSlots(monthKey);
    }
    renderCalendar();
  };

  function clearActiveCouponUI() {
    activeCoupon = null;
    const couponInput = document.getElementById('ws-coupon-input');
    const couponFeedback = document.getElementById('ws-coupon-feedback');
    const couponGroup = document.getElementById('couponGroup');
    if (couponGroup) couponGroup.classList.remove('has-coupon');
    if (couponInput) couponInput.value = '';
    if (couponFeedback) {
      couponFeedback.className = 'coupon-feedback';
      couponFeedback.textContent = '';
    }
  }

  window.switchBookingTab = function (tab) {
    document.querySelectorAll('.event-type-btn').forEach(b => b.classList.remove('active'));

    const mentoringView = document.getElementById('mentoring-view');
    const workshopView = document.getElementById('workshop-view');
    const mentoringTitle = document.getElementById('mentoring-active-title');
    const groupHeader = document.querySelector('.workshop-group-header');
    const selector = document.querySelector('.event-type-selector');

    if (!mentoringView || !workshopView) return;

    if (tab === 'warsztaty' || tab === 'workshops') {
      if (bookingContext !== 'workshop') clearActiveCouponUI();
      bookingContext = 'workshop';
      selectedMentoringSlot = null;
      const b = document.getElementById('btn-opt3');
      if (b) b.classList.add('active');
      mentoringView.classList.add('hidden');
      workshopView.classList.add('visible');
      if (groupHeader) groupHeader.style.display = '';
      if (selector) selector.style.display = '';

      // Przywróć harmonogram warsztatów
      syncWorkshopGroupUI(activeGroup);
      loadWorkshopGroups();

      goToStep1();
      updatePriceDisplay();
    } else if (tab === 'kariera' || tab === 'career') {
      if (bookingContext !== 'mentoring') clearActiveCouponUI();
      bookingContext = 'mentoring';
      selectedMentoringSlot = null;
      const b = document.getElementById('btn-opt2');
      if (b) b.classList.add('active');
      workshopView.classList.remove('visible');
      mentoringView.classList.remove('hidden');
      if (selector) selector.style.display = '';
      if (mentoringTitle) mentoringTitle.textContent = 'Mentoring kariery';
      resetWaitlistForm();
      loadMentoringSlots(formatMonthKey(currentYear, currentMonth));
      renderCalendar();
    } else {
      if (bookingContext !== 'mentoring') clearActiveCouponUI();
      bookingContext = 'mentoring';
      selectedMentoringSlot = null;
      const b = document.getElementById('btn-opt1');
      if (b) b.classList.add('active');
      workshopView.classList.remove('visible');
      mentoringView.classList.remove('hidden');
      if (selector) selector.style.display = '';
      if (mentoringTitle) mentoringTitle.textContent = 'Mentoring biznesowy';
      resetWaitlistForm();
      loadMentoringSlots(formatMonthKey(currentYear, currentMonth));
      renderCalendar();
    }
  };

  // Rozpoczęcie rezerwacji mentoringu 1:1 (wspólne 2-krokowe flow z warsztatami)
  window.startMentoringReservation = function (slotId, dateStr, time) {
    bookingContext = 'mentoring';
    const activeTitle = document.getElementById('mentoring-active-title')?.textContent || 'Mentoring biznesowy';

    selectedMentoringSlot = {
      slotId,
      dateStr,
      time,
      title: activeTitle,
      basePrice: 400
    };

    clearActiveCouponUI();

    const mentoringView = document.getElementById('mentoring-view');
    const workshopView = document.getElementById('workshop-view');
    const groupHeader = document.querySelector('.workshop-group-header');
    const selector = document.querySelector('.event-type-selector');

    if (mentoringView) mentoringView.classList.add('hidden');
    if (workshopView) workshopView.classList.add('visible');
    if (groupHeader) groupHeader.style.display = 'none';
    if (selector) selector.style.display = '';

    // Aktualizacja lewej kolumny Kroku 1
    const scheduleTitle = document.getElementById('ws-schedule-title');
    const scheduleList = document.getElementById('ws-schedule-list');
    if (scheduleTitle) scheduleTitle.textContent = 'Wybrany termin sesji 1:1';

    const formattedDate = formatPolishDate(dateStr);

    if (scheduleList) {
      scheduleList.innerHTML = `
        <div style="margin-bottom: 14px;">
          <button type="button" class="btn-back-step1" style="visibility: visible; margin-bottom: 12px; padding: 0;" onclick="cancelMentoringToCalendar()">
            <span>←</span>
            <span>Wróć do kalendarza</span>
          </button>
          <div style="display: flex; align-items: center; gap: 8px; margin-bottom: 8px;">
            <span class="step2-badge-event" style="background: rgba(15, 23, 42, 0.08); color: #0f172a; border: 1px solid rgba(15, 23, 42, 0.15); padding: 3px 8px; border-radius: 4px; font-size: 10px; font-weight: 700; text-transform: uppercase;">Sesja 1:1</span>
            <h4 style="font-size: 15px; font-weight: 700; color: #0f172a; margin: 0;">${selectedMentoringSlot.title}</h4>
          </div>
          <div style="font-size: 12px; color: #475569; display: flex; flex-direction: column; gap: 6px; line-height: 1.5;">
            <div>📅 <strong>${formattedDate}, godz. ${time}</strong></div>
            <div>⏱ Czas trwania: <strong>90 minut (1h 30m)</strong></div>
            <div>💻 Format: <strong>Spotkanie online 1:1 (Google Meet / Cal Video)</strong></div>
            <div>👤 Prowadzący: <strong>Łukasz Poruszek</strong> (Konsultacje strategiczne)</div>
          </div>
        </div>
        <p class="workshop-note">
          Indywidualne szkolenie i konsultacje 1:1. Po opłaceniu rezerwacji otrzymasz bezpośredni link do pokoju wideo oraz możliwość przesłania materiałów przed spotkaniem.
        </p>
      `;
    }

    goToStep1();
    updatePriceDisplay();
  };

  window.cancelMentoringToCalendar = function () {
    bookingContext = 'mentoring';
    selectedMentoringSlot = null;

    const mentoringView = document.getElementById('mentoring-view');
    const workshopView = document.getElementById('workshop-view');
    const groupHeader = document.querySelector('.workshop-group-header');
    const selector = document.querySelector('.event-type-selector');

    if (workshopView) workshopView.classList.remove('visible');
    if (mentoringView) mentoringView.classList.remove('hidden');
    if (groupHeader) groupHeader.style.display = '';
    if (selector) selector.style.display = '';

    renderCalendar();
  };

  // -------------------------------------------------------------
  // DANE WARSZTATÓW, GRUPY I KODY RABATOWE
  // -------------------------------------------------------------
  const WORKSHOP_BASE_PRICE = 1200;
  let activeCoupon = null;
  let activeGroup = 'january';

  const WORKSHOP_GROUPS = {
    january: {
      name: 'Grupa styczniowa I',
      label: 'Grupa styczniowa I (start 12.01.2027, 19:00)',
      startTime: '19:00',
      scheduleTitle: 'Harmonogram cyklu (wtorki 19:00 – 21:00)',
      status: 'Status: Zapisy otwarte',
      closed: false,
      sessions: [
        { num: '01', date: '12 stycznia 2027', time: '19:00 – 21:00 (Start cyklu)' },
        { num: '02', date: '19 stycznia 2027', time: '19:00 – 21:00' },
        { num: '03', date: '26 stycznia 2027', time: '19:00 – 21:00' },
        { num: '04', date: '2 lutego 2027', time: '19:00 – 21:00' },
        { num: '05', date: '9 lutego 2027', time: '19:00 – 21:00' },
        { num: '06', date: '16 lutego 2027', time: '19:00 – 21:00 (Finał)' }
      ]
    },
    january2: {
      name: 'Grupa styczniowa II',
      label: 'Grupa styczniowa II (start 13.01.2027, 19:00)',
      startTime: '19:00',
      scheduleTitle: 'Harmonogram cyklu (środy 19:00 – 21:00)',
      status: 'Status: Zapisy otwarte',
      closed: false,
      sessions: [
        { num: '01', date: '13 stycznia 2027', time: '19:00 – 21:00 (Start cyklu)' },
        { num: '02', date: '20 stycznia 2027', time: '19:00 – 21:00' },
        { num: '03', date: '27 stycznia 2027', time: '19:00 – 21:00' },
        { num: '04', date: '3 lutego 2027', time: '19:00 – 21:00' },
        { num: '05', date: '10 lutego 2027', time: '19:00 – 21:00' },
        { num: '06', date: '17 lutego 2027', time: '19:00 – 21:00 (Finał)' }
      ]
    },
    january3: {
      name: 'Grupa styczniowa III',
      label: 'Grupa styczniowa III (start 14.01.2027, 19:00)',
      startTime: '19:00',
      scheduleTitle: 'Harmonogram cyklu (czwartki 19:00 – 21:00)',
      status: 'Status: Zapisy otwarte',
      closed: false,
      sessions: [
        { num: '01', date: '14 stycznia 2027', time: '19:00 – 21:00 (Start cyklu)' },
        { num: '02', date: '21 stycznia 2027', time: '19:00 – 21:00' },
        { num: '03', date: '28 stycznia 2027', time: '19:00 – 21:00' },
        { num: '04', date: '4 lutego 2027', time: '19:00 – 21:00' },
        { num: '05', date: '11 lutego 2027', time: '19:00 – 21:00' },
        { num: '06', date: '18 lutego 2027', time: '19:00 – 21:00 (Finał)' }
      ]
    }
  };

  const GROUP_PILL_IDS = {
    january: 'ws-pill-jan',
    january2: 'ws-pill-jan2',
    january3: 'ws-pill-jan3'
  };

  const GROUP_BADGE_IDS = {
    january: 'ws-badge-jan',
    january2: 'ws-badge-jan2',
    january3: 'ws-badge-jan3'
  };

  function renderWorkshopPills(selectedGroupId) {
    Object.entries(GROUP_PILL_IDS).forEach(([id, elId]) => {
      const pill = document.getElementById(elId);
      const grp = WORKSHOP_GROUPS[id];
      if (!pill || !grp) return;

      const isActive = id === selectedGroupId;
      const isClosed = Boolean(grp.closed);
      const isLastSeat = Boolean(grp.isLastSeat) && !isClosed;

      pill.classList.toggle('active', isActive);
      pill.classList.toggle('is-closed', isClosed);
      pill.classList.toggle('is-last-seat', isLastSeat);
      pill.setAttribute('aria-checked', isActive ? 'true' : 'false');

      const badge = document.getElementById(GROUP_BADGE_IDS[id]);
      if (badge) {
        badge.className = 'wg-badge';
        if (grp.manualClosed) {
          badge.classList.add('wg-badge-closed');
          badge.textContent = 'Zamknięta';
        } else if (grp.isFull || isClosed) {
          badge.classList.add('wg-badge-closed');
          badge.textContent = 'Brak miejsc';
        } else if (isLastSeat) {
          badge.classList.add('wg-badge-urgent');
          badge.textContent = '1 miejsce';
        } else {
          badge.classList.add('wg-badge-open');
          badge.textContent = 'Otwarta';
        }
      }
    });
  }

  function syncWorkshopGroupUI(groupId) {
    const group = WORKSHOP_GROUPS[groupId] || WORKSHOP_GROUPS.january;
    renderWorkshopPills(groupId);

    const scheduleTitle = document.getElementById('ws-schedule-title');
    if (scheduleTitle) scheduleTitle.textContent = group.scheduleTitle;

    const scheduleList = document.getElementById('ws-schedule-list');
    if (scheduleList) {
      scheduleList.innerHTML = group.sessions.map(s => `
        <div class="schedule-item">
          <span class="schedule-date"><span class="schedule-num">${s.num}</span> ${s.date}</span>
          <span class="schedule-time">${s.time}</span>
        </div>
      `).join('');
    }

    const statusTag = document.getElementById('ws-group-status');
    if (statusTag) {
      statusTag.textContent = group.status;
      statusTag.classList.toggle('is-closed', Boolean(group.closed));
      statusTag.classList.toggle('is-last-seat', Boolean(group.isLastSeat) && !group.closed);
    }

    const isClosed = Boolean(group.closed) && bookingContext === 'workshop';
    const emailInput = document.getElementById('ws-email');
    const couponInput = document.getElementById('ws-coupon-input');
    const couponBtn = document.getElementById('ws-coupon-btn');
    const submitBtn = document.getElementById('ws-submit-btn');
    if (emailInput) emailInput.disabled = isClosed;
    if (couponInput) couponInput.disabled = isClosed;
    if (couponBtn) couponBtn.disabled = isClosed;
    if (submitBtn) submitBtn.disabled = isClosed;

    updatePriceDisplay();

    if (typeof updateStep2Summary === 'function' && currentStep === 2) {
      updateStep2Summary();
    }
  }

  async function loadWorkshopGroups() {
    try {
      const res = await fetch('/api/workshop-groups', { cache: 'no-store' });
      const data = await res.json();
      if (!res.ok || !data.groups) return;

      for (const [id, srv] of Object.entries(data.groups)) {
        if (!WORKSHOP_GROUPS[id]) continue;
        WORKSHOP_GROUPS[id].remainingSeats = srv.remainingSeats;
        WORKSHOP_GROUPS[id].isFull = Boolean(srv.isFull);
        WORKSHOP_GROUPS[id].isLastSeat = Boolean(srv.isLastSeat);
        WORKSHOP_GROUPS[id].manualClosed = Boolean(srv.manualClosed);
        WORKSHOP_GROUPS[id].closed = Boolean(srv.closed);
        if (srv.statusText) {
          WORKSHOP_GROUPS[id].status = srv.statusText;
        }
      }

      if (WORKSHOP_GROUPS[activeGroup]?.closed) {
        const firstOpen = Object.keys(WORKSHOP_GROUPS).find(id => !WORKSHOP_GROUPS[id].closed);
        if (firstOpen) activeGroup = firstOpen;
      }

      if (bookingContext === 'workshop') {
        if (WORKSHOP_GROUPS[activeGroup]?.closed && currentStep === 2) {
          goToStep1();
        }
        syncWorkshopGroupUI(activeGroup);
      } else {
        renderWorkshopPills(activeGroup);
      }
    } catch (e) {
      console.warn('Nie udało się pobrać dostępności grup warsztatowych:', e);
    }
  }

  // PRZEŁĄCZANIE GRUPY WARSZTATOWEJ
  window.switchWorkshopGroup = function (groupId) {
    if (!WORKSHOP_GROUPS[groupId]) return;
    activeGroup = groupId;
    if (WORKSHOP_GROUPS[groupId].closed && currentStep === 2 && bookingContext === 'workshop') {
      goToStep1();
    }
    syncWorkshopGroupUI(groupId);
  };

  // ROZWIJANIE POLA KODU RABATOWEGO
  window.toggleCouponBox = function () {
    const box = document.getElementById('couponBox');
    const btnText = document.getElementById('couponToggleText');
    if (!box) return;
    const isOpen = box.classList.toggle('is-open');
    if (btnText) {
      btnText.textContent = isOpen ? '✕ Zamknij kod rabatowy' : '+ Masz kod rabatowy?';
    }
    if (isOpen) {
      const input = document.getElementById('ws-coupon-input');
      if (input) input.focus();
    }
  };

  let activePaymentMode = 'bank_transfer';

  // Pobierz aktywny tryb płatności z serwera (Paynow vs Przelew bankowy)
  try {
    fetch('/api/payment-config')
      .then(res => res.json())
      .then(cfg => {
        if (cfg && cfg.mode) {
          activePaymentMode = cfg.mode;
          updatePriceDisplay();
        }
      })
      .catch(() => {});
  } catch (e) {}

  function escapeHtml(str) {
    if (str === null || str === undefined) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  // Pomocnicza funkcja kopiowania do schowka
  window.copyTransferText = function (btn, text) {
    if (!text || text === 'undefined' || text === 'null') return;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(() => {
        const orig = btn.textContent;
        btn.textContent = '✓ Skopiowano';
        btn.classList.add('copied');
        setTimeout(() => {
          btn.textContent = orig;
          btn.classList.remove('copied');
        }, 2000);
      }).catch(() => fallbackCopy(btn, text));
    } else {
      fallbackCopy(btn, text);
    }
  };

  function fallbackCopy(btn, text) {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    document.body.removeChild(ta);
    const orig = btn.textContent;
    btn.textContent = '✓ Skopiowano';
    btn.classList.add('copied');
    setTimeout(() => {
      btn.textContent = orig;
      btn.classList.remove('copied');
    }, 2000);
  }

  // PRZELICZANIE KWOT I AKTUALIZACJA PODSUMOWANIA
  function updatePriceDisplay() {
    const isMentoring = (bookingContext === 'mentoring');
    const currentBasePrice = isMentoring ? 400 : WORKSHOP_BASE_PRICE;
    let discountAmount = 0;
    let finalPrice = currentBasePrice;

    if (activeCoupon) {
      discountAmount = Math.round(currentBasePrice * (activeCoupon.percent / 100));
      finalPrice = Math.max(0, currentBasePrice - discountAmount);
    }

    const basePriceEl = document.getElementById('ws-base-price');
    const discountRow = document.getElementById('ws-discount-row');
    const discountLabel = document.getElementById('ws-discount-label');
    const discountAmountEl = document.getElementById('ws-discount-amount');
    const totalAmountEl = document.getElementById('ws-total-amount');
    const submitBtnText = document.getElementById('ws-submit-btn-text');
    const paynowBadge = document.getElementById('ws-paynow-badge');

    if (basePriceEl) {
      basePriceEl.textContent = `${currentBasePrice.toLocaleString('pl-PL')} PLN`;
    }
    if (discountRow) {
      discountRow.classList.toggle('visible', Boolean(activeCoupon));
    }
    if (discountLabel && activeCoupon) {
      discountLabel.textContent = `Rabat (${activeCoupon.code}):`;
    }
    if (discountAmountEl && activeCoupon) {
      discountAmountEl.textContent = `-${discountAmount.toLocaleString('pl-PL')} PLN (${activeCoupon.percent}%)`;
    }
    if (totalAmountEl) {
      totalAmountEl.textContent = `${finalPrice.toLocaleString('pl-PL')} PLN`;
    }

    if (submitBtnText) {
      if (!isMentoring && WORKSHOP_GROUPS[activeGroup]?.closed) {
        submitBtnText.textContent = 'Zapisy na tę grupę są zamknięte';
      } else if (finalPrice === 0) {
        submitBtnText.textContent = 'Zatwierdź bezpłatną rezerwację (0 PLN)';
      } else {
        submitBtnText.textContent = `Zarezerwuj i przejdź do płatności (${finalPrice.toLocaleString('pl-PL')} PLN)`;
      }
    }

    if (paynowBadge) {
      if (finalPrice === 0) {
        paynowBadge.style.display = 'none';
      } else {
        paynowBadge.style.display = 'flex';
        const badgeSpan = paynowBadge.querySelector('span:last-child');
        if (badgeSpan) {
          if (activePaymentMode === 'paynow') {
            badgeSpan.textContent = 'Bezpieczna płatność online przez Paynow (BLIK, szybki przelew, karta)';
          } else {
            badgeSpan.textContent = 'Płatność przelewem / kodem QR dla aplikacji bankowych (BLIK / mBank)';
          }
        }
      }
    }

    if (typeof updateStep2Summary === 'function' && currentStep === 2) {
      updateStep2Summary();
    }
  }

  // ZASTOSOWANIE KODU RABATOWEGO (BEZPIECZNA WALIDACJA PO STRONIE SERWERA)
  window.applyCoupon = async function () {
    const input = document.getElementById('ws-coupon-input');
    const feedback = document.getElementById('ws-coupon-feedback');
    const applyBtn = document.getElementById('ws-coupon-btn');
    const couponGroup = document.getElementById('couponGroup');
    if (!input) return;
    let code = input.value.trim().toUpperCase();
    if (code === 'SWIETA') {
      code = 'ŚWIĘTA';
      input.value = code;
    }

    if (!code) {
      activeCoupon = null;
      if (couponGroup) couponGroup.classList.remove('has-coupon');
      if (feedback) {
        feedback.className = 'coupon-feedback';
        feedback.textContent = '';
      }
      updatePriceDisplay();
      return;
    }

    if (feedback) {
      feedback.className = 'coupon-feedback';
      feedback.textContent = 'Sprawdzam kod...';
    }
    if (applyBtn) applyBtn.disabled = true;

    try {
      const res = await fetch('/api/validate-coupon', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code, context: bookingContext })
      });
      const data = await res.json();

      if (res.ok && data.valid) {
        activeCoupon = {
          code: data.code,
          percent: data.discountPercent,
          label: data.label || `-${data.discountPercent}% (${data.discountPercent === 100 ? 'Bezpłatny dostęp' : 'Rabat partnerski'})`
        };
        if (couponGroup) couponGroup.classList.add('has-coupon');
        if (window.trackFunnelEvent) {
          window.trackFunnelEvent('apply_coupon', { coupon: data.code, discount_percent: data.discountPercent, item_category: bookingContext, valid: true });
        }
        if (feedback) {
          feedback.className = 'coupon-feedback success';
          feedback.innerHTML = `✓ Naliczono zniżkę: <strong>${activeCoupon.label}</strong>`;
        }
      } else {
        activeCoupon = null;
        if (couponGroup) couponGroup.classList.remove('has-coupon');
        if (window.trackFunnelEvent) {
          window.trackFunnelEvent('apply_coupon', { coupon: code, item_category: bookingContext, valid: false });
        }
        if (feedback) {
          feedback.className = 'coupon-feedback error';
          feedback.textContent = `✕ ${data.error || 'Nieprawidłowy kod rabatowy.'}`;
        }
      }
    } catch (err) {
      console.error('Błąd walidacji kodu rabatowego:', err);
      activeCoupon = null;
      if (couponGroup) couponGroup.classList.remove('has-coupon');
      if (feedback) {
        feedback.className = 'coupon-feedback error';
        feedback.textContent = '✕ Błąd połączenia przy sprawdzaniu kodu.';
      }
    } finally {
      if (applyBtn) applyBtn.disabled = false;
      updatePriceDisplay();
    }
  };

  // -------------------------------------------------------------
  // ZARZĄDZANIE KROKAMI: KROK 1 (SZYBKI START) -> KROK 2 (FAKTURA & PŁATNOŚĆ)
  // -------------------------------------------------------------
  let currentStep = 1;
  let currentReservationEmail = '';
  let step2BuyerType = 'individual'; // 'individual' | 'company'
  let verifiedCompanyData = null;
  let nipDebounceTimer = null;

  window.handleStep1Submit = function (e) {
    if (e && e.preventDefault) e.preventDefault();
    if (bookingContext === 'workshop' && WORKSHOP_GROUPS[activeGroup]?.closed) return;
    const emailInput = document.getElementById('ws-email');
    if (!emailInput) return;
    const email = emailInput.value.trim();
    if (!email || !email.includes('@')) {
      emailInput.focus();
      return;
    }

    currentReservationEmail = email;
    goToStep2();
  };

  // Kompatybilność wsteczna
  window.handleWorkshopSubmit = function (e) {
    window.handleStep1Submit(e);
  };

  window.goToStep2 = function () {
    currentStep = 2;
    const emailInput = document.getElementById('ws-email');
    if (emailInput && emailInput.value && !currentReservationEmail) {
      currentReservationEmail = emailInput.value.trim();
    }
    const step1El = document.getElementById('workshop-step-1');
    const step2El = document.getElementById('workshop-step-2');
    const container = document.getElementById('workshop-view') || document.querySelector('.workshop-container');
    const selector = document.querySelector('.event-type-selector');
    const groupHeader = document.querySelector('.workshop-group-header');

    if (selector) selector.style.display = 'none';
    if (groupHeader) groupHeader.style.display = 'none';

    const formView = document.getElementById('ws2-invoice-form-view');
    const paymentBox = document.getElementById('ws2-payment-box');
    const navPill = document.querySelector('.step2-nav-pill');
    const backBtn = document.querySelector('.btn-back-step1');

    if (navPill) navPill.textContent = 'Krok 2 z 2 • Dane do faktury i płatność';
    if (backBtn) backBtn.style.visibility = 'visible';
    if (formView) formView.style.display = '';
    if (paymentBox) paymentBox.style.display = 'none';

    if (step1El) step1El.style.display = 'none';
    if (step2El) step2El.style.display = 'flex';

    updateStep2Summary();
    if (container) container.scrollTop = 0;
    if (window.trackFunnelEvent) {
      window.trackFunnelEvent('begin_checkout', {
        item_category: bookingContext,
        coupon: activeCoupon ? activeCoupon.code : ''
      });
    }
  };

  window.goToStep1 = function () {
    currentStep = 1;
    const step1El = document.getElementById('workshop-step-1');
    const step2El = document.getElementById('workshop-step-2');
    const container = document.getElementById('workshop-view') || document.querySelector('.workshop-container');
    const selector = document.querySelector('.event-type-selector');
    const groupHeader = document.querySelector('.workshop-group-header');
    const formView = document.getElementById('ws2-invoice-form-view');
    const paymentBox = document.getElementById('ws2-payment-box');
    const navPill = document.querySelector('.step2-nav-pill');
    const backBtn = document.querySelector('.btn-back-step1');

    if (selector) selector.style.display = '';
    if (groupHeader) groupHeader.style.display = (bookingContext === 'workshop') ? '' : 'none';

    if (navPill) navPill.textContent = 'Krok 2 z 2 • Dane do faktury i płatność';
    if (backBtn) backBtn.style.visibility = 'visible';
    if (formView) formView.style.display = '';
    if (paymentBox) paymentBox.style.display = 'none';

    if (step2El) step2El.style.display = 'none';
    if (step1El) step1El.style.display = 'grid';

    if (container) container.scrollTop = 0;
  };

  function updateStep2Summary() {
    const isMentoring = (bookingContext === 'mentoring');
    const currentBasePrice = isMentoring ? 400 : WORKSHOP_BASE_PRICE;
    let discountAmount = 0;
    let finalPrice = currentBasePrice;

    if (activeCoupon) {
      discountAmount = Math.round(currentBasePrice * (activeCoupon.percent / 100));
      finalPrice = Math.max(0, currentBasePrice - discountAmount);
    }

    const netPrice = (finalPrice / 1.23).toFixed(2);
    const vatPrice = (finalPrice - parseFloat(netPrice)).toFixed(2);

    const badgeEvent = document.querySelector('.step2-summary-col .step2-badge-event');
    const eventTitle = document.querySelector('.step2-summary-col .step2-event-title');
    const summaryGroup = document.getElementById('ws2-summary-group');
    const summaryEmail = document.getElementById('ws2-summary-email');
    const finBase = document.getElementById('ws2-fin-base');
    const finDiscountRow = document.getElementById('ws2-fin-discount-row');
    const finDiscountLabel = document.getElementById('ws2-fin-discount-label');
    const finDiscountVal = document.getElementById('ws2-fin-discount-val');
    const finNet = document.getElementById('ws2-fin-net');
    const finVat = document.getElementById('ws2-fin-vat');
    const finTotal = document.getElementById('ws2-fin-total');
    const submitBtnText = document.getElementById('ws2-submit-btn-text');

    const guaranteeItems = document.querySelectorAll('.step2-guarantee-item span:last-child');

    if (isMentoring && selectedMentoringSlot) {
      if (badgeEvent) badgeEvent.textContent = 'Mentoring 1:1';
      if (eventTitle) eventTitle.textContent = selectedMentoringSlot.title;
      if (summaryGroup) {
        summaryGroup.textContent = `${formatPolishDate(selectedMentoringSlot.dateStr)}, godz. ${selectedMentoringSlot.time} (90 min)`;
      }
      if (guaranteeItems && guaranteeItems.length >= 3) {
        guaranteeItems[2].textContent = 'Indywidualna sesja 1:1 dopasowana do Twoich celów';
      }
    } else {
      const selectedGroupData = WORKSHOP_GROUPS[activeGroup] || WORKSHOP_GROUPS.january;
      if (badgeEvent) badgeEvent.textContent = 'Warsztaty AI';
      if (eventTitle) eventTitle.textContent = 'Cykl 6 spotkań online na żywo';
      if (summaryGroup) {
        const firstDate = (selectedGroupData.sessions && selectedGroupData.sessions[0]) ? selectedGroupData.sessions[0].date : '';
        const startTime = selectedGroupData.startTime || '19:00';
        summaryGroup.textContent = firstDate
          ? `${selectedGroupData.name} (start ${firstDate}, ${startTime})`
          : selectedGroupData.label;
      }
      if (guaranteeItems && guaranteeItems.length >= 3) {
        guaranteeItems[2].textContent = 'Dostęp do nagrań i materiałów warsztatowych';
      }
    }

    if (summaryEmail) summaryEmail.textContent = currentReservationEmail || '—';
    if (finBase) finBase.textContent = `${currentBasePrice.toLocaleString('pl-PL')},00 PLN`;

    if (finDiscountRow) {
      finDiscountRow.style.display = activeCoupon ? 'flex' : 'none';
      if (activeCoupon && finDiscountLabel) finDiscountLabel.textContent = `Rabat (${activeCoupon.code}):`;
      if (activeCoupon && finDiscountVal) finDiscountVal.textContent = `-${discountAmount.toLocaleString('pl-PL')},00 PLN (${activeCoupon.percent}%)`;
    }

    if (finNet) finNet.textContent = `${parseFloat(netPrice).toLocaleString('pl-PL', { minimumFractionDigits: 2 })} PLN`;
    if (finVat) finVat.textContent = `${parseFloat(vatPrice).toLocaleString('pl-PL', { minimumFractionDigits: 2 })} PLN`;
    if (finTotal) finTotal.textContent = `${finalPrice.toLocaleString('pl-PL')},00 PLN`;

    if (submitBtnText) {
      if (finalPrice === 0) {
        submitBtnText.textContent = 'Zatwierdź bezpłatną rezerwację (0 PLN)';
      } else if (activePaymentMode === 'paynow') {
        submitBtnText.textContent = `Zatwierdź i przejdź do Paynow (${finalPrice.toLocaleString('pl-PL')} PLN)`;
      } else {
        submitBtnText.textContent = `Zatwierdź dane i przejdź do płatności (${finalPrice.toLocaleString('pl-PL')} PLN)`;
      }
    }
  }

  // PRZEŁĄCZANIE OSOBA PRYWATNA / FIRMA W KROKU 2 (JEDNOLITA SIATKA)
  window.setStep2BuyerType = function (type) {
    step2BuyerType = type;
    const btnInd = document.getElementById('ws2-type-ind');
    const btnComp = document.getElementById('ws2-type-comp');
    const nipInput = document.getElementById('ws2-nip');
    const nipHint = document.getElementById('ws2-nip-hint');
    const labelNip = document.getElementById('ws2-label-nip');
    const labelName = document.getElementById('ws2-label-name');
    const inputName = document.getElementById('ws2-name');
    const labelStreet = document.getElementById('ws2-label-street');
    const card = document.getElementById('ws2-company-card');

    if (btnInd) btnInd.classList.toggle('active', type === 'individual');
    if (btnComp) btnComp.classList.toggle('active', type === 'company');

    if (type === 'individual') {
      if (nipInput) {
        nipInput.disabled = true;
        nipInput.value = '';
        nipInput.placeholder = 'Nie dotyczy (osoba prywatna)';
      }
      if (nipHint) {
        nipHint.textContent = 'Nie dotyczy';
        nipHint.style.color = '#94a3b8';
      }
      if (labelName) labelName.textContent = 'Imię i nazwisko';
      if (inputName) inputName.placeholder = 'np. Jan Kowalski';
      if (labelStreet) labelStreet.textContent = 'Ulica i numer zamieszkania';
      if (card) card.style.display = 'none';
    } else {
      if (nipInput) {
        nipInput.disabled = false;
        nipInput.placeholder = 'Wpisz 10 cyfr NIP firmy (pobierze dane z MF)...';
        if (!nipInput.value && verifiedCompanyData && verifiedCompanyData.nip) {
          nipInput.value = verifiedCompanyData.nip;
        }
      }
      if (nipHint) {
        nipHint.textContent = 'Wymagany do faktury';
        nipHint.style.color = '#059669';
      }
      if (labelName) labelName.textContent = 'Pełna nazwa firmy';
      if (inputName) inputName.placeholder = 'np. Acme Sp. z o.o.';
      if (labelStreet) labelStreet.textContent = 'Ulica i numer siedziby';
      if (verifiedCompanyData && card) {
        card.style.display = 'flex';
      }
    }

    const consumerWaiver = document.getElementById('ws2-consumer-waiver');
    const consentExecutionInput = document.getElementById('ws2-consent-execution');
    if (consumerWaiver) {
      consumerWaiver.style.display = (type === 'individual') ? 'flex' : 'none';
    }
    if (consentExecutionInput) {
      consentExecutionInput.required = (type === 'individual');
      if (type !== 'individual') {
        consentExecutionInput.classList.remove('checkbox-error');
      }
    }
  };

  // OBSŁUGA NIP W KROKU 2 (BIAŁA LISTA MF)
  window.handleStep2NipInput = function (rawVal) {
    const cleanNip = String(rawVal || '').replace(/\D/g, '');
    const spinner = document.getElementById('ws2-nip-spinner');
    const card = document.getElementById('ws2-company-card');

    clearTimeout(nipDebounceTimer);

    if (cleanNip.length < 10) {
      if (spinner) spinner.style.display = 'none';
      if (card) card.style.display = 'none';
      verifiedCompanyData = null;
      return;
    }

    if (cleanNip.length === 10) {
      if (spinner) {
        spinner.style.display = 'inline';
        spinner.textContent = 'Szukam w MF...';
      }

      nipDebounceTimer = setTimeout(async () => {
        try {
          let res = await fetch(`/api/nip-lookup?nip=${encodeURIComponent(cleanNip)}`);
          if (res.status === 404) {
            res = await fetch(`/api/nip/${encodeURIComponent(cleanNip)}`);
          }
          const data = await res.json();
          if (spinner) spinner.style.display = 'none';

          if (res.ok && (data.success || data.found) && data.name) {
            verifiedCompanyData = data;
            if (card) {
              card.style.display = 'flex';
              const nameEl = document.getElementById('ws2-company-name-val');
              const addrEl = document.getElementById('ws2-company-addr-val');
              const vatEl = document.getElementById('ws2-company-vat-badge');

              if (nameEl) nameEl.textContent = data.name;
              if (addrEl) addrEl.textContent = `${data.street ? data.street + ', ' : ''}${data.postalCode} ${data.city}`;
              if (vatEl) vatEl.textContent = `✓ ${data.statusVat || 'Czynny podatnik VAT'}`;
            }

            // Auto-uzupełnienie pól formularza
            const nameInput = document.getElementById('ws2-name');
            const streetInput = document.getElementById('ws2-street');
            const zipInput = document.getElementById('ws2-zip');
            const cityInput = document.getElementById('ws2-city');

            if (nameInput) nameInput.value = data.name;
            if (streetInput) streetInput.value = data.street || '';
            if (zipInput) zipInput.value = data.postalCode || '';
            if (cityInput) cityInput.value = data.city || '';
          } else {
            verifiedCompanyData = null;
            if (card) card.style.display = 'none';
          }
        } catch (err) {
          console.error('Błąd zapytania NIP:', err);
          if (spinner) spinner.style.display = 'none';
          verifiedCompanyData = null;
          if (card) card.style.display = 'none';
        }
      }, 350);
    }
  };

  window.resetStep2CompanyData = function () {
    verifiedCompanyData = null;
    const nipInput = document.getElementById('ws2-nip');
    const card = document.getElementById('ws2-company-card');
    if (nipInput) {
      nipInput.value = '';
      nipInput.focus();
    }
    if (card) card.style.display = 'none';
  };

  // OBSŁUGA WYSYŁKI FORMULARZA FAKTURY I PŁATNOŚCI (KROK 2)
  window.submitStep2InvoiceForm = async function (e) {
    if (e && e.preventDefault) e.preventDefault();

    const nameInput = document.getElementById('ws2-name');
    const streetInput = document.getElementById('ws2-street');
    const zipInput = document.getElementById('ws2-zip');
    const cityInput = document.getElementById('ws2-city');
    const nipInput = document.getElementById('ws2-nip');
    const btn = document.getElementById('ws2-submit-btn');
    const btnText = document.getElementById('ws2-submit-btn-text');

    if (!nameInput || !streetInput || !zipInput || !cityInput) return;

    const name = nameInput.value.trim();
    const street = streetInput.value.trim();
    const zip = zipInput.value.trim();
    const city = cityInput.value.trim();
    const nip = (step2BuyerType === 'company' && nipInput) ? nipInput.value.trim().replace(/\D/g, '') : '';

    if (!name) { nameInput.focus(); return; }
    if (step2BuyerType === 'company' && (!nip || nip.length !== 10)) {
      if (nipInput) nipInput.focus();
      alert('Proszę podać poprawny, 10-cyfrowy NIP firmy.');
      return;
    }
    if (!street) { streetInput.focus(); return; }
    if (!zip || !/^\d{2}-\d{3}$/.test(zip)) {
      zipInput.focus();
      alert('Proszę podać poprawny kod pocztowy w formacie 00-000.');
      return;
    }
    if (!city) { cityInput.focus(); return; }

    const consentTerms = document.getElementById('ws2-consent-terms');
    if (consentTerms && !consentTerms.checked) {
      const consentGroup = document.querySelector('.legal-consent-group');
      if (consentGroup && typeof consentGroup.scrollIntoView === 'function') {
        consentGroup.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
      consentTerms.classList.add('checkbox-error');
      setTimeout(() => consentTerms.classList.remove('checkbox-error'), 3500);
      consentTerms.focus();
      alert('Aby złożyć zamówienie, prosimy o zaznaczenie akceptacji Regulaminu oraz Polityki Prywatności.');
      return;
    }

    const consentExecutionInput = document.getElementById('ws2-consent-execution');
    if (step2BuyerType === 'individual' && consentExecutionInput && !consentExecutionInput.checked) {
      const consentGroup = document.querySelector('.legal-consent-group');
      if (consentGroup && typeof consentGroup.scrollIntoView === 'function') {
        consentGroup.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
      consentExecutionInput.classList.add('checkbox-error');
      setTimeout(() => consentExecutionInput.classList.remove('checkbox-error'), 3500);
      consentExecutionInput.focus();
      alert('Aby złożyć zamówienie jako osoba prywatna, prosimy o zaznaczenie zgody na rozpoczęcie świadczenia usługi i dostarczenie treści cyfrowych przed upływem 14 dni.');
      return;
    }

    if (btn) btn.disabled = true;
    if (btnText) btnText.textContent = 'Rezerwacja w toku...';

    const isMentoring = (bookingContext === 'mentoring');
    const selectedGroupData = WORKSHOP_GROUPS[activeGroup] || WORKSHOP_GROUPS.january;

    const finalEmail = currentReservationEmail || (document.getElementById('ws-email') ? document.getElementById('ws-email').value.trim() : '');
    if (!finalEmail) {
      alert('Brak adresu e-mail. Wróć do kroku 1 i podaj adres e-mail.');
      if (btn) btn.disabled = false;
      if (btnText) btnText.textContent = 'Zatwierdź dane i przejdź do płatności';
      return;
    }

    const consentExecution = Boolean(document.getElementById('ws2-consent-execution')?.checked);
    const endpoint = isMentoring ? '/api/reserve-mentoring' : '/api/reserve-workshop';
    const payload = isMentoring ? {
      name,
      email: finalEmail,
      phone: '',
      slotId: selectedMentoringSlot.slotId,
      type: selectedMentoringSlot.title,
      date: selectedMentoringSlot.dateStr,
      time: selectedMentoringSlot.time,
      coupon: activeCoupon ? activeCoupon.code : null,
      buyerType: step2BuyerType,
      invoiceNip: nip,
      invoiceCompanyName: (step2BuyerType === 'company') ? name : '',
      invoiceStreet: street,
      invoicePostalCode: zip,
      invoiceCity: city,
      consentImmediateExecution: consentExecution
    } : {
      name,
      email: finalEmail,
      phone: '',
      group: selectedGroupData.label,
      groupId: activeGroup,
      coupon: activeCoupon ? activeCoupon.code : null,
      buyerType: step2BuyerType,
      invoiceNip: nip,
      invoiceCompanyName: (step2BuyerType === 'company') ? name : '',
      invoiceStreet: street,
      invoicePostalCode: zip,
      invoiceCity: city,
      consentImmediateExecution: consentExecution
    };

    try {
      if (window.trackFunnelEvent) {
        window.trackFunnelEvent('add_payment_info', {
          item_category: bookingContext,
          buyer_type: step2BuyerType,
          payment_type: activePaymentMode
        });
      }
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });

      const data = await res.json();

      if (res.ok) {
        // SCENARIUSZ 1: Przekierowanie do bramki Paynow
        if (data.redirectUrl) {
          try {
            sessionStorage.setItem('lp_last_paynow_order', JSON.stringify({
              orderId: data.externalId || '',
              amountPln: data.amountPln !== undefined ? Number(data.amountPln) : null,
              context: bookingContext
            }));
          } catch (e) {}
          if (btnText) btnText.textContent = 'Przekierowanie do Paynow...';
          window.location.href = data.redirectUrl;
          return;
        }

        if (isMentoring) {
          loadMentoringSlots(formatMonthKey(currentYear, currentMonth), true);
        } else {
          loadWorkshopGroups();
        }

        // SCENARIUSZ 2: Wyświetlenie Karty Płatności w prawej kolumnie Kroku 2
        const formView = document.getElementById('ws2-invoice-form-view');
        const paymentBox = document.getElementById('ws2-payment-box');
        if (formView) formView.style.display = 'none';
        if (paymentBox) {
          paymentBox.style.display = 'block';

          const navPill = document.querySelector('.step2-nav-pill');
          const backBtn = document.querySelector('.btn-back-step1');
          if (navPill) navPill.textContent = data.isZeroPayment ? 'Potwierdzenie rezerwacji' : 'Potwierdzenie • Dane do przelewu';
          if (backBtn) backBtn.style.visibility = 'hidden';

          const itemTitleHtml = isMentoring
            ? `sesji <strong>${escapeHtml(selectedMentoringSlot.title)}</strong> (${escapeHtml(formatPolishDate(selectedMentoringSlot.dateStr))}, godz. ${escapeHtml(selectedMentoringSlot.time)})`
            : `w grupie <strong>${escapeHtml(selectedGroupData.name)}</strong>`;
          const itemTitleText = isMentoring
            ? `${selectedMentoringSlot.title} (${selectedMentoringSlot.dateStr}, ${selectedMentoringSlot.time})`
            : `${selectedGroupData.name}`;

          if (data.isZeroPayment) {
            if (window.trackFunnelEvent) {
              window.trackFunnelEvent('purchase', {
                transaction_id: data.invoiceNumber || '',
                value: 0,
                currency: 'PLN',
                item_category: bookingContext
              });
            }
            paymentBox.innerHTML = `
              <div class="reservation-success-box" style="display: flex;">
                <div class="success-icon">✓</div>
                <h4 class="success-title">Rezerwacja bezpłatna potwierdzona</h4>
                <p class="success-desc">
                  Dziękujemy, <strong>${escapeHtml(name)}</strong>!<br>
                  Twoje miejsce ${itemTitleHtml} zostało pomyślnie zarezerwowane ze 100% rabatem specjalnym.<br>
                  Potwierdzenie oraz linki do spotkań zostały wysłane na <strong>${escapeHtml(finalEmail)}</strong>.
                  ${data.invoiceUrl ? `
                    <div style="margin-top: 14px;">
                      <a href="${escapeHtml(data.invoiceUrl)}" target="_blank" class="invoice-download-btn">
                        📄 Pobierz e-Fakturę KSeF (${escapeHtml(data.invoiceNumber || 'Faktura VAT')})
                      </a>
                    </div>
                  ` : ''}
                </p>
              </div>
            `;
          } else if (data.transfer) {
            let qrHtml = '';
            if (window.qrcode && data.transfer.qrPayload) {
              try {
                const qr = window.qrcode(0, 'M');
                qr.addData(data.transfer.qrPayload);
                qr.make();
                const svgTag = qr.createSvgTag({ cellSize: 3, margin: 4 });
                qrHtml = `
                  <div class="transfer-qr-section">
                    <div class="transfer-qr-box">
                      ${svgTag}
                    </div>
                    <div class="transfer-qr-info">
                      <div class="transfer-qr-title">📱 Szybki przelew w aplikacji banku</div>
                      <div class="transfer-qr-desc">
                        Otwórz aplikację swojego banku (mBank, PKO IKO, ING, Santander itp.) i wybierz <strong>„Skanuj kod QR”</strong>. Dane zostaną uzupełnione automatycznie.
                      </div>
                    </div>
                  </div>
                `;
              } catch (qrErr) {
                console.warn('QR error:', qrErr);
              }
            }

            // W-11: Bezpieczne mapowanie danych z eliminacją wartości undefined
            const invoiceNum = data.invoiceNumber || (data.invoice && data.invoice.invoiceNumber) || 'Proforma';
            const invoiceDownloadUrl = data.invoiceUrl || (data.invoice && (data.invoice.downloadUrl || data.invoice.invoiceUrl)) || '';
            const transfer = data.transfer || {};
            const accountFormatted = transfer.accountFormatted || transfer.account || '46 1140 2004 0000 3902 8547 5429';
            const accountRaw = transfer.accountRaw || transfer.rawAccount || '46114020040000390285475429';
            const recipient = transfer.recipient || 'POLSKA GRUPA PROPTECH SP. Z O.O.';
            const transferTitle = transfer.title || `${itemTitleText} ${invoiceNum}`;
            const amountFormatted = transfer.amountFormatted || `${transfer.amount !== undefined ? Number(transfer.amount).toFixed(2) : (data.amountPln !== undefined ? Number(data.amountPln).toFixed(2) : '')} PLN`;

            paymentBox.innerHTML = `
              <div class="transfer-status-pill">✓ Proforma wystawiona (ważna 24h)</div>
              <div class="transfer-greeting-text">
                Dziękujemy, <strong>${escapeHtml(name)}</strong>!<br>
                Zgłoszenie ${itemTitleHtml} zostało zarejestrowane (nr <strong>${escapeHtml(invoiceNum)}</strong>). Miejsce zostanie zagwarantowane po zaksięgowaniu wpłaty.
              </div>

              <div class="bank-transfer-card">
                <div class="transfer-amount-row">
                  <span class="transfer-amount-label">Kwota do zapłaty:</span>
                  <span class="transfer-amount-val">${escapeHtml(amountFormatted)}</span>
                </div>

                <div class="transfer-fields-list">
                  <div class="transfer-field-item">
                    <span class="transfer-field-label">Numer rachunku bankowego:</span>
                    <div class="transfer-field-val-row">
                      <span class="transfer-field-val">${escapeHtml(accountFormatted)}</span>
                      <button type="button" class="btn-copy-transfer" onclick="copyTransferText(this, '${escapeHtml(accountRaw)}')">Kopiuj</button>
                    </div>
                  </div>

                  <div class="transfer-field-item">
                    <span class="transfer-field-label">Odbiorca:</span>
                    <div class="transfer-field-val-row">
                      <span class="transfer-field-val" style="font-family: inherit; font-size: 11px;">${escapeHtml(recipient)}</span>
                      <button type="button" class="btn-copy-transfer" onclick="copyTransferText(this, '${escapeHtml(recipient)}')">Kopiuj</button>
                    </div>
                  </div>

                  <div class="transfer-field-item">
                    <span class="transfer-field-label">Tytuł przelewu:</span>
                    <div class="transfer-field-val-row">
                      <span class="transfer-field-val">${escapeHtml(transferTitle)}</span>
                      <button type="button" class="btn-copy-transfer" onclick="copyTransferText(this, '${escapeHtml(transferTitle)}')">Kopiuj</button>
                    </div>
                  </div>
                </div>

                ${qrHtml}
              </div>

              <div style="margin-top: 10px; display: flex; flex-direction: column; gap: 6px;">
                ${invoiceDownloadUrl ? `
                  <a href="${escapeHtml(invoiceDownloadUrl)}" target="_blank" class="invoice-download-btn">
                    📄 Pobierz Fakturę Proforma (${escapeHtml(invoiceNum)})
                  </a>
                ` : ''}
                <div class="transfer-subnote-text">
                  Potwierdzenie zgłoszenia zostało wysłane na <strong>${escapeHtml(finalEmail)}</strong>.<br>
                  Po zaksięgowaniu wpłaty dokument zostanie przekształcony w e-Fakturę VAT KSeF, a miejsce w grupie zostanie potwierdzone.
                </div>
              </div>
            `;
          }
        }
      } else {
        if (!isMentoring && (res.status === 409 || data.groupFull)) {
          loadWorkshopGroups();
        } else if (isMentoring && res.status === 409) {
          loadMentoringSlots(formatMonthKey(currentYear, currentMonth), true);
        }
        alert('Wystąpił problem: ' + (data.error || 'Spróbuj ponownie.'));
        if (btn) btn.disabled = false;
        updateStep2Summary();
      }
    } catch (err) {
      console.error('Błąd rezerwacji:', err);
      alert('Wystąpił błąd połączenia. Spróbuj ponownie.');
      if (btn) btn.disabled = false;
      updateStep2Summary();
    }
  };

  // Kompatybilność wsteczna dla starych metod
  window.setBuyerType = window.setStep2BuyerType;
  window.handleNipInput = window.handleStep2NipInput;

  // OBSŁUGA LISTY REZERWOWEJ I PROPOZYCJI TERMINU Z NOTATKĄ
  window.handleWaitlist = async function (e) {
    if (e && e.preventDefault) e.preventDefault();
    const emailInput = document.getElementById('waitlist-email');
    const noteInput = document.getElementById('waitlist-note');
    const btn = document.getElementById('waitlist-btn');

    if (!emailInput) return;
    const email = emailInput.value.trim();
    const note = noteInput ? noteInput.value.trim() : '';
    if (!email) return;

    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Zapisywanie...';
    }

    const isProposal = isMonthOpen(currentYear, currentMonth);

    try {
      const titleEl = document.getElementById('mentoring-active-title');
      const endpoint = isProposal ? '/api/propose-slot' : '/api/waitlist';
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email,
          note,
          type: titleEl ? titleEl.textContent : 'Mentoring biznesowy',
          month: `${monthsNames[currentMonth]} ${currentYear}`,
          isProposal
        })
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || 'Błąd zapisu');
      }
    } catch (err) {
      alert('Nie udało się zapisać zgłoszenia: ' + (err.message || 'Spróbuj ponownie.'));
      if (btn) {
        btn.disabled = false;
        updateWaitlistSidebar(isProposal);
      }
      return;
    }

    const formEl = document.getElementById('waitlist-form');
    const successEl = document.getElementById('waitlist-success');
    if (formEl) formEl.style.display = 'none';
    if (successEl) {
      successEl.style.display = 'block';
      successEl.textContent = isProposal
        ? '✓ Dziękujemy! Otrzymaliśmy Twoją propozycję terminu. Skontaktujemy się z Tobą mailowo.'
        : '✓ Zapisano! Powiadomimy Cię e-mailem, gdy zwolni się termin. Twoja notatka została przekazana.';
    }
  };

  // OTWIERANIE I ZAMYKANIE MODALU
  let originSceneSnap = null;
  let isProgrammaticModalOpen = false;
  let pendingPromoCode = null;
  let modalOpenedAt = 0;

  function normalizePromoCode(raw) {
    if (!raw || typeof raw !== 'string') return '';
    const cleaned = raw.trim().toUpperCase();
    if (!cleaned) return '';
    return cleaned === 'SWIETA' ? 'ŚWIĘTA' : cleaned;
  }

  window.openBookingModal = function (tab, options) {
    const overlay = document.getElementById('booking-modal-overlay');
    if (!overlay) return;

    const opts = (options && typeof options === 'object') ? options : {};
    isProgrammaticModalOpen = true;
    modalOpenedAt = Date.now();

    // Trójwymiarowa animacja WebGL działa nieprzerwanie w tle z 60 FPS
    window.is3DRenderingPaused = false;

    // Sprawdzenie czy użytkownik znajduje się w Scenie 2 (Krystaliczna Macierz / Przejmij Klocki)
    let inSection2 = Boolean(window.isSection2Active || window.isDetailViewOpen);

    const activeScrollHandler = window.swipeHandler || window.scrollHandler;
    if (activeScrollHandler && window.getSnapPos) {
      try {
        const snapData = window.getSnapPos('science', 'data');
        const curPos = (typeof activeScrollHandler.getScrollPosition === 'function')
          ? activeScrollHandler.getScrollPosition()
          : (activeScrollHandler.position !== undefined ? activeScrollHandler.position : (window.appStore && window.appStore.state && window.appStore.state.scroll ? window.appStore.state.scroll.position : 0));
        if (Math.abs(curPos - snapData) < 480 || inSection2) {
          inSection2 = true;
          originSceneSnap = snapData;
        } else {
          originSceneSnap = null;
        }
      } catch (e) {
        originSceneSnap = null;
      }
    }

    // Ukrycie orbitalnych przycisków 3D w Scenie 2 na czas otwarcia modalu
    if (inSection2 && typeof window.hideScene2Hotspots === 'function') {
      window.hideScene2Hotspots();
    }

    let normalizedTab = null;
    if (tab) {
      normalizedTab = (tab === 'workshops' || tab === 'warsztaty') ? 'warsztaty' :
                      (tab === 'career' || tab === 'kariera') ? 'kariera' : 'biznes';
      window.switchBookingTab(normalizedTab);
    }

    if (opts.groupId && (!normalizedTab || normalizedTab === 'warsztaty') && typeof window.switchWorkshopGroup === 'function') {
      window.switchWorkshopGroup(opts.groupId);
    }

    const promoToApply = normalizePromoCode(opts.promoCode || pendingPromoCode);
    if (promoToApply && (!normalizedTab || normalizedTab === 'warsztaty')) {
      const couponInput = document.getElementById('ws-coupon-input');
      if (couponInput && (!activeCoupon || activeCoupon.code !== promoToApply)) {
        couponInput.value = promoToApply;
        window.applyCoupon();
      }
    }

    renderCalendar();
    updatePriceDisplay();

    overlay.classList.add('is-visible');
    document.body.classList.add('is-modal-open');
    isModalOpen = true;
    window.isModalOpen = true;
    if (window.trackFunnelEvent) {
      window.trackFunnelEvent('open_booking_modal', { tab: tab || 'biznes', promo_code: promoToApply || undefined });
    }

    const shouldDeferHistory = !inSection2 && !(window.appStore && window.appStore.state && window.appStore.state.currentCategory === 'science');
    const pushModalHistory = () => {
      if (opts.fromHistory || !isModalOpen) return;
      try {
        if (!window.history.state || window.history.state.lpOverlay !== 'booking') {
          window.history.pushState({ lpOverlay: 'booking' }, '', window.location.href);
        }
      } catch (e) {}
    };

    if (!shouldDeferHistory) {
      pushModalHistory();
    }

    // Tylko jeśli użytkownik NIE jest w Scenie 2, synchronizujemy widok z Hotspotem DNA Sceny 1
    if (!inSection2) {
      try {
        if (window.getSnapPos) {
          const snapDna = window.getSnapPos('science', 'dna');
          if (window.swipeHandler) {
            window.swipeHandler.position = snapDna;
            window.swipeHandler.target = snapDna;
            window.swipeHandler.vel = 0;
            if (typeof window.swipeHandler.scrollTo === 'function') {
              window.swipeHandler.scrollTo(snapDna, { direct: true });
            }
          }
          if (window.scrollHandler && typeof window.scrollHandler.scrollTo === 'function') {
            window.scrollHandler.scrollTo(snapDna, { direct: true });
          }
        }
      } catch (e) {}

      setTimeout(() => {
        try {
          if (window.appStore && window.appStore.state && window.appStore.state.navigation) {
            window.appStore.state.navigation.hotspotDna = true;
          }
        } catch (e) {}
        if (shouldDeferHistory) {
          pushModalHistory();
        }
      }, 220);
    }
  };

  window.closeBookingModal = function (options) {
    const opts = (options && typeof options === 'object') ? options : {};
    const wasOpen = Boolean(isModalOpen);
    const overlay = document.getElementById('booking-modal-overlay');
    if (overlay) {
      overlay.classList.remove('is-visible');
    }
    document.body.classList.remove('is-modal-open');
    isModalOpen = false;
    window.isModalOpen = false;
    isProgrammaticModalOpen = false;
    window.is3DRenderingPaused = false;

    // Przywrócenie widoczności orbitalnych przycisków 3D w Scenie 2 (wyłącznie na desktopie, gdy sekcja 2 jest aktywna)
    if (window.innerWidth > 768 && (window.isSection2Active || originSceneSnap !== null)) {
      if (typeof window.showScene2Hotspots === 'function') {
        window.showScene2Hotspots();
      }
    } else {
      if (typeof window.hideScene2Hotspots === 'function') {
        window.hideScene2Hotspots();
      }
    }

    try {
      if (window.appStore && window.appStore.state && window.appStore.state.navigation) {
        window.appStore.state.navigation.hotspotDna = false;
      }
    } catch (e) {}

    if (wasOpen && !opts.fromHistory) {
      try {
        if (window.history.state && window.history.state.lpOverlay === 'booking') {
          window.history.back();
        }
      } catch (e) {}
    }

    if (originSceneSnap !== null) {
      const targetSnap = originSceneSnap;
      originSceneSnap = null;
      setTimeout(() => {
        try {
          if (window.swipeHandler) {
            window.swipeHandler.position = targetSnap;
            window.swipeHandler.target = targetSnap;
            window.swipeHandler.vel = 0;
            if (typeof window.swipeHandler.scrollTo === 'function') {
              window.swipeHandler.scrollTo(targetSnap, { direct: true });
            }
          }
          if (window.scrollHandler && typeof window.scrollHandler.scrollTo === 'function') {
            window.scrollHandler.scrollTo(targetSnap, { direct: true });
          }
        } catch (e) {}
      }, 200);
    }
  };

  function initModalEvents() {
    const overlay = document.getElementById('booking-modal-overlay');
    if (!overlay) return;

    // Kliknięcie w tło overlay (poza taflą szklaną) zamyka modal
    overlay.addEventListener('click', function (e) {
      if (e.target === overlay) {
        window.closeBookingModal();
      }
    });

    // Klawisz Escape zamyka modal
    window.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && isModalOpen) {
        window.closeBookingModal();
      }
    });

    loadMentoringSlots();
    loadWorkshopGroups();
    renderCalendar();
    updatePriceDisplay();

    const consentTerms = document.getElementById('ws2-consent-terms');
    if (consentTerms) {
      consentTerms.addEventListener('change', function () {
        consentTerms.classList.remove('checkbox-error');
      });
    }
    const consentExecutionEl = document.getElementById('ws2-consent-execution');
    if (consentExecutionEl) {
      consentExecutionEl.addEventListener('change', function () {
        consentExecutionEl.classList.remove('checkbox-error');
      });
    }

    // Sprawdzenie powrotu z bramki płatności Paynow (?payment=success|cancel|error) oraz kodu promo z URL (?kod=SWIETA)
    try {
      const params = new URLSearchParams(window.location.search);
      const urlPromo = normalizePromoCode(params.get('kod') || params.get('coupon') || '');
      if (urlPromo) {
        pendingPromoCode = urlPromo;
        const couponInput = document.getElementById('ws-coupon-input');
        if (couponInput && !couponInput.value) {
          couponInput.value = urlPromo;
        }
        if (params.get('otworz') === '1' && !params.get('payment')) {
          setTimeout(() => {
            window.openBookingModal('warsztaty', { promoCode: urlPromo });
          }, 250);
        }
      }
      const paymentStatusParam = params.get('payment');
      if (paymentStatusParam === 'success' || paymentStatusParam === 'cancel' || paymentStatusParam === 'error') {
        const orderId = params.get('order') || '';
        const isMentoringOrder = orderId.startsWith('ment-');

        (async () => {
          let orderInfo = null;
          let storedOrder = null;
          try {
            storedOrder = JSON.parse(sessionStorage.getItem('lp_last_paynow_order') || 'null');
          } catch (e) {}

          if (orderId) {
            try {
              const stRes = await fetch(`/api/order-status?order=${encodeURIComponent(orderId)}`, { cache: 'no-store' });
              if (stRes.ok) orderInfo = await stRes.json();
            } catch (e) {}
          }

          loadWorkshopGroups();
          if (isMentoringOrder || orderInfo?.type === 'mentoring') {
            loadMentoringSlots(formatMonthKey(currentYear, currentMonth), true);
          }

          const effectiveAmount = (orderInfo && typeof orderInfo.amountPln === 'number')
            ? orderInfo.amountPln
            : (storedOrder && (!orderId || storedOrder.orderId === orderId) && typeof storedOrder.amountPln === 'number')
              ? storedOrder.amountPln
              : ((isMentoringOrder || orderInfo?.type === 'mentoring') ? 400 : WORKSHOP_BASE_PRICE);

          const isRejected = paymentStatusParam !== 'success' || ['rejected', 'expired', 'abandoned', 'cancelled'].includes(orderInfo?.status);
          const isPendingWebhook = !isRejected && orderInfo?.found && orderInfo.status !== 'confirmed' && orderInfo.status !== 'paid';

          if (!isRejected && window.trackFunnelEvent) {
            window.trackFunnelEvent('purchase', {
              transaction_id: orderId,
              value: effectiveAmount,
              currency: 'PLN',
              item_category: (isMentoringOrder || orderInfo?.type === 'mentoring') ? 'mentoring' : 'workshop'
            });
          }

          try {
            if (storedOrder && (!orderId || storedOrder.orderId === orderId)) {
              sessionStorage.removeItem('lp_last_paynow_order');
            }
          } catch (e) {}

          setTimeout(() => {
            window.openBookingModal((isMentoringOrder || orderInfo?.type === 'mentoring') ? 'biznes' : 'warsztaty');
            const mentoringView = document.getElementById('mentoring-view');
            const workshopView = document.getElementById('workshop-view');
            const selector = document.querySelector('.event-type-selector');
            const groupHeader = document.querySelector('.workshop-group-header');
            const step1El = document.getElementById('workshop-step-1');
            const step2El = document.getElementById('workshop-step-2');
            const formView = document.getElementById('ws2-invoice-form-view');
            const paymentBox = document.getElementById('ws2-payment-box');
            const navPill = document.querySelector('.step2-nav-pill');
            const backBtn = document.querySelector('.btn-back-step1');

            if (mentoringView) mentoringView.classList.add('hidden');
            if (workshopView) workshopView.classList.add('visible');
            if (selector) selector.style.display = 'none';
            if (groupHeader) groupHeader.style.display = 'none';
            if (step1El) step1El.style.display = 'none';
            if (step2El) step2El.style.display = 'flex';
            if (formView) formView.style.display = 'none';
            if (navPill) navPill.textContent = isRejected ? 'Status płatności • Paynow' : 'Potwierdzenie płatności • Paynow';
            if (backBtn) backBtn.style.visibility = isRejected ? 'visible' : 'hidden';

            if (paymentBox) {
              paymentBox.style.display = 'block';
              if (isRejected) {
                paymentBox.innerHTML = `
                  <div class="reservation-success-box" style="display: flex; background: #fef2f2; border-color: #fecaca;">
                    <div class="success-icon" style="background: #dc2626; color: #ffffff;">✕</div>
                    <h4 class="success-title" style="color: #991b1b;">Płatność nie została sfinalizowana</h4>
                    <p class="success-desc" style="color: #7f1d1d;">
                      Twoja transakcja${orderId ? ` (<strong>${escapeHtml(orderId)}</strong>)` : ''} została anulowana lub wygasła.<br>
                      Możesz wrócić do wyboru terminu i ponowić rezerwację w dowolnym momencie.
                    </p>
                  </div>
                `;
              } else {
                const invBtn = (orderInfo?.invoiceUrl && orderInfo?.isProforma === false) ? `
                  <div style="margin-top: 14px;">
                    <a href="${escapeHtml(orderInfo.invoiceUrl)}" target="_blank" class="invoice-download-btn">
                      📄 Pobierz e-Fakturę KSeF (${escapeHtml(orderInfo.invoiceNumber || 'Faktura VAT')})
                    </a>
                  </div>
                ` : '';
                paymentBox.innerHTML = `
                  <div class="reservation-success-box" style="display: flex;">
                    <div class="success-icon">✓</div>
                    <h4 class="success-title">${isPendingWebhook ? 'Płatność w trakcie księgowania' : 'Płatność przez Paynow zakończona pomyślnie!'}</h4>
                    <p class="success-desc">
                      Dziękujemy! Twoje zamówienie${orderId ? ` (<strong>${escapeHtml(orderId)}</strong>)` : ''} zostało zarejestrowane.<br>
                      Faktura VAT, potwierdzenie rezerwacji oraz szczegóły spotkania zostaną wysłane na Twój adres e-mail niezwłocznie po autoryzacji bramki.
                      ${invBtn}
                    </p>
                  </div>
                `;
              }
            }
          }, 300);
        })();
      }
    } catch (e) {}
  }

  window.applyChristmasPromo = function () {
    const input = document.getElementById('ws-coupon-input');
    if (!input) return;
    input.value = 'ŚWIĘTA';
    window.applyCoupon();
  };

  function syncPromoHintVisibility() {
    const hint = document.getElementById('ws-promo-hint-btn');
    if (!hint) return;
    const isWorkshop = bookingContext === 'workshop';
    hint.style.display = isWorkshop ? '' : 'none';
  }

  function handleBookingHashNavigation() {
    try {
      const params = new URLSearchParams(window.location.search);
      if (params.get('payment')) return;
      const hash = (window.location.hash || '').toLowerCase();
      if (hash !== '#styczen' && hash !== '#zapisy') return;

      const openTarget = () => {
        window.openBookingModal('warsztaty', {
          promoCode: 'ŚWIĘTA',
          groupId: hash === '#styczen' ? 'january' : undefined
        });
      };

      let tries = 0;
      const waitReady = () => {
        const ready = Boolean(window.appStore && window.appStore.state && window.appStore.state.started);
        if (ready || tries >= 40) {
          setTimeout(openTarget, ready ? 250 : 0);
        } else {
          tries += 1;
          setTimeout(waitReady, 200);
        }
      };
      waitReady();
    } catch (e) {}
  }

  // PĘTLA SYNCHRONIZACYJNA ZE STANEM 3D (hotspotDna)
  function startSyncLoop() {
    function checkSync() {
      try {
        syncPromoHintVisibility();
        if (window.appStore && window.appStore.state && window.appStore.state.navigation) {
          const hotspotActive = Boolean(window.appStore.state.navigation.hotspotDna);
          const overlay = document.getElementById('booking-modal-overlay');

          if (overlay) {
            if (hotspotActive && !isModalOpen) {
              isProgrammaticModalOpen = false;
              overlay.classList.add('is-visible');
              document.body.classList.add('is-modal-open');
              isModalOpen = true;
              window.isModalOpen = true;
              renderCalendar();
            } else if (!hotspotActive && isModalOpen && !isProgrammaticModalOpen) {
              overlay.classList.remove('is-visible');
              document.body.classList.remove('is-modal-open');
              isModalOpen = false;
              window.isModalOpen = false;
            }
          }
        }
      } catch (e) {}
      requestAnimationFrame(checkSync);
    }
    requestAnimationFrame(checkSync);
  }

  function handleBookingHistoryChange(e) {
    try {
      const state = e && e.state ? e.state : window.history.state;
      if (isModalOpen && (!state || state.lpOverlay !== 'booking')) {
        window.closeBookingModal({ fromHistory: true });
      }
    } catch (err) {}
  }

  window.addEventListener('popstate', handleBookingHistoryChange);

  window.addEventListener('hashchange', function () {
    try {
      const h = (window.location.hash || '').toLowerCase();
      if (isModalOpen && (Date.now() - modalOpenedAt) > 800 && (h === '' || h === '#' || h === '#/')) {
        window.closeBookingModal({ fromHistory: true });
      }
    } catch (err) {}
    handleBookingHashNavigation();
  });

  window.addEventListener('pageshow', function (e) {
    if (e && e.persisted && isModalOpen) {
      const state = window.history.state;
      if (!state || state.lpOverlay !== 'booking') {
        window.closeBookingModal({ fromHistory: true });
      }
    }
  });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
      initModalEvents();
      startSyncLoop();
      handleBookingHashNavigation();
    });
  } else {
    initModalEvents();
    startSyncLoop();
    handleBookingHashNavigation();
  }
})();
