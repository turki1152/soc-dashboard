/* ═══════════════════════════════════════════════════════════════════════════
   SOC Dashboard — Frontend Logic
   Socket.IO client · Chart.js charts · UI updates · Process management
   ═══════════════════════════════════════════════════════════════════════════ */

'use strict';

// ── Constants ────────────────────────────────────────────────────────────────
const HISTORY = 60;   // seconds of chart history

// ── State ─────────────────────────────────────────────────────────────────
let currentTab      = 'dashboard';
let lastStats       = null;
let lastProcesses   = [];
let lastSecurity    = null;
let lastNetConns    = [];
let lastEvents      = [];
let evFilter        = 'all';
let secConnFilter   = 'all';
let pendingKillPid  = null;
let pendingKillName = '';

// Rolling history arrays
const hist = {
  cpu:      Array(HISTORY).fill(0),
  download: Array(HISTORY).fill(0),
  upload:   Array(HISTORY).fill(0),
  labels:   Array.from({length: HISTORY}, (_, i) => `-${HISTORY - i}s`),
};

// ── Charts ────────────────────────────────────────────────────────────────
let chartCpuDash, chartRamDash, chartNetDash, chartRamSys, chartNetSys;

// ── Socket ────────────────────────────────────────────────────────────────
const socket = io();

socket.on('connect',    () => showToast('Connected to SOC Dashboard', 'success'));
socket.on('disconnect', () => showToast('Connection lost — reconnecting…', 'error'));
socket.on('stats_update', handleUpdate);

// ═══════════════════════════════════════════════════════════════════════════
// INIT
// ═══════════════════════════════════════════════════════════════════════════

document.addEventListener('DOMContentLoaded', () => {
  initTabs();
  initCharts();
  initClock();
  loadSettings();
  initFilters();
});

// ── Tab switching ─────────────────────────────────────────────────────────
function initTabs() {
  document.querySelectorAll('.nav-item').forEach(el => {
    el.addEventListener('click', e => {
      e.preventDefault();
      const tab = el.dataset.tab;
      switchTab(tab);
    });
  });
}

function switchTab(tab) {
  currentTab = tab;
  document.querySelectorAll('.tab').forEach(s => s.classList.remove('active'));
  document.querySelectorAll('.nav-item').forEach(n => n.classList.remove('active'));
  document.getElementById('tab-' + tab)?.classList.add('active');
  document.getElementById('nav-' + tab)?.classList.add('active');

  // Redraw tab-specific content from cached data
  if (lastStats) {
    switch (tab) {
      case 'system':    updateSystem(lastStats); break;
      case 'network':   updateNetwork(lastStats); break;
      case 'security':  updateSecurity(lastStats); break;
      case 'processes': renderProcesses(); break;
      case 'events':    renderEvents(); break;
    }
  }
  // Force chart resize
  setTimeout(() => {
    [chartCpuDash, chartRamDash, chartNetDash, chartRamSys, chartNetSys]
      .forEach(c => c?.resize());
  }, 50);
}

// ── Clock ─────────────────────────────────────────────────────────────────
function initClock() {
  const el = document.getElementById('clock');
  setInterval(() => {
    const now = new Date();
    el.textContent = now.toLocaleTimeString('en-GB');
  }, 1000);
}

// ═══════════════════════════════════════════════════════════════════════════
// CHART INIT
// ═══════════════════════════════════════════════════════════════════════════

Chart.defaults.color = '#475569';
Chart.defaults.font.family = "'JetBrains Mono', monospace";

function gradient(ctx, colorHex) {
  const g = ctx.createLinearGradient(0, 0, 0, 200);
  g.addColorStop(0, colorHex + '55');
  g.addColorStop(1, colorHex + '00');
  return g;
}

function lineDataset(label, data, color, fill = true) {
  return {
    label, data,
    borderColor: color,
    backgroundColor: fill ? 'transparent' : 'transparent',
    borderWidth: 2,
    pointRadius: 0,
    fill: false,
    tension: 0.4,
  };
}

const commonOpts = {
  responsive: true,
  maintainAspectRatio: false,
  animation: { duration: 0 },
  plugins: { legend: { display: false }, tooltip: { enabled: false } },
  scales: {
    x: { display: false },
    y: {
      min: 0, max: 100,
      grid:  { color: 'rgba(255,255,255,0.04)' },
      ticks: { color: '#475569', font: { size: 9 }, maxTicksLimit: 5,
               callback: v => v + '%' },
      border: { display: false },
    },
  },
};

