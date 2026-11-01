const clampPercent = (value) => Number.isFinite(value)
  ? Math.max(0, Math.min(100, Math.round(value)))
  : null;

const formatUptime = (seconds) => {
  const totalMinutes = Math.floor(Math.max(0, seconds || 0) / 60);
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;
  return days ? `${days}D ${hours}H ${minutes}M` : `${hours}H ${minutes}M`;
};

export function initSystemHud(containerId) {
  const container = document.getElementById(containerId);
  const hud = document.getElementById('system-hud');
  if (!container || !hud) return { toggle() {}, close() {} };

  const fields = {
    gpuName: document.getElementById('hud-gpu-name'),
    batteryLevel: document.getElementById('hud-battery-level'),
    batteryBar: document.getElementById('hud-battery-bar'),
    uptime: document.getElementById('hud-uptime'),
    chargeStatus: document.getElementById('hud-charge-status'),
    source: document.getElementById('hud-source'),
    sideGpuName: document.getElementById('side-gpu-name'),
    sideCpuLevel: document.getElementById('side-cpu-level'),
    sideCpuBar: document.getElementById('side-cpu-bar'),
    sideCpuTemperature: document.getElementById('side-cpu-temperature'),
    sideCpuTemperatureBar: document.getElementById('side-cpu-temperature-bar'),
    sideMemoryLevel: document.getElementById('side-memory-level'),
    sideMemoryBar: document.getElementById('side-memory-bar'),
    sideBatteryLevel: document.getElementById('side-battery-level'),
    sideBatteryBar: document.getElementById('side-battery-bar'),
    sideChargeStatus: document.getElementById('side-charge-status'),
    sideUptime: document.getElementById('side-uptime'),
    sideSource: document.getElementById('side-source'),
  };
  if (Object.values(fields).some((field) => !field)) return { toggle() {}, close() {} };

  let isOpen = false;
  let requestToken = 0;
  let mockTick = 0;
  let refreshTimer = null;

  const mockMetrics = (source) => {
    mockTick += 1;
    return {
      name: 'VIRTUAL GPU // DEMO MODE',
      level: 86,
      cpuPercent: 12 + (mockTick % 5) * 4,
      cpuTemperatureC: 48 + (mockTick % 6) * 2,
      cpuCriticalC: 105,
      memoryPercent: 48 + (mockTick % 4) * 3,
      status: 'Discharging',
      uptimeSeconds: 92841,
      source,
    };
  };

  const paint = (metrics) => {
    const batteryLevel = clampPercent(metrics.level);
    fields.gpuName.textContent = metrics.name || 'GPU MODEL UNAVAILABLE';
    fields.batteryLevel.textContent = batteryLevel === null ? 'N/A' : `${batteryLevel}%`;
    fields.batteryBar.style.width = `${batteryLevel ?? 0}%`;
    const uptime = formatUptime(metrics.uptimeSeconds);
    const chargeStatus = `POWER: ${(metrics.status || 'N/A').toUpperCase()}`;
    const source = (metrics.source || 'SYSTEM API').toUpperCase();
    fields.uptime.textContent = uptime;
    fields.chargeStatus.textContent = chargeStatus;
    fields.source.textContent = source;
    fields.sideGpuName.textContent = metrics.name || 'GPU MODEL UNAVAILABLE';
    const cpuPercent = clampPercent(metrics.cpuPercent);
    const memoryPercent = clampPercent(metrics.memoryPercent);
    fields.sideCpuLevel.textContent = cpuPercent === null ? 'N/A' : `${cpuPercent}%`;
    fields.sideCpuBar.style.width = `${cpuPercent ?? 0}%`;
    const cpuTemperature = Number.isFinite(metrics.cpuTemperatureC) && metrics.cpuTemperatureC >= 0
      ? Math.round(metrics.cpuTemperatureC)
      : null;
    const criticalTemperature = Number.isFinite(metrics.cpuCriticalC) ? metrics.cpuCriticalC : 105;
    fields.sideCpuTemperature.textContent = cpuTemperature === null ? 'N/A' : `${cpuTemperature}°C`;
    fields.sideCpuTemperatureBar.style.width = `${cpuTemperature === null ? 0 : Math.min(100, Math.round((cpuTemperature / criticalTemperature) * 100))}%`;
    const thermalWarning = cpuTemperature !== null && Number.isFinite(metrics.thermalWarningC)
      && cpuTemperature >= metrics.thermalWarningC;
    fields.sideCpuTemperature.closest('.resource-block')?.classList.toggle('thermal-warning', thermalWarning);
    fields.sideMemoryLevel.textContent = memoryPercent === null ? 'N/A' : `${memoryPercent}%`;
    fields.sideMemoryBar.style.width = `${memoryPercent ?? 0}%`;
    fields.sideBatteryLevel.textContent = batteryLevel === null ? 'N/A' : `${batteryLevel}%`;
    fields.sideBatteryBar.style.width = `${batteryLevel ?? 0}%`;
    fields.sideChargeStatus.textContent = chargeStatus;
    fields.sideUptime.textContent = uptime;
    fields.sideSource.textContent = source;
  };

  const refresh = async () => {
    const token = ++requestToken;
    let metrics;
    try {
      metrics = typeof window.cyberSystem?.getHudMetrics === 'function'
        ? await window.cyberSystem.getHudMetrics()
        : mockMetrics('MOCK PREVIEW');
    } catch {
      metrics = mockMetrics('MOCK FALLBACK');
    }
    if (token === requestToken) paint(metrics);
  };

  const open = () => {
    if (isOpen) return;
    isOpen = true;
    hud.hidden = false;
    hud.setAttribute('aria-hidden', 'false');
    hud.classList.add('hud-visible');
    refresh();
    window.clearInterval(refreshTimer);
    refreshTimer = window.setInterval(refresh, 3000);
  };

  const close = () => {
    if (!isOpen) return;
    isOpen = false;
    requestToken += 1;
    window.clearInterval(refreshTimer);
    refreshTimer = null;
    hud.classList.remove('hud-visible');
    hud.setAttribute('aria-hidden', 'true');
    hud.hidden = true;
  };

  document.getElementById('hud-close')?.addEventListener('click', close);
  refresh();
  refreshTimer = window.setInterval(refresh, 3000);
  return { toggle: () => (isOpen ? close() : open()), close };
}
