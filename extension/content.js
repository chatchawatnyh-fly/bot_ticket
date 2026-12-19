(() => {
  if (window.__TTM_HELPER_LOADED__) return;
  window.__TTM_HELPER_LOADED__ = true;

  const DEFAULT_CONFIG = {
    enabled: false,
    showtimeKeyword: "",
    zonePriority: "A, B",
    seatCount: 1,
    preferredRows: "",
    adjacentSeats: true,
    autoConfirm: true,
    autoRefresh: true,
    refreshIntervalMs: 1800,
    soundAlert: true
  };

  let config = { ...DEFAULT_CONFIG };
  let isProcessing = false;
  let refreshTimer = null;
  let countdownTimer = null;
  let hudEl = null;

  function nowTime() {
    const d = new Date();
    return d.toTimeString().slice(0, 8);
  }

  function parseList(str) {
    return (str || "")
      .split(",")
      .map((s) => s.trim().toUpperCase())
      .filter(Boolean);
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  async function appendLog(message, stepLabel) {
    try {
      const data = await chrome.storage.local.get(["botLogs", "botStep"]);
      const logs = Array.isArray(data.botLogs) ? data.botLogs : [];
      logs.push({ time: nowTime(), message });
      const trimmed = logs.slice(-40);
      await chrome.storage.local.set({
        botLogs: trimmed,
        botStep: stepLabel || data.botStep || "-"
      });
    } catch {
      // Ignore storage errors if extension reloaded
    }
  }

  function playAlertSound() {
    if (!config.soundAlert) return;
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      const ctx = new AudioCtx();
      const notes = [523.25, 659.25, 783.99];
      notes.forEach((freq, i) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "sine";
        osc.frequency.value = freq;
        gain.gain.setValueAtTime(0.18, ctx.currentTime + i * 0.14);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + i * 0.14 + 0.25);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(ctx.currentTime + i * 0.14);
        osc.stop(ctx.currentTime + i * 0.14 + 0.26);
      });
    } catch {
      // Audio might require prior user gesture
    }
  }

  // -------------------- HUD Overlay --------------------
  function ensureHud() {
    if (hudEl && document.body.contains(hudEl)) return hudEl;
    hudEl = document.createElement("div");
    hudEl.id = "ttm-helper-hud";
    hudEl.innerHTML = `
      <div class="ttm-hud-header">
        <div class="ttm-hud-title">
          <span class="ttm-hud-dot" id="ttm-hud-dot"></span>
          <span>ThaiTicket Helper</span>
        </div>
        <button class="ttm-hud-btn" id="ttm-hud-toggle">START</button>
      </div>
      <div class="ttm-hud-body">
        <div class="ttm-hud-row">
          <span>หน้าปัจจุบัน</span>
          <strong id="ttm-hud-step">-</strong>
        </div>
        <div class="ttm-hud-row">
          <span>เป้าหมาย</span>
          <strong id="ttm-hud-target">-</strong>
        </div>
        <div class="ttm-hud-msg" id="ttm-hud-msg">พร้อมทำงาน — กด START เพื่อเริ่ม</div>
      </div>
    `;
    document.body.appendChild(hudEl);

    const toggleBtn = hudEl.querySelector("#ttm-hud-toggle");
    toggleBtn.addEventListener("click", async () => {
      config.enabled = !config.enabled;
      if (config.enabled) {
        await chrome.storage.local.set({ botTriedZones: [] });
      }
      await chrome.storage.local.set({ botConfig: config });
      updateHudUI();
      if (config.enabled) {
        runBotCycle();
      } else {
        clearTimers();
        setHudMessage("หยุดการทำงานชั่วคราว");
      }
    });

    updateHudUI();
    return hudEl;
  }

  function updateHudUI(stepText, variant = "normal") {
    ensureHud();
    const dot = hudEl.querySelector("#ttm-hud-dot");
    const btn = hudEl.querySelector("#ttm-hud-toggle");
    const stepEl = hudEl.querySelector("#ttm-hud-step");
    const targetEl = hudEl.querySelector("#ttm-hud-target");

    hudEl.classList.remove("hud-success", "hud-warning");
    if (variant === "success") hudEl.classList.add("hud-success");
    if (variant === "warning") hudEl.classList.add("hud-warning");

    dot.className = "ttm-hud-dot" + (variant === "warning" ? " warn" : config.enabled ? " on" : "");
    btn.textContent = config.enabled ? "STOP" : "START";
    btn.className = "ttm-hud-btn" + (config.enabled ? " running" : "");

    if (stepText) stepEl.textContent = stepText;
    const zones = parseList(config.zonePriority).join(" → ") || "ทุกโซน";
    targetEl.textContent = `โซน ${zones} (${config.seatCount} ที่นั่ง)`;
  }

  function setHudMessage(msg, type = "normal") {
    ensureHud();
    const msgEl = hudEl.querySelector("#ttm-hud-msg");
    msgEl.textContent = msg;
    msgEl.className = "ttm-hud-msg" + (type === "success" ? " success" : type === "warning" ? " warning" : "");
  }

  function clearTimers() {
    if (refreshTimer) {
      clearTimeout(refreshTimer);
      refreshTimer = null;
    }
    if (countdownTimer) {
      clearInterval(countdownTimer);
      countdownTimer = null;
    }
  }

  // -------------------- Visibility Helper --------------------
  function isVisible(el) {
    if (!el) return false;
    const style = window.getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden" || parseFloat(style.opacity) === 0) {
      return false;
    }
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  // -------------------- Safety / Gate Detection --------------------
  function detectManualGate() {
    const href = window.location.href.toLowerCase();
    const bodyText = (document.body?.innerText || "").toLowerCase();

    if (href.includes("queue-it") || href.includes("waitingroom") || bodyText.includes("you are now in line")) {
      return "ตรวจพบหน้าคิว (Queue) — กรุณารอคิวด้วยตนเอง บอทจะหยุดชั่วคราว";
    }

    const captchaEls = document.querySelectorAll(
      'iframe[src*="recaptcha"], iframe[src*="hcaptcha"], iframe[src*="turnstile"], .g-recaptcha, .cf-turnstile'
    );
    if (Array.from(captchaEls).some(isVisible)) {
      return "ตรวจพบ CAPTCHA / การยืนยันตัวตน — กรุณาดำเนินการด้วยตนเองแล้วกด START ต่อ";
    }

    const passwordInputs = document.querySelectorAll('input[type="password"]');
    if (Array.from(passwordInputs).some(isVisible)) {
      return "ตรวจพบหน้าเข้าสู่ระบบ — กรุณาล็อกอินด้วยตนเองก่อนเริ่มบอท";
    }

    return null;
  }

  // -------------------- Page Step Detection --------------------
  function detectStep() {
    const attrStep = document.body?.getAttribute("data-ttm-step");
    if (attrStep) return attrStep;

    const href = window.location.href.toLowerCase();
    const text = document.body?.innerText || "";

    if (
      href.includes("paymentall.php") ||
      href.includes("payment") ||
      href.includes("pay.php") ||
      href.includes("booking-summary") ||
      text.includes("ขั้นตอนที่ 3/4") ||
      text.includes("ขั้นตอนที่ 4/4") ||
      text.includes("วิธีการชำระเงิน")
    ) {
      return "payment";
    }

    if (
      href.includes("fixed.php") ||
      href.includes("seats.php") ||
      href.includes("/seats") ||
      document.querySelector("#tableseats, .seatuncheck, .seat[data-row], #booknow, [data-ttm='confirm-seat']") ||
      text.includes("เลือกที่นั่ง")
    ) {
      return "seats";
    }

    if (
      href.includes("zones.php") ||
      href.includes("/zones") ||
      document.querySelector("map area[href*='fixed'], map area[href*='seats'], map area[onclick*='zone'], [data-zone], #rdId, select[name='rdId']") ||
      text.includes("เลือกรอบ") ||
      text.includes("เลือกโซน")
    ) {
      return "zones";
    }

    return "unknown";
  }

  // -------------------- Step 1: Showtime & Zone --------------------
  function handleShowtimeSelection() {
    const keyword = (config.showtimeKeyword || "").trim().toLowerCase();
    if (!keyword) return false;

    const selectEl =
      document.querySelector('select[data-ttm="showtime"]') ||
      document.querySelector("#rdId") ||
      document.querySelector('select[name="rdId"]');

    if (!selectEl || !selectEl.options) return false;

    const currentText = (selectEl.options[selectEl.selectedIndex]?.text || "").toLowerCase();
    if (currentText.includes(keyword)) return false;

    for (let i = 0; i < selectEl.options.length; i++) {
      const opt = selectEl.options[i];
      if ((opt.text || "").toLowerCase().includes(keyword)) {
        selectEl.selectedIndex = i;
        selectEl.dispatchEvent(new Event("change", { bubbles: true }));
        return true;
      }
    }
    return false;
  }

  function findZoneElements() {
    const results = [];

    // 1. Mock site / explicit data-zone elements
    document.querySelectorAll("[data-zone]").forEach((el) => {
      const name = (el.getAttribute("data-zone") || "").trim().toUpperCase();
      const soldOut =
        el.classList.contains("sold-out") ||
        el.hasAttribute("disabled") ||
        el.getAttribute("data-available") === "0";
      if (name) results.push({ name, el, soldOut });
    });

    if (results.length > 0) return results;

    // 2. Real ThaiTicketMajor image map <area>
    document.querySelectorAll("map area").forEach((area) => {
      const raw =
        area.getAttribute("title") ||
        area.getAttribute("alt") ||
        area.getAttribute("href") ||
        area.getAttribute("onclick") ||
        "";
      const match =
        raw.match(/zone[=:'"\s(]+([A-Za-z0-9_-]+)/i) ||
        raw.match(/gozone\(['"]?([A-Za-z0-9_-]+)/i) ||
        raw.match(/^([A-Za-z0-9_-]{1,12})$/);
      const name = match ? match[1].toUpperCase() : raw.trim().toUpperCase();
      if (name) {
        const soldOut = raw.toLowerCase().includes("sold") || raw.includes("เต็ม");
        results.push({ name, el: area, soldOut });
      }
    });

    // 3. Fallback: links/buttons referencing zones
    if (results.length === 0) {
      document.querySelectorAll('a[href*="zone="], [onclick*="gozone"]').forEach((el) => {
        const text = (el.textContent || el.getAttribute("title") || "").trim().toUpperCase();
        if (text) {
          const soldOut = text.includes("เต็ม") || text.includes("SOLD");
          results.push({ name: text, el, soldOut });
        }
      });
    }

    return results;
  }

  async function runZonesStep() {
    updateHudUI("ขั้นที่ 1/4: เลือกรอบ & โซน");

    // First, check if showtime needs changing
    if (handleShowtimeSelection()) {
      const msg = `เปลี่ยนรอบการแสดงเป็น "${config.showtimeKeyword}" แล้ว รอโหลดโซน...`;
      setHudMessage(msg);
      await appendLog(msg, "เลือกรอบ & โซน");
      await sleep(700);
    }

    const storage = await chrome.storage.local.get(["botTriedZones"]);
    const triedZones = Array.isArray(storage.botTriedZones) ? storage.botTriedZones : [];

    const zoneNodes = findZoneElements();
    if (zoneNodes.length === 0) {
      const msg = "ยังไม่พบโซนบนหน้าเว็บ กำลังรอ...";
      setHudMessage(msg);
      scheduleRefreshIfEnabled("ไม่พบโซนบนหน้าเว็บ");
      return;
    }

    const priority = parseList(config.zonePriority);
    const orderedCandidates = [];

    if (priority.length > 0) {
      for (const wanted of priority) {
        const found = zoneNodes.find(
          (z) => z.name === wanted || z.name.includes(wanted)
        );
        if (found) orderedCandidates.push(found);
      }
    } else {
      orderedCandidates.push(...zoneNodes);
    }

    const nextZone = orderedCandidates.find(
      (z) => !z.soldOut && !triedZones.includes(z.name)
    );

    if (nextZone) {
      const msg = `กำลังเข้าโซน ${nextZone.name}...`;
      setHudMessage(msg);
      await appendLog(msg, "เลือกรอบ & โซน");
      nextZone.el.click();
      return;
    }

    // All preferred zones are full or tried
    await chrome.storage.local.set({ botTriedZones: [] });
    scheduleRefreshIfEnabled("โซนเป้าหมายเต็มทั้งหมด");
  }

  // -------------------- Step 2: Seat Selection --------------------
  function getCurrentZoneName() {
    const explicit = document.querySelector("[data-ttm='current-zone']");
    if (explicit) return explicit.textContent.trim().toUpperCase();

    const hiddenZone = document.querySelector('#frmPayment input[name="zone"]');
    if (hiddenZone && hiddenZone.value) return hiddenZone.value.trim().toUpperCase();

    const urlParams = new URLSearchParams(window.location.search);
    const z = urlParams.get("zone") || urlParams.get("zoneId");
    if (z) return z.trim().toUpperCase();

    return "";
  }

  function findAvailableSeats() {
    const seats = [];

    // 1. Mock site seats
    const mockSeats = document.querySelectorAll(".seat.available[data-row][data-seat]");
    if (mockSeats.length > 0) {
      mockSeats.forEach((el) => {
        const row = (el.getAttribute("data-row") || "").trim().toUpperCase();
        const num = parseInt(el.getAttribute("data-seat"), 10);
        if (row && Number.isFinite(num)) {
          seats.push({ row, num, label: `${row}-${String(num).padStart(2, "0")}`, el });
        }
      });
      return seats;
    }

    // 2. Real ThaiTicketMajor seat map (#tableseats div.seatuncheck)
    const ttmSeats = document.querySelectorAll(
      '#tableseats .seatuncheck, td.seatuncheck, a[onclick*="selectseat"], [data-seat-status="available"]'
    );
    ttmSeats.forEach((el, idx) => {
      const parentTd = el.closest("td");
      if (parentTd && parentTd.classList.contains("not-available")) return;

      const rawTitle =
        parentTd?.getAttribute("title") ||
        el.getAttribute("data-seat") ||
        el.getAttribute("id") ||
        el.getAttribute("title") ||
        "";

      // Matches "V-22", "V-22-P*2500", "checkseat-V-22"
      const m =
        rawTitle.match(/(?:checkseat-)?([A-Z]{1,3})-(\d{1,3})/i) ||
        rawTitle.match(/([A-Z]{1,3})[-_]?(\d{1,3})/i);
      const row = m ? m[1].toUpperCase() : "ROW";
      const num = m ? parseInt(m[2], 10) : idx + 1;
      seats.push({
        row,
        num,
        label: `${row}-${String(num).padStart(2, "0")}`,
        el
      });
    });

    return seats;
  }

  function pickBestSeats(availableSeats, count, preferredRows, needAdjacent) {
    if (availableSeats.length < count) return [];

    // Group by row
    const byRow = new Map();
    for (const s of availableSeats) {
      if (!byRow.has(s.row)) byRow.set(s.row, []);
      byRow.get(s.row).push(s);
    }
    for (const list of byRow.values()) {
      list.sort((a, b) => a.num - b.num);
    }

    // Order rows: preferredRows first, then DOM/original order
    const allRows = Array.from(byRow.keys());
    const orderedRows = [
      ...preferredRows.filter((r) => byRow.has(r)),
      ...allRows.filter((r) => !preferredRows.includes(r))
    ];

    // 1. Try consecutive seats in the same row
    if (needAdjacent && count > 1) {
      for (const row of orderedRows) {
        const list = byRow.get(row);
        for (let i = 0; i <= list.length - count; i++) {
          let isConsecutive = true;
          for (let j = 1; j < count; j++) {
            if (list[i + j].num !== list[i + j - 1].num + 1) {
              isConsecutive = false;
              break;
            }
          }
          if (isConsecutive) {
            return list.slice(i, i + count);
          }
        }
      }
    }

    // 2. Try any N seats in the same row
    for (const row of orderedRows) {
      const list = byRow.get(row);
      if (list.length >= count) {
        return list.slice(0, count);
      }
    }

    // 3. Fallback: pick first N seats across ordered rows
    const fallback = [];
    for (const row of orderedRows) {
      for (const seat of byRow.get(row)) {
        fallback.push(seat);
        if (fallback.length === count) return fallback;
      }
    }
    return [];
  }

  function findConfirmButton() {
    const directCandidates = [
      document.querySelector('[data-ttm="confirm-seat"]'),
      document.querySelector("#booknow"),
      document.querySelector("#bookmnow"),
      document.querySelector("#confirmSeatBtn")
    ].filter(Boolean);

    const visibleDirect = directCandidates.find(isVisible);
    if (visibleDirect) return visibleDirect;
    if (directCandidates.length > 0) return directCandidates[0];

    const buttons = Array.from(document.querySelectorAll("button, a, input[type='button'], input[type='submit']"));
    return buttons.find((b) => {
      if (!isVisible(b)) return false;
      const txt = (b.textContent || b.value || "").trim();
      return txt.includes("ยืนยันที่นั่ง") || txt.toLowerCase().includes("confirm");
    });
  }

  function findBackToZonesButton() {
    const direct =
      document.querySelector('[data-ttm="back-zones"]') ||
      document.querySelector('a[href*="zones.php"]');
    if (direct) return direct;

    const links = Array.from(document.querySelectorAll("a, button"));
    return links.find((el) => (el.textContent || "").includes("เลือกโซนอื่น"));
  }

  // -------------------- Auto-Close Message Popups --------------------
  function dismissPopups() {
    let closed = false;

    // 1. Fancybox / TTM Message modal buttons (e.g. "Close", "ปิด", "ตกลง", "OK")
    const modalSelectors = [
      ".fancybox-container",
      ".fancybox-wrap",
      ".fancybox-inner",
      ".modal.show",
      ".swal2-container",
      "[role='dialog']"
    ];

    for (const sel of modalSelectors) {
      const modals = document.querySelectorAll(sel);
      for (const modal of modals) {
        if (!isVisible(modal)) continue;
        // Never touch our own HUD or a login/CAPTCHA popup
        if (modal.id === "ttm-helper-hud" || modal.querySelector('input[type="password"]')) continue;

        // Prefer explicit Close / OK buttons inside the modal
        const buttons = Array.from(modal.querySelectorAll("button, a, input[type='button']"));
        const closeBtn = buttons.find((b) => {
          if (!isVisible(b)) return false;
          const txt = (b.textContent || b.value || "").trim().toLowerCase();
          return (
            txt === "close" ||
            txt === "ปิด" ||
            txt === "ตกลง" ||
            txt === "ok" ||
            b.classList.contains("fancybox-close-small") ||
            b.classList.contains("fancybox-button--close") ||
            b.classList.contains("fancybox-close")
          );
        });

        if (closeBtn) {
          closeBtn.click();
          closed = true;
        }
      }
    }

    // 2. Fallback: standalone visible fancybox close buttons
    if (!closed) {
      const fallbackClose = document.querySelector(
        ".fancybox-close-small, .fancybox-button--close, a.fancybox-close, .popup-alert .btn-red"
      );
      if (fallbackClose && isVisible(fallbackClose)) {
        fallbackClose.click();
        closed = true;
      }
    }

    return closed;
  }

  function getSelectedSeatCount() {
    // Real TTM sidebar counter (#total_selected)
    const totalEl = document.querySelector("#total_selected");
    if (totalEl) {
      const n = parseInt((totalEl.textContent || "").trim(), 10);
      if (Number.isFinite(n) && n > 0) return n;
    }

    // Real TTM hidden input (#seatlist)
    const seatListInput = document.querySelector("#seatlist");
    if (seatListInput && seatListInput.value.trim()) {
      return seatListInput.value.split(",").filter(Boolean).length;
    }

    // Real TTM checked seats or Mock site selected seats
    const checked = document.querySelectorAll(
      "#tableseats .seatcheck, #tableseats .seatchecked, .seat.selected"
    );
    return checked.length;
  }

  async function clickSeatElement(el) {
    const before = getSelectedSeatCount();
    const evtOpts = { bubbles: true, cancelable: true, view: window };

    // Try clicking the seat element (div.seatuncheck or mock button)
    el.dispatchEvent(new MouseEvent("click", evtOpts));
    await sleep(90);

    // If count didn't change on real TTM, also click parent <td> (which holds data-info)
    if (getSelectedSeatCount() === before) {
      const parentTd = el.closest("td");
      if (parentTd && parentTd !== el) {
        parentTd.dispatchEvent(new MouseEvent("click", evtOpts));
        await sleep(90);
      }
    }
  }

  async function runSeatsStep() {
    const currentZone = getCurrentZoneName();
    updateHudUI(`ขั้นที่ 2/4: เลือกที่นั่ง${currentZone ? ` (โซน ${currentZone})` : ""}`);

    // Close any leftover modal popup first
    dismissPopups();

    const available = findAvailableSeats();
    const preferredRows = parseList(config.preferredRows);
    const chosen = pickBestSeats(available, config.seatCount, preferredRows, config.adjacentSeats);

    if (chosen.length >= config.seatCount) {
      const labels = chosen.map((s) => s.label).join(", ");
      setHudMessage(`พบที่นั่งว่าง: ${labels} กำลังกดเลือก...`);
      await appendLog(`เลือกที่นั่ง ${labels} (โซน ${currentZone || "-"})`, "เลือกที่นั่ง");

      for (const seat of chosen) {
        await clickSeatElement(seat.el);
      }

      // Wait briefly for TTM jQuery handler to update selection state
      await sleep(180);
      const selectedNow = getSelectedSeatCount();

      if (selectedNow === 0) {
        const msg = `คลิกที่นั่ง ${labels} แล้วแต่ระบบยังไม่รับค่า กำลังลองใหม่...`;
        setHudMessage(msg, "warning");
        await appendLog(msg, "เลือกที่นั่ง");
        dismissPopups();
        scheduleRefreshIfEnabled("ระบบยังไม่รับการเลือกที่นั่ง");
        return;
      }

      if (config.autoConfirm) {
        const confirmBtn = findConfirmButton();
        if (confirmBtn && !confirmBtn.disabled) {
          setHudMessage(`กด "ยืนยันที่นั่ง" (${labels}) แล้ว!`);
          await appendLog(`กดยืนยันที่นั่ง: ${labels}`, "ยืนยันที่นั่ง");
          confirmBtn.click();

          // If TTM pops up an error message (e.g., seat taken), auto-close and retry
          await sleep(450);
          if (dismissPopups()) {
            const retryMsg = "ปิดป๊อปอัปแจ้งเตือนอัตโนมัติ กำลังรีเฟรชหาที่นั่งใหม่...";
            setHudMessage(retryMsg, "warning");
            await appendLog(retryMsg, "ปิดป๊อปอัปอัตโนมัติ");
            scheduleRefreshIfEnabled("ที่นั่งอาจถูกจองไปแล้ว");
          }
        } else {
          setHudMessage("เลือกที่นั่งแล้ว แต่ปุ่มยืนยันยังไม่พร้อม", "warning");
        }
      } else {
        setHudMessage(`เลือกที่นั่ง ${labels} แล้ว — กดยืนยันด้วยตนเอง`, "success");
      }
      return;
    }

    // Not enough available seats in this zone -> try fallback zone if configured
    const priority = parseList(config.zonePriority);
    if (currentZone && priority.length > 1) {
      const storage = await chrome.storage.local.get(["botTriedZones"]);
      const tried = new Set(Array.isArray(storage.botTriedZones) ? storage.botTriedZones : []);
      tried.add(currentZone);
      const remaining = priority.filter((z) => !tried.has(z));

      if (remaining.length > 0) {
        await chrome.storage.local.set({ botTriedZones: Array.from(tried) });
        const backBtn = findBackToZonesButton();
        if (backBtn) {
          const msg = `โซน ${currentZone} ไม่มีที่นั่งพอ สลับไปลองโซน ${remaining[0]}...`;
          setHudMessage(msg);
          await appendLog(msg, "สลับโซน");
          await sleep(300);
          backBtn.click();
          return;
        }
      } else {
        await chrome.storage.local.set({ botTriedZones: [] });
      }
    }

    scheduleRefreshIfEnabled(`โซน ${currentZone || "-"} ยังไม่มีที่นั่งว่าง (${available.length}/${config.seatCount})`);
  }

  // -------------------- Step 3: Payment (STOP) --------------------
  async function runPaymentStep() {
    clearTimers();
    if (config.enabled) {
      config.enabled = false;
      await chrome.storage.local.set({ botConfig: config, botTriedZones: [] });
      await appendLog("ถึงหน้าชำระเงินแล้ว — หยุดบอทอัตโนมัติ", "หน้าชำระเงิน");
      playAlertSound();
    }
    updateHudUI("ขั้นที่ 3/4: หน้าชำระเงิน", "success");
    setHudMessage("จองที่นั่งสำเร็จ! บอทหยุดทำงานแล้ว กรุณาชำระเงินด้วยตนเอง", "success");
  }

  // -------------------- Auto-Refresh Watcher --------------------
  function scheduleRefreshIfEnabled(reason) {
    clearTimers();
    if (!config.autoRefresh) {
      setHudMessage(`${reason} (ปิด Auto-refresh อยู่)`, "warning");
      return;
    }

    const waitMs = Math.max(800, config.refreshIntervalMs || 1800);
    const targetTime = Date.now() + waitMs;

    const updateCountdown = () => {
      const left = Math.max(0, (targetTime - Date.now()) / 1000);
      setHudMessage(`${reason} • รีเฟรชเฝ้าที่นั่งใน ${left.toFixed(1)} วิ...`);
    };

    updateCountdown();
    countdownTimer = setInterval(updateCountdown, 200);
    refreshTimer = setTimeout(() => {
      clearTimers();
      if (config.enabled) {
        window.location.reload();
      }
    }, waitMs);
  }

  // -------------------- Main Bot Loop --------------------
  async function runBotCycle() {
    if (isProcessing) return;
    clearTimers();

    const step = detectStep();
    ensureHud();

    if (step === "payment") {
      await runPaymentStep();
      return;
    }

    if (!config.enabled) {
      const labels = {
        zones: "ขั้นที่ 1/4: เลือกรอบ & โซน",
        seats: "ขั้นที่ 2/4: เลือกที่นั่ง",
        unknown: "รอเปิดหน้าจองบัตร"
      };
      updateHudUI(labels[step] || "-");
      setHudMessage("บอทปิดอยู่ — กด START เพื่อเริ่มทำงาน");
      return;
    }

    const manualGate = detectManualGate();
    if (manualGate) {
      config.enabled = false;
      await chrome.storage.local.set({ botConfig: config });
      updateHudUI("หยุดชั่วคราว (Manual)", "warning");
      setHudMessage(manualGate, "warning");
      await appendLog(manualGate, "รอผู้ใช้ดำเนินการ");
      return;
    }

    isProcessing = true;
    try {
      if (step === "zones") {
        await runZonesStep();
      } else if (step === "seats") {
        await runSeatsStep();
      } else {
        updateHudUI("รอเข้าหน้าเลือกโซน/ที่นั่ง");
        setHudMessage("กรุณาเปิดหน้าเลือกโซนหรือหน้าเลือกที่นั่ง");
      }
    } finally {
      isProcessing = false;
    }
  }

  // -------------------- Init & Messaging --------------------
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg?.type === "BOT_CONFIG_UPDATED" && msg.payload) {
      config = { ...DEFAULT_CONFIG, ...msg.payload };
      updateHudUI();
      runBotCycle();
    }
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes.botConfig?.newValue) {
      config = { ...DEFAULT_CONFIG, ...changes.botConfig.newValue };
      updateHudUI();
      if (!config.enabled) {
        clearTimers();
      }
    }
  });

  function startPopupWatcher() {
    let debounceId = null;
    const observer = new MutationObserver(() => {
      if (!config.enabled) return;
      if (debounceId) return;
      debounceId = setTimeout(() => {
        debounceId = null;
        if (config.enabled) {
          dismissPopups();
        }
      }, 220);
    });
    if (document.body) {
      observer.observe(document.body, { childList: true, subtree: true });
    }
  }

  async function init() {
    try {
      const data = await chrome.storage.local.get(["botConfig"]);
      config = { ...DEFAULT_CONFIG, ...(data.botConfig || {}) };
    } catch {
      config = { ...DEFAULT_CONFIG };
    }
    ensureHud();
    startPopupWatcher();
    // Slight delay so SPA / dynamic DOM finishes painting
    setTimeout(runBotCycle, 350);
  }

  init();
})();