function initCharts() {
  // ── CPU (dashboard) ──────────────────────────────────────────────────────
  const ctxCpuD = document.getElementById('chart-cpu-dash').getContext('2d');
  chartCpuDash = new Chart(ctxCpuD, {
    type: 'line',
    data: {
      labels: [...hist.labels],
      datasets: [lineDataset('CPU', [...hist.cpu], '#00ff9d')],
    },
    options: {
      ...commonOpts,
      plugins: {
        ...commonOpts.plugins,
        filler: { propagate: false },
      },
    },
  });
  // fill with gradient after creation
  chartCpuDash.data.datasets[0].backgroundColor = gradient(ctxCpuD, '#00ff9d');
  chartCpuDash.data.datasets[0].fill = true;
  chartCpuDash.update('none');

  // ── RAM (dashboard donut) ────────────────────────────────────────────────
  const ctxRamD = document.getElementById('chart-ram-dash').getContext('2d');
  chartRamDash = new Chart(ctxRamD, {
    type: 'doughnut',
    data: {
      datasets: [{
        data: [0, 100],
        backgroundColor: ['#00d4ff', 'rgba(255,255,255,0.05)'],
        borderColor:      ['#00d4ff', 'transparent'],
        borderWidth: 2,
      }],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: { duration: 400 },
      cutout: '72%',
      plugins: { legend: { display: false }, tooltip: { enabled: false } },
    },
  });

  // ── Network (dashboard) ──────────────────────────────────────────────────
  const ctxNetD = document.getElementById('chart-net-dash').getContext('2d');
  chartNetDash = new Chart(ctxNetD, {
    type: 'line',
    data: {
      labels: [...hist.labels],
      datasets: [
        lineDataset('↓', [...hist.download], '#00ff9d'),
        lineDataset('↑', [...hist.upload],   '#ff8c42'),
      ],
    },
    options: {
      ...commonOpts,
      scales: {
        ...commonOpts.scales,
        y: { ...commonOpts.scales.y, max: undefined, ticks: { color: '#475569', font: { size: 9 }, maxTicksLimit: 4, callback: v => fmtSpeed(v, 0) } },
      },
    },
  });
  chartNetDash.data.datasets[0].backgroundColor = gradient(ctxNetD, '#00ff9d');
  chartNetDash.data.datasets[0].fill = true;
  chartNetDash.update('none');

  // ── RAM (system bar) ─────────────────────────────────────────────────────
  const ctxRamS = document.getElementById('chart-ram-sys').getContext('2d');
  chartRamSys = new Chart(ctxRamS, {
    type: 'line',
    data: {
      labels: [...hist.labels],
      datasets: [lineDataset('RAM', [...hist.cpu], '#00d4ff')],
    },
    options: { ...commonOpts },
  });
  chartRamSys.data.datasets[0].backgroundColor = gradient(ctxRamS, '#00d4ff');
  chartRamSys.data.datasets[0].fill = true;
  chartRamSys.update('none');

  // ── Network (system full) ────────────────────────────────────────────────
  const ctxNetS = document.getElementById('chart-net-sys').getContext('2d');
  chartNetSys = new Chart(ctxNetS, {
    type: 'line',
    data: {
      labels: [...hist.labels],
      datasets: [
        lineDataset('↓', [...hist.download], '#00ff9d'),
        lineDataset('↑', [...hist.upload],   '#ff8c42'),
      ],
    },
    options: {
      ...commonOpts,
      scales: {
        ...commonOpts.scales,
        y: { ...commonOpts.scales.y, max: undefined, ticks: { color: '#475569', font: { size: 9 }, maxTicksLimit: 5, callback: v => fmtSpeed(v, 0) } },
      },
    },
  });
  chartNetSys.data.datasets[0].backgroundColor = gradient(ctxNetS, '#00ff9d');
  chartNetSys.data.datasets[0].fill = true;
  chartNetSys.update('none');
}

// ═══════════════════════════════════════════════════════════════════════════
// MAIN UPDATE HANDLER
// ═══════════════════════════════════════════════════════════════════════════

function handleUpdate(data) {
  lastStats     = data;
  lastEvents    = data.events || [];
  lastProcesses = data.processes || [];
  lastSecurity  = data.security;

  // Push to history
  const cpu = data.system.cpu.percent;
  const ram = data.system.ram.percent;
  const dl  = data.network.download_speed;
  const ul  = data.network.upload_speed;

  pushHist(hist.cpu,      cpu);
  pushHist(hist.download, dl);
  pushHist(hist.upload,   ul);

  // Always update: header + dashboard overview
  updateHeader(data);
  updateDashboardOverview(data);
  updateCharts(data);

  // Update active tab
  switch (currentTab) {
    case 'system':    updateSystem(data);   break;
    case 'network':   updateNetwork(data);  break;
    case 'security':  updateSecurity(data); break;
    case 'processes': renderProcesses();    break;
    case 'events':    renderEvents();       break;
  }
}

// ── History helper ────────────────────────────────────────────────────────
function pushHist(arr, val) {
  arr.push(val);
  if (arr.length > HISTORY) arr.shift();
}

