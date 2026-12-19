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

const els = {
  statusBadge: document.getElementById("statusBadge"),
  toggleBtn: document.getElementById("toggleBtn"),
  resetLogBtn: document.getElementById("resetLogBtn"),
  form: document.getElementById("settingsForm"),
  showtimeKeyword: document.getElementById("showtimeKeyword"),
  zonePriority: document.getElementById("zonePriority"),
  seatCount: document.getElementById("seatCount"),
  preferredRows: document.getElementById("preferredRows"),
  adjacentSeats: document.getElementById("adjacentSeats"),
  autoConfirm: document.getElementById("autoConfirm"),
  autoRefresh: document.getElementById("autoRefresh"),
  soundAlert: document.getElementById("soundAlert"),
  refreshIntervalMs: document.getElementById("refreshIntervalMs"),
  refreshIntervalGroup: document.getElementById("refreshIntervalGroup"),
  currentStepLabel: document.getElementById("currentStepLabel"),
  logList: document.getElementById("logList")
};

let currentConfig = { ...DEFAULT_CONFIG };

function renderStatus(enabled) {
  if (enabled) {
    els.statusBadge.textContent = "กำลังทำงาน";
    els.statusBadge.className = "badge badge-on";
    els.toggleBtn.textContent = "หยุดบอท (STOP)";
    els.toggleBtn.classList.add("running");
  } else {
    els.statusBadge.textContent = "ปิดอยู่";
    els.statusBadge.className = "badge badge-off";
    els.toggleBtn.textContent = "เริ่มทำงาน (START)";
    els.toggleBtn.classList.remove("running");
  }
}

function renderLogs(logs = [], stepLabel = "-") {
  els.currentStepLabel.textContent = stepLabel || "-";
  els.logList.innerHTML = "";
  if (!logs.length) {
    const li = document.createElement("li");
    li.className = "log-empty";
    li.textContent = "ยังไม่มีประวัติการทำงาน";
    els.logList.appendChild(li);
    return;
  }
  logs.slice(-12).reverse().forEach((entry) => {
    const li = document.createElement("li");
    li.textContent = `[${entry.time}] ${entry.message}`;
    els.logList.appendChild(li);
  });
}

function readFormIntoConfig() {
  const interval = parseInt(els.refreshIntervalMs.value, 10);
  return {
    ...currentConfig,
    showtimeKeyword: els.showtimeKeyword.value.trim(),
    zonePriority: els.zonePriority.value.trim(),
    seatCount: Math.max(1, Math.min(6, parseInt(els.seatCount.value, 10) || 1)),
    preferredRows: els.preferredRows.value.trim(),
    adjacentSeats: els.adjacentSeats.checked,
    autoConfirm: els.autoConfirm.checked,
    autoRefresh: els.autoRefresh.checked,
    soundAlert: els.soundAlert.checked,
    refreshIntervalMs: Number.isFinite(interval) ? Math.max(800, Math.min(30000, interval)) : 1800
  };
}

function populateForm(config) {
  els.showtimeKeyword.value = config.showtimeKeyword || "";
  els.zonePriority.value = config.zonePriority || "";
  els.seatCount.value = String(config.seatCount || 1);
  els.preferredRows.value = config.preferredRows || "";
  els.adjacentSeats.checked = Boolean(config.adjacentSeats);
  els.autoConfirm.checked = Boolean(config.autoConfirm);
  els.autoRefresh.checked = Boolean(config.autoRefresh);
  els.soundAlert.checked = Boolean(config.soundAlert);
  els.refreshIntervalMs.value = String(config.refreshIntervalMs || 1800);
  els.refreshIntervalGroup.style.opacity = config.autoRefresh ? "1" : "0.5";
  renderStatus(Boolean(config.enabled));
}

async function notifyActiveTab(type, payload) {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab && tab.id) {
      chrome.tabs.sendMessage(tab.id, { type, payload }).catch(() => {});
    }
  } catch {
    // Ignore when active tab doesn't have the content script
  }
}

async function saveConfig(nextConfig) {
  currentConfig = { ...DEFAULT_CONFIG, ...nextConfig };
  await chrome.storage.local.set({ botConfig: currentConfig });
  renderStatus(currentConfig.enabled);
  await notifyActiveTab("BOT_CONFIG_UPDATED", currentConfig);
}

async function loadState() {
  const data = await chrome.storage.local.get(["botConfig", "botLogs", "botStep"]);
  currentConfig = { ...DEFAULT_CONFIG, ...(data.botConfig || {}) };
  populateForm(currentConfig);
  renderLogs(data.botLogs || [], data.botStep || "-");
}

els.autoRefresh.addEventListener("change", () => {
  els.refreshIntervalGroup.style.opacity = els.autoRefresh.checked ? "1" : "0.5";
});

els.form.addEventListener("submit", async (e) => {
  e.preventDefault();
  const updated = readFormIntoConfig();
  await saveConfig(updated);
  const saveBtn = els.form.querySelector(".btn-save");
  const prev = saveBtn.textContent;
  saveBtn.textContent = "บันทึกแล้ว ✓";
  setTimeout(() => {
    saveBtn.textContent = prev;
  }, 1000);
});

els.toggleBtn.addEventListener("click", async () => {
  const updated = readFormIntoConfig();
  updated.enabled = !currentConfig.enabled;
  // Reset tried-zones state when starting fresh
  if (updated.enabled) {
    await chrome.storage.local.set({ botTriedZones: [] });
  }
  await saveConfig(updated);
});

els.resetLogBtn.addEventListener("click", async () => {
  await chrome.storage.local.set({ botLogs: [], botTriedZones: [] });
  renderLogs([], els.currentStepLabel.textContent);
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  if (changes.botConfig) {
    currentConfig = { ...DEFAULT_CONFIG, ...(changes.botConfig.newValue || {}) };
    renderStatus(currentConfig.enabled);
  }
  if (changes.botLogs || changes.botStep) {
    chrome.storage.local.get(["botLogs", "botStep"], (data) => {
      renderLogs(data.botLogs || [], data.botStep || "-");
    });
  }
});

loadState();
