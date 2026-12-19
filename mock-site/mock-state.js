window.MockTTM = (() => {
  const SCENARIO_KEY = "mock_ttm_scenario";
  const DROP_TIME_KEY = "mock_ttm_drop_at";
  const BOOKING_KEY = "mock_ttm_booking";

  const ZONE_PRICES = { A: 2500, B: 2000 };

  const SCENARIOS = {
    normal: {
      label: "ปกติ (โซน A & B มีที่นั่งว่าง)",
      seats: {
        A: ["W-23", "T-22", "Q-01", "P-22", "N-26"],
        B: ["Q-10", "Q-11", "Q-12", "P-05", "P-06"]
      }
    },
    zoneA_full: {
      label: "โซน A เต็ม (ทดสอบ Fallback ไปโซน B)",
      seats: {
        A: [],
        B: ["Q-10", "Q-11", "Q-12", "P-05", "P-06"]
      }
    },
    drop_after_5s: {
      label: "บัตรหมด -> ที่นั่งหลุดใน 5 วิ (ทดสอบ Auto-refresh)",
      seatsBefore: { A: [], B: [] },
      seatsAfter: { A: ["Q-01", "Q-02", "P-22"], B: ["Q-10", "Q-11"] }
    }
  };

  function getScenario() {
    return localStorage.getItem(SCENARIO_KEY) || "normal";
  }

  function setScenario(name) {
    localStorage.setItem(SCENARIO_KEY, name);
    if (name === "drop_after_5s") {
      localStorage.setItem(DROP_TIME_KEY, String(Date.now() + 5000));
    } else {
      localStorage.removeItem(DROP_TIME_KEY);
    }
    window.location.reload();
  }

  function getAvailableSeatsForZone(zone) {
    const z = (zone || "A").toUpperCase();
    const scenario = getScenario();

    if (scenario === "drop_after_5s") {
      const dropAt = parseInt(localStorage.getItem(DROP_TIME_KEY) || "0", 10);
      if (!dropAt || Date.now() < dropAt) {
        return SCENARIOS.drop_after_5s.seatsBefore[z] || [];
      }
      return SCENARIOS.drop_after_5s.seatsAfter[z] || [];
    }

    return (SCENARIOS[scenario]?.seats?.[z]) || [];
  }

  function getDropRemainingSec() {
    if (getScenario() !== "drop_after_5s") return null;
    const dropAt = parseInt(localStorage.getItem(DROP_TIME_KEY) || "0", 10);
    if (!dropAt) return 5;
    return Math.max(0, Math.ceil((dropAt - Date.now()) / 1000));
  }

  function saveBooking(booking) {
    localStorage.setItem(BOOKING_KEY, JSON.stringify(booking));
  }

  function getBooking() {
    try {
      return JSON.parse(localStorage.getItem(BOOKING_KEY) || "null");
    } catch {
      return null;
    }
  }

  function renderTestBar(containerId) {
    const el = document.getElementById(containerId);
    if (!el) return;
    const current = getScenario();
    const remain = getDropRemainingSec();

    el.innerHTML = `
      <div class="test-bar-title">โหมดทดสอบ (Mock ThaiTicketMajor)</div>
      <div class="test-bar-actions">
        <button class="test-btn ${current === "normal" ? "active" : ""}" data-sc="normal">1. ปกติ (A & B ว่าง)</button>
        <button class="test-btn ${current === "zoneA_full" ? "active" : ""}" data-sc="zoneA_full">2. โซน A เต็ม (Fallback -> B)</button>
        <button class="test-btn ${current === "drop_after_5s" ? "active" : ""}" data-sc="drop_after_5s">3. เฝ้าที่นั่งหลุด (หลุดใน 5 วิ)</button>
        <span class="test-status" id="mockTestStatus">
          ${current === "drop_after_5s" ? (remain > 0 ? `ที่นั่งจะหลุดใน ~${remain} วิ` : "ที่นั่งหลุดแล้ว! (โซน A: Q-01, Q-02)") : SCENARIOS[current].label}
        </span>
      </div>
    `;

    el.querySelectorAll("[data-sc]").forEach((btn) => {
      btn.addEventListener("click", () => setScenario(btn.getAttribute("data-sc")));
    });
  }

  return {
    ZONE_PRICES,
    getScenario,
    setScenario,
    getAvailableSeatsForZone,
    saveBooking,
    getBooking,
    renderTestBar
  };
})();