// ── Chart update ──────────────────────────────────────────────────────────
function updateCharts(data) {
  const dl = data.network.download_speed;
  const ul = data.network.upload_speed;
  const maxNet = Math.max(...hist.download, ...hist.upload, 1024);

  // CPU dash
  chartCpuDash.data.datasets[0].data = [...hist.cpu];
  chartCpuDash.update('none');

  // RAM donut
  const rp = data.system.ram.percent;
  chartRamDash.data.datasets[0].data = [rp, 100 - rp];
  chartRamDash.update();

  // Net dash
  chartNetDash.data.datasets[0].data = [...hist.download];
  chartNetDash.data.datasets[1].data = [...hist.upload];
  chartNetDash.options.scales.y.max  = maxNet * 1.1;
  chartNetDash.update('none');

  // RAM sys (same hist as cpu but using ram)
  chartRamSys.data.datasets[0].data = [...hist.cpu]; // will be overridden below
  // Actually use ram hist — we need separate hist for ram
  // (already pushing to hist.cpu by mistake — fix: we'll use a separate approach)
  // For now, we store ram separately:
  chartRamSys.data.datasets[0].data = hist._ram || Array(HISTORY).fill(rp);
  if (!hist._ram) hist._ram = Array(HISTORY).fill(rp);
  pushHist(hist._ram, rp);
  chartRamSys.data.datasets[0].data = [...hist._ram];
  chartRamSys.options.scales.y.max = 100;
  chartRamSys.update('none');

  // Net sys
  chartNetSys.data.datasets[0].data = [...hist.download];
  chartNetSys.data.datasets[1].data = [...hist.upload];
  chartNetSys.options.scales.y.max  = maxNet * 1.1;
  chartNetSys.update('none');
}

// ═══════════════════════════════════════════════════════════════════════════
// HEADER
// ═══════════════════════════════════════════════════════════════════════════

function updateHeader(data) {
  setText('h-cpu-val',    data.system.cpu.percent.toFixed(1) + '%');
  setText('h-ram-val',    data.system.ram.percent.toFixed(1) + '%');
  setText('h-dl-val',     fmtSpeed(data.network.download_speed));
  setText('h-ul-val',     fmtSpeed(data.network.upload_speed));
  setText('h-uptime-val', fmtUptime(data.system.uptime, true));

  // Color-code CPU chip
  colorChip('h-cpu', data.system.cpu.percent, 90, 75);
  colorChip('h-ram', data.system.ram.percent, 85, 70);

  // Security nav badge
  const susp = (data.security.suspicious_ports || []).length;
  const badge = document.getElementById('nav-security-badge');
  if (susp > 0) { badge.textContent = susp; badge.style.display = ''; }
  else badge.style.display = 'none';

  // Events nav badge
  const warnCount = lastEvents.filter(e => e.severity !== 'INFO').length;
  const evBadge = document.getElementById('nav-events-badge');
  if (warnCount > 0) { evBadge.textContent = warnCount; evBadge.style.display = ''; }
  else evBadge.style.display = 'none';
}

function colorChip(id, val, danger, warn) {
  const el = document.getElementById(id);
  if (!el) return;
  el.style.borderColor = val >= danger ? 'rgba(255,59,92,0.4)' :
                         val >= warn   ? 'rgba(245,197,66,0.4)' :
                         'rgba(255,255,255,0.07)';
}

// ═══════════════════════════════════════════════════════════════════════════
// DASHBOARD OVERVIEW
// ═══════════════════════════════════════════════════════════════════════════

function updateDashboardOverview(data) {
  const { system, network, security } = data;

  // CPU badge
  setText('d-cpu-pct', system.cpu.percent.toFixed(1) + '%');

  // RAM
  setText('d-ram-pct',       system.ram.percent.toFixed(1) + '%');
  setText('d-ram-donut-pct', system.ram.percent.toFixed(0) + '%');
  setText('d-ram-used',  fmtBytes(system.ram.used));
  setText('d-ram-free',  fmtBytes(system.ram.available));
  setText('d-ram-total', fmtBytes(system.ram.total));

  // Network
  setText('d-dl-val', fmtSpeed(network.download_speed));
  setText('d-ul-val', fmtSpeed(network.upload_speed));

  // Security summary
  setText('d-open-ports',    security.open_ports.length);
  setText('d-suspicious',    security.suspicious_ports.length);
  setText('d-connections',   security.connections.length);
  setText('d-failed-logins', security.failed_logins);

  // Disk bars (dashboard mini)
  renderDiskBarsMini(system.disks);

  // Mini event list
  renderMiniEvents(lastEvents.slice(0, 8));

  // Event badge
  const w = lastEvents.filter(e => e.severity !== 'INFO').length;
  const b = document.getElementById('d-event-badge');
  if (w > 0) { b.textContent = w; b.style.display = ''; }
  else b.style.display = 'none';
}

function renderDiskBarsMini(disks) {
  const el = document.getElementById('disk-bars-dash');
  if (!el) return;
  el.innerHTML = disks.map(d => {
    const cls = d.percent >= 90 ? 'danger' : d.percent >= 75 ? 'warn' : '';
    return `
      <div class="disk-bar-item">
        <div class="disk-bar-head">
          <span class="disk-bar-label">${escHtml(d.mountpoint)}</span>
          <span class="disk-bar-pct">${d.percent}%</span>
        </div>
        <div class="disk-bar-track">
          <div class="disk-bar-fill ${cls}" style="width:${d.percent}%"></div>
        </div>
      </div>`;
  }).join('');
}

function renderMiniEvents(events) {
  const el = document.getElementById('mini-event-list');
  if (!el) return;
  if (!events.length) { el.innerHTML = '<div class="empty-state">No events logged yet</div>'; return; }
  el.innerHTML = events.map(e => `
    <div class="mini-event ${e.severity}">
      <span class="mini-ev-sev" style="color:${sevColor(e.severity)}">${e.severity}</span>
      <span class="mini-ev-msg">${escHtml(e.message)}</span>
      <span class="mini-ev-time">${fmtTime(e.timestamp)}</span>
    </div>`).join('');
}

// ═══════════════════════════════════════════════════════════════════════════
// SYSTEM TAB
// ═══════════════════════════════════════════════════════════════════════════

function updateSystem(data) {
  const { system } = data;

  // CPU cores
  const coresEl = document.getElementById('cores-grid');
  if (coresEl) {
    coresEl.innerHTML = system.cpu.per_core.map((pct, i) => `
      <div class="core-item">
        <div class="core-label">Core ${i}</div>
        <div class="core-bar"><div class="core-fill" style="width:${pct}%;background:${pct>80?'#ff3b5c':pct>60?'#f5c542':'#00ff9d'}"></div></div>
        <div class="core-pct" style="color:${pct>80?'#ff3b5c':pct>60?'#f5c542':'#00ff9d'}">${pct.toFixed(0)}%</div>
      </div>`).join('');
  }
  const freq = system.cpu.freq;
  setText('sys-freq', freq ? `${(freq.current/1000).toFixed(2)} GHz / ${(freq.max/1000).toFixed(2)} GHz max` : '—');
  setText('sys-cores', `${system.cpu.physical_count} physical / ${system.cpu.count} logical`);

  // RAM
  setText('sys-ram-total', fmtBytes(system.ram.total));
  setText('sys-ram-used',  fmtBytes(system.ram.used));
  setText('sys-ram-avail', fmtBytes(system.ram.available));
  setText('sys-swap-used', fmtBytes(system.swap.used) + ` (${system.swap.percent}%)`);

  // Uptime
  setText('sys-uptime', fmtUptime(system.uptime));

  // Battery
  if (system.battery) {
    showEl('battery-sep'); showEl('battery-section');
    const b = system.battery;
    const fillEl = document.getElementById('battery-fill');
    if (fillEl) {
      fillEl.style.width = b.percent + '%';
      fillEl.style.background = b.percent < 20 ? '#ff3b5c' : b.percent < 50 ? '#f5c542' : 'linear-gradient(90deg,#00ff9d,#00d4ff)';
    }
    setText('battery-pct',    b.percent + '%');
    setText('battery-status', b.plugged ? 'Charging' : 'On Battery');
    setText('battery-time',   b.secsleft > 0 ? fmtUptime(b.secsleft) : '—');
  } else {
    hideEl('battery-sep'); hideEl('battery-section');
  }

  // Temperatures
  const tempList = document.getElementById('temp-list');
  const tempNone = document.getElementById('temp-none');
  if (tempList) {
    const temps = system.temps;
    const keys  = Object.keys(temps);
    if (keys.length > 0) {
      showEl('temp-sep');
      hideEl('temp-none');
      tempList.innerHTML = keys.flatMap(k => temps[k]).map(t => {
        const col = t.current > (t.critical || 90) ? '#ff3b5c' : t.current > (t.high || 75) ? '#f5c542' : '#00ff9d';
        return `<div class="temp-item">
          <span class="temp-name">${escHtml(t.label)}</span>
          <span class="temp-val" style="color:${col}">${t.current.toFixed(1)} °C</span>
        </div>`;
      }).join('');
    } else {
      hideEl('temp-sep');
      showEl('temp-none');
      tempList.innerHTML = '';
    }
  }

  // Disk partitions full — redesigned spacious layout
  const diskParts = document.getElementById('disk-partitions');
  if (diskParts) {
    diskParts.innerHTML = system.disks.map(d => {
      const cls = d.percent >= 90 ? 'danger' : d.percent >= 75 ? 'warn' : 'ok';
      return `<div class="disk-part">
        <div class="disk-part-top">
          <span>
            <span class="disk-part-name">${escHtml(d.mountpoint)}</span>
            <span class="disk-part-fs">${escHtml(d.fstype)}</span>
          </span>
          <span class="disk-part-pct-big ${cls}">${d.percent}%</span>
        </div>
        <div class="disk-part-bar-track">
          <div class="disk-part-bar-fill ${cls === 'ok' ? '' : cls}" style="width:${d.percent}%"></div>
        </div>
        <div class="disk-part-sizes">
          <div class="disk-part-stat">
            <div class="disk-part-stat-k">Used</div>
            <div class="disk-part-stat-v">${fmtBytes(d.used)}</div>
          </div>
          <div class="disk-part-stat">
            <div class="disk-part-stat-k">Free</div>
            <div class="disk-part-stat-v">${fmtBytes(d.free)}</div>
          </div>
          <div class="disk-part-stat">
            <div class="disk-part-stat-k">Total</div>
            <div class="disk-part-stat-v">${fmtBytes(d.total)}</div>
          </div>
          <div class="disk-part-stat">
            <div class="disk-part-stat-k">Device</div>
            <div class="disk-part-stat-v">${escHtml(d.device.split('\\').pop() || d.device)}</div>
          </div>
        </div>
      </div>`;
    }).join('');
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// NETWORK TAB
// ═══════════════════════════════════════════════════════════════════════════

function updateNetwork(data) {
  const net = data.network;
  setText('n-dl-cur',      fmtSpeed(net.download_speed));
  setText('n-ul-cur',      fmtSpeed(net.upload_speed));
  setText('n-total-dl',    fmtBytes(net.bytes_recv));
  setText('n-total-ul',    fmtBytes(net.bytes_sent));
  setText('n-conn-count',  net.connections_count);
  setText('n-pkt-sent',    net.packets_sent.toLocaleString());
  setText('n-pkt-recv',    net.packets_recv.toLocaleString());

  // Interfaces
  const ifaceEl = document.getElementById('interfaces-list');
  if (ifaceEl) {
    ifaceEl.innerHTML = net.interfaces.length
      ? net.interfaces.map(i => `
          <div class="iface-item">
            <span class="iface-name">${escHtml(i.name)}</span>
            <span class="iface-ip">${escHtml(i.ip)}</span>
            <span class="iface-mask">${escHtml(i.netmask)}</span>
          </div>`).join('')
      : '<div class="empty-state">No interfaces found</div>';
  }

  // Connections table
  lastNetConns = data.security.connections;
  renderNetConns();
}

function renderNetConns() {
  const search = (document.getElementById('net-conn-search')?.value || '').toLowerCase();
  const tbody  = document.getElementById('net-conn-tbody');
  if (!tbody) return;

  let rows = lastNetConns.filter(c =>
    !search ||
    c.process.toLowerCase().includes(search) ||
    c.local.includes(search) ||
    c.remote.includes(search)
  );

  tbody.innerHTML = rows.length
    ? rows.map(c => `<tr>
        <td>${c.pid || '—'}</td>
        <td>${escHtml(c.process)}</td>
        <td>${escHtml(c.local)}</td>
        <td>${c.remote ? escHtml(c.remote) : '<span style="color:var(--txt-dim)">—</span>'}</td>
        <td>${statusBadge(c.status)}</td>
        <td>${escHtml(c.family)}</td>
      </tr>`).join('')
    : '<tr><td colspan="6" style="text-align:center;color:var(--txt-dim);padding:20px">No connections match filter</td></tr>';
}

function filterNetConns() { renderNetConns(); }

// ═══════════════════════════════════════════════════════════════════════════
// SECURITY TAB
// ═══════════════════════════════════════════════════════════════════════════

function updateSecurity(data) {
  const sec = data.security;
  lastSecurity = sec;

  setText('s-failed-logins', sec.failed_logins);
  setText('s-open-ports',    sec.open_ports.length);
  setText('s-suspicious',    sec.suspicious_ports.length);
  setText('s-usb-count',     sec.usb_devices.length);

  // Ports grid
  const portsEl = document.getElementById('ports-grid');
  if (portsEl) {
    const safe = new Set(sec.safe_ports);
    portsEl.innerHTML = sec.open_ports.length
      ? sec.open_ports.map(p => {
          const isSafe = safe.has(p);
          return `<span class="port-tag ${isSafe ? 'safe' : 'suspicious'}" title="${isSafe ? 'Whitelisted' : 'Not in whitelist'}">:${p}</span>`;
        }).join('')
      : '<span class="empty-state small">No open ports detected</span>';
  }

  // USB list
  const usbEl = document.getElementById('usb-list');
  if (usbEl) {
    usbEl.innerHTML = sec.usb_devices.length
      ? sec.usb_devices.map(u => `
          <div class="usb-item">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="margin-right:6px;opacity:0.7;display:inline-block;vertical-align:middle"><rect x="6" y="3" width="12" height="10" rx="2" ry="2"/><path d="M12 13v8M9 17v4M15 17v4"/></svg>
            <span>${escHtml(u.name)}</span>
          </div>`).join('')
      : '<div class="empty-state">No USB devices detected</div>';
  }

  // Connections
  renderSecConns(sec.connections);
}

function renderSecConns(conns) {
  const tbody = document.getElementById('sec-conn-tbody');
  if (!tbody) return;

  let rows = conns;
  if (secConnFilter === 'suspicious') {
    rows = rows.filter(c => c.suspicious);
  } else if (secConnFilter !== 'all') {
    rows = rows.filter(c => c.status === secConnFilter);
  }

  tbody.innerHTML = rows.length
    ? rows.map(c => `<tr class="${c.suspicious ? 'suspicious' : ''}">
        <td class="${c.suspicious ? 'flag-warn' : 'flag-safe'}">${c.suspicious ? '!' : '✓'}</td>
        <td>${escHtml(c.process)}</td>
        <td>${c.pid || '—'}</td>
        <td>${escHtml(c.local)}</td>
        <td>${c.remote ? escHtml(c.remote) : '<span style="color:var(--txt-dim)">—</span>'}</td>
        <td>${statusBadge(c.status)}</td>
        <td>${escHtml(c.family)}</td>
      </tr>`).join('')
    : '<tr><td colspan="7" style="text-align:center;color:var(--txt-dim);padding:20px">No connections match filter</td></tr>';
}

function initFilters() {
  // Security connection filters
  document.querySelectorAll('#sec-conn-filters .fbtn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('#sec-conn-filters .fbtn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      secConnFilter = btn.dataset.cf;
      if (lastSecurity) renderSecConns(lastSecurity.connections);
    });
  });

  // Event severity filters
  document.querySelectorAll('#ev-filters .fbtn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('#ev-filters .fbtn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      evFilter = btn.dataset.ef;
      renderEvents();
    });
  });
}

// ═══════════════════════════════════════════════════════════════════════════
// PROCESSES TAB
// ═══════════════════════════════════════════════════════════════════════════

function renderProcesses() {
  const search   = (document.getElementById('proc-search')?.value || '').toLowerCase();
  const sortBy   = document.getElementById('proc-sort')?.value || 'cpu';
  const tbody    = document.getElementById('proc-tbody');
  if (!tbody) return;

  let procs = [...lastProcesses];

  // Filter
  if (search) {
    procs = procs.filter(p =>
      p.name.toLowerCase().includes(search) ||
      String(p.pid).includes(search)
    );
  }

  // Sort
  procs.sort((a, b) => {
    if (sortBy === 'name') return a.name.localeCompare(b.name);
    if (sortBy === 'pid')  return a.pid - b.pid;
    if (sortBy === 'ram')  return b.ram - a.ram;
    return b.cpu - a.cpu; // default: cpu
  });

  tbody.innerHTML = procs.length
    ? procs.map(p => {
        const cpuColor = p.cpu >= 80 ? '#ff3b5c' : p.cpu >= 50 ? '#f5c542' : '#00ff9d';
        const ramColor = p.ram >= 50 ? '#ff3b5c' : p.ram >= 20 ? '#f5c542' : '#00d4ff';
        // Bar widths: CPU is already 0-100%. RAM use 3x scale so small values are visible.
        const cpuBarW = Math.min(p.cpu, 100).toFixed(1);
        const ramBarW = Math.min(p.ram * 3, 100).toFixed(1);
        return `<tr>
          <td>${p.pid}</td>
          <td>${escHtml(p.name)}</td>
          <td>
            <div class="mini-bar-wrap">
              <div class="mini-bar"><div class="mini-bar-fill cpu" style="width:${cpuBarW}%;background:${cpuColor}"></div></div>
              <span class="mini-bar-val" style="color:${cpuColor}">${p.cpu}%</span>
            </div>
          </td>
          <td>
            <div class="mini-bar-wrap">
              <div class="mini-bar"><div class="mini-bar-fill ram" style="width:${ramBarW}%"></div></div>
              <span class="mini-bar-val" style="color:${ramColor}">${p.ram}%</span>
            </div>
          </td>
          <td><span class="proc-status ${p.status === 'running' ? 'running' : 'sleeping'}">${p.status}</span></td>
          <td style="color:var(--txt-dim)">${escHtml(p.username || '—')}</td>
          <td><button class="btn-kill-proc" onclick="showKillModal(${p.pid},'${escHtml(p.name).replace(/'/g,"\\'")}')">Kill</button></td>
        </tr>`;
      }).join('')
    : '<tr><td colspan="7" style="text-align:center;color:var(--txt-dim);padding:20px">No processes found</td></tr>';

}

// ═══════════════════════════════════════════════════════════════════════════
// EVENTS TAB
// ═══════════════════════════════════════════════════════════════════════════

function renderEvents() {
  const log = document.getElementById('event-log');
  if (!log) return;

  let events = [...lastEvents];
  if (evFilter !== 'all') events = events.filter(e => e.severity === evFilter);

  if (!events.length) {
    log.innerHTML = '<div class="empty-state">No events match the selected filter</div>';
    return;
  }

  log.innerHTML = events.map(e => `
    <div class="event-row">
      <span class="ev-time">${fmtTimeFull(e.timestamp)}</span>
      <span class="ev-sev ${e.severity}">${e.severity}</span>
      <span class="ev-cat">${escHtml(e.category)}</span>
      <span class="ev-msg">${escHtml(e.message)}</span>
    </div>`).join('');

  // Auto-scroll
  const autoScroll = document.getElementById('auto-scroll-chk');
  if (autoScroll?.checked) log.scrollTop = 0;
}

// ═══════════════════════════════════════════════════════════════════════════
// KILL MODAL
// ═══════════════════════════════════════════════════════════════════════════

function showKillModal(pid, name) {
  pendingKillPid  = pid;
  pendingKillName = name;
  setText('kill-modal-msg', `Kill "${name}" (PID ${pid})?`);
  document.getElementById('kill-overlay').style.display = 'flex';
}

function closeKillModal() {
  pendingKillPid  = null;
  pendingKillName = '';
  document.getElementById('kill-overlay').style.display = 'none';
}

function confirmKill() {
  if (!pendingKillPid) return;
  const pid = pendingKillPid;
  const name = pendingKillName;
  closeKillModal();

  fetch('/api/kill', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ pid }),
  })
    .then(r => r.json())
    .then(res => {
      if (res.success) {
        showToast(`✓ ${res.message}`, 'success');
      } else {
        showToast(`✗ ${res.message}`, 'error');
      }
    })
    .catch(() => showToast('Failed to reach server', 'error'));
}

// ═══════════════════════════════════════════════════════════════════════════
// CSV EXPORT
// ═══════════════════════════════════════════════════════════════════════════

function exportCSV() {
  window.location.href = '/api/export';
  showToast('Downloading event log CSV…', 'info');
}

// ═══════════════════════════════════════════════════════════════════════════
// SETTINGS
// ═══════════════════════════════════════════════════════════════════════════

let localSafePorts = [];

function loadSettings() {
  fetch('/api/config')
    .then(r => r.json())
    .then(cfg => {
      localSafePorts = [...(cfg.safe_ports || [])];
      renderPortTags();

      const cpuSlider = document.getElementById('thr-cpu');
      const ramSlider = document.getElementById('thr-ram');
      if (cpuSlider) {
        cpuSlider.value = cfg.alert_threshold_cpu || 90;
        document.getElementById('thr-cpu-lbl').textContent = cpuSlider.value + '%';
      }
      if (ramSlider) {
        ramSlider.value = cfg.alert_threshold_ram || 85;
        document.getElementById('thr-ram-lbl').textContent = ramSlider.value + '%';
      }
    })
    .catch(() => {});
}

function renderPortTags() {
  const wrap = document.getElementById('port-tags');
  if (!wrap) return;
  wrap.innerHTML = localSafePorts.sort((a, b) => a - b).map(p => `
    <span class="port-chip" onclick="removePort(${p})" title="Click to remove port ${p}">
      ${p} <span class="port-chip-x">×</span>
    </span>`).join('');
}

function addPort() {
  const inp = document.getElementById('new-port-inp');
  const val = parseInt(inp?.value);
  if (!val || val < 1 || val > 65535) {
    showToast('Enter a valid port (1–65535)', 'warn');
    return;
  }
  if (localSafePorts.includes(val)) {
    showToast(`Port ${val} is already whitelisted`, 'info');
    return;
  }
  localSafePorts.push(val);
  renderPortTags();
  inp.value = '';
  showToast(`Port ${val} added to whitelist`, 'success');
}

function removePort(port) {
  localSafePorts = localSafePorts.filter(p => p !== port);
  renderPortTags();
  showToast(`Port ${port} removed from whitelist`, 'info');
}

function saveSettings() {
  const cpuThr = parseInt(document.getElementById('thr-cpu')?.value || 90);
  const ramThr = parseInt(document.getElementById('thr-ram')?.value || 85);

  fetch('/api/config', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      safe_ports: localSafePorts,
      alert_threshold_cpu: cpuThr,
      alert_threshold_ram: ramThr,
    }),
  })
    .then(r => r.json())
    .then(() => {
      showToast('Settings saved!', 'success');
      const msg = document.getElementById('save-msg');
      if (msg) { msg.textContent = '✓ Saved successfully'; setTimeout(() => { msg.textContent = ''; }, 3000); }
    })
    .catch(() => showToast('Failed to save settings', 'error'));
}

// ═══════════════════════════════════════════════════════════════════════════
// TOAST
// ═══════════════════════════════════════════════════════════════════════════

function showToast(msg, type = 'info') {
  const container = document.getElementById('toast-container');
  if (!container) return;

  const toast = document.createElement('div');
  toast.className = `toast ${type}`;
  toast.textContent = msg;
  container.appendChild(toast);

  setTimeout(() => {
    toast.classList.add('toast-fade');
    setTimeout(() => toast.remove(), 350);
  }, 3500);
}

// ═══════════════════════════════════════════════════════════════════════════
// UTILITIES
// ═══════════════════════════════════════════════════════════════════════════

function setText(id, value) {
  const el = document.getElementById(id);
  if (el) el.textContent = value;
}

function showEl(id) {
  const el = document.getElementById(id);
  if (el) el.style.display = '';
}

function hideEl(id) {
  const el = document.getElementById(id);
  if (el) el.style.display = 'none';
}

function escHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmtBytes(bytes) {
  if (bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(Math.abs(bytes)) / Math.log(k));
  return (bytes / Math.pow(k, i)).toFixed(i > 1 ? 1 : 0) + ' ' + sizes[i];
}

function fmtSpeed(bps, decimals = 1) {
  if (bps < 1024)             return bps.toFixed(0) + ' B/s';
  if (bps < 1024 * 1024)      return (bps / 1024).toFixed(decimals) + ' KB/s';
  if (bps < 1024 ** 3)        return (bps / 1024 ** 2).toFixed(decimals) + ' MB/s';
  return (bps / 1024 ** 3).toFixed(decimals) + ' GB/s';
}

function fmtUptime(secs, short = false) {
  const s = Math.floor(secs);
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sc = s % 60;
  if (short) {
    if (d > 0) return `${d}d ${h}h`;
    if (h > 0) return `${h}h ${m}m`;
    return `${m}m ${sc}s`;
  }
  if (d > 0) return `${d}d ${h}h ${m}m ${sc}s`;
  return `${h.toString().padStart(2,'0')}:${m.toString().padStart(2,'0')}:${sc.toString().padStart(2,'0')}`;
}

function fmtTime(iso) {
  try {
    const d = new Date(iso);
    return d.toLocaleTimeString('en-GB');
  } catch { return iso; }
}

function fmtTimeFull(iso) {
  try {
    const d = new Date(iso);
    return d.toLocaleString('en-GB', { hour12: false })
             .replace(',', '');
  } catch { return iso; }
}

function sevColor(sev) {
  return sev === 'CRITICAL' ? '#ff3b5c' :
         sev === 'WARNING'  ? '#f5c542' : '#00d4ff';
}

function statusBadge(status) {
  const cls = ['ESTABLISHED', 'LISTEN', 'TIME_WAIT', 'CLOSE_WAIT'].includes(status)
    ? status : 'DEFAULT';
  return `<span class="st-badge ${cls}">${escHtml(status)}</span>`;
}

// ═══════════════════════════════════════════════════════════════════════════
// AI CHAT — Ollama integration
// ═══════════════════════════════════════════════════════════════════════════

let aiOpen      = false;
let aiThinking  = false;
let msgIdCount  = 0;

// Load available Ollama models on startup
document.addEventListener('DOMContentLoaded', () => {
  fetch('/api/ai/models')
    .then(r => r.json())
    .then(data => {
      const sel = document.getElementById('ai-model-sel');
      const dot = document.getElementById('ai-status-dot');
      if (!sel) return;
      if (data.available && data.models.length > 0) {
        sel.innerHTML = data.models.map(m =>
          `<option value="${escHtml(m)}">${escHtml(m)}</option>`
        ).join('');
        dot?.classList.add('online');
      } else {
        sel.innerHTML = '<option value="">Ollama not running</option>';
        dot?.classList.add('offline');
      }
    })
    .catch(() => {
      const sel = document.getElementById('ai-model-sel');
      if (sel) sel.innerHTML = '<option value="">Ollama unavailable</option>';
      document.getElementById('ai-status-dot')?.classList.add('offline');
    });
});

function toggleAIChat() {
  aiOpen = !aiOpen;
  const panel = document.getElementById('ai-panel');
  const fab   = document.getElementById('ai-fab');
  if (panel) panel.classList.toggle('open', aiOpen);
  if (fab)   fab.style.display = aiOpen ? 'none' : '';
  if (aiOpen) {
    setTimeout(() => document.getElementById('ai-input')?.focus(), 200);
  }
}

function askSuggestion(btn) {
  const inp = document.getElementById('ai-input');
  if (inp) inp.value = btn.textContent.trim();
  sendAIMessage();
}

function buildSystemContext() {
  if (!lastStats) return {};
  // Send the full stats object — server will format it
  return lastStats;
}

async function sendAIMessage() {
  if (aiThinking) return;

  const inp   = document.getElementById('ai-input');
  const model = document.getElementById('ai-model-sel')?.value;
  const msg   = inp?.value.trim();

  if (!msg) return;
  if (!model) { showToast('No Ollama model selected', 'warn'); return; }

  // Clear welcome screen on first message
  const welcome = document.querySelector('.ai-welcome');
  if (welcome) welcome.remove();

  // Show user message
  appendAIMsg('user', msg);
  inp.value = '';

  // Show typing indicator
  const typingId = 'typing-' + (++msgIdCount);
  appendTyping(typingId);

  // Disable input while thinking
  aiThinking = true;
  const sendBtn = document.getElementById('ai-send-btn');
  if (sendBtn) sendBtn.disabled = true;
  document.getElementById('ai-status-dot')?.classList.replace('online', 'thinking');

  try {
    const resp = await fetch('/api/ai/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: msg,
        model:   model,
        context: buildSystemContext(),
      }),
    });

    const data = await resp.json();
    removeTyping(typingId);
    appendAIMsg('assistant', data.response || 'No response from model.');

  } catch (err) {
    removeTyping(typingId);
    appendAIMsg('assistant', `Connection error: ${err.message}`);
  } finally {
    aiThinking = false;
    if (sendBtn) sendBtn.disabled = false;
    const dot = document.getElementById('ai-status-dot');
    if (dot) {
      dot.classList.remove('thinking');
      dot.classList.add('online');
    }
  }
}

function appendAIMsg(role, text) {
  const messages = document.getElementById('ai-messages');
  if (!messages) return;

  const id  = 'msg-' + (++msgIdCount);
  const div = document.createElement('div');
  div.className = `ai-msg ${role}`;
  div.id = id;
  div.innerHTML = `
    <div class="ai-msg-bubble">${escHtml(text)}</div>
    <div class="ai-msg-time">${new Date().toLocaleTimeString('en-GB')}</div>
  `;
  messages.appendChild(div);
  messages.scrollTop = messages.scrollHeight;
  return id;
}

function appendTyping(id) {
  const messages = document.getElementById('ai-messages');
  if (!messages) return;
  const div = document.createElement('div');
  div.className = 'ai-msg assistant';
  div.id = id;
  div.innerHTML = `
    <div class="ai-typing">
      <div class="ai-typing-dot"></div>
      <div class="ai-typing-dot"></div>
      <div class="ai-typing-dot"></div>
    </div>`;
  messages.appendChild(div);
  messages.scrollTop = messages.scrollHeight;
}

function removeTyping(id) {
  document.getElementById(id)?.remove();
}
