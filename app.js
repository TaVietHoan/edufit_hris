const GAS_WEB_APP_URL = 'https://script.google.com/a/macros/educo.edu.vn/s/AKfycbzJ7QKSJ2TkESHWynRKstp_S1bjsSXD6cqQPcwhiLehDXQVDvHYu0zDApEToPyNaHOXJA/exec';

const TOKEN_STORAGE_KEY = 'hris_session_token_v1';
const API_URL_STORAGE_KEY = 'hris_gas_api_url_v1';

const APP_STATE = {
  token: sessionStorage.getItem(TOKEN_STORAGE_KEY) || '',
  session: null,
  config: {
    companies: [],
    locations: [],
    departments: [],
    positions: [],
    masterList: [],
    systemConfig: []
  },
  currentRoute: 'dashboard',
  selectedLocationFilter: 'ALL',
  charts: {},
  confirmResolver: null,
  empListState: {
    search: '', companyId: '', locationId: '', departmentId: '', status: '',
    jobTitle: '', hireDateFrom: '', hireDateTo: '', onlyDeleted: false,
    sortBy: 'EmployeeCode', sortDir: 'asc', page: 1, pageSize: 20,
    hiddenCols: {}
  },
  opsSubTab: 'movements',
  cbSubTab: 'payrollNotes',
  adminSubTab: 'users',
  active360EmpId: null,
  active360Tab: 'overview'
};

/**
 * Local In-Memory Store: Tải 1 lần, thao tác mọi module & 39 báo cáo tức thì (0ms lag).
 */
const APP_STORE = {
  loaded: false,
  syncedAt: '',
  employees: [],
  personalFamily: [],
  familyMembers: [],
  education: [],
  employmentHistory: [],
  movements: [],
  onboarding: [],
  contracts: [],
  leaves: [],
  documents: [],
  offboarding: [],
  tasks: [],
  payrollMaster: [],
  salaryHistory: [],
  payrollNotes: [],
  employeeRelations: [],
  notifications: { items: [], unreadCount: 0 }
};

/**
 * Background Save Queue: Lưu ngầm tuần tự về Google Sheets sau khi UI đã cập nhật tức thời.
 */
const BG_SYNC = {
  queue: [],
  isProcessing: false,
  lastSyncTime: '',
  hasError: false
};

/* ============================================================================
 * 1. API CLIENT (DUAL BRIDGE: GITHUB PAGES / VERCEL FETCH <-> GAS RUN)
 * ============================================================================ */
function getGasApiUrl() {
  if (GAS_WEB_APP_URL && GAS_WEB_APP_URL.trim()) return GAS_WEB_APP_URL.trim();
  return (localStorage.getItem(API_URL_STORAGE_KEY) || '').trim();
}

function isRunningInsideGas() {
  return Boolean(window.google && google.script && google.script.run);
}

function runGas_(fnName, args) {
  if (isRunningInsideGas()) {
    return new Promise(function (resolve, reject) {
      const runner = google.script.run
        .withSuccessHandler(function (res) { resolve(res); })
        .withFailureHandler(function (err) { reject(new Error(err && err.message ? err.message : String(err))); });
      runner[fnName].apply(runner, args || []);
    });
  }

  const url = getGasApiUrl();
  if (!url) {
    return Promise.reject(new Error('MISSING_API_URL: Chưa cấu hình URL Web App của Google Apps Script.'));
  }

  let bodyObj;
  if (fnName === 'apiDispatch') {
    bodyObj = { fn: 'apiDispatch', action: args[0], token: args[1], payload: args[2] || {} };
  } else {
    bodyObj = { fn: fnName, payload: (args && args[0]) || {} };
  }

  // Sử dụng text/plain;charset=utf-8 để tránh CORS preflight OPTIONS trên Google Apps Script
  return fetch(url, {
    method: 'POST',
    redirect: 'follow',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify(bodyObj)
  }).then(async function (resp) {
    const txt = await resp.text();
    try {
      return JSON.parse(txt);
    } catch (parseErr) {
      throw new Error('Phản hồi từ Apps Script không hợp lệ. Vui lòng kiểm tra quyền triển khai Web App (Anyone).');
    }
  });
}

async function callApi(action, payload, options) {
  const opts = options || {};
  if (!opts.silent) showLoading(opts.loadingText || 'Đang tải dữ liệu...');
  try {
    const res = await runGas_('apiDispatch', [action, APP_STATE.token, payload || {}]);
    if (!res || !res.success) {
      const errCode = res && res.code;
      const errMsg = (res && res.error) || 'Thao tác thất bại.';
      if (errCode === 'UNAUTHENTICATED') {
        clearLocalSession();
        showLoginScreen(errMsg);
        throw new Error(errMsg);
      }
      if (errCode === 'MUST_CHANGE_PASSWORD') {
        openChangePasswordModal(true);
        throw new Error(errMsg);
      }
      throw new Error(errMsg);
    }
    return res.data;
  } finally {
    if (!opts.silent) hideLoading();
  }
}

/* ============================================================================
 * 2. BACKGROUND SYNC ENGINE & LOCAL STORE HYDRATION
 * ============================================================================ */
function updateSyncPillUI(state, text) {
  const pill = document.getElementById('sync-status-pill');
  const icon = document.getElementById('sync-pill-icon');
  const lbl = document.getElementById('sync-pill-text');
  if (!pill || !lbl) return;

  pill.classList.remove('syncing', 'synced', 'error');
  if (icon) icon.classList.remove('spin-anim');

  if (state === 'syncing') {
    pill.classList.add('syncing');
    if (icon) icon.classList.add('spin-anim');
    lbl.textContent = text || ('Đang lưu ngầm (' + BG_SYNC.queue.length + ')...');
  } else if (state === 'error') {
    pill.classList.add('error');
    lbl.textContent = text || 'Lỗi đồng bộ';
  } else {
    pill.classList.add('synced');
    lbl.textContent = text || (BG_SYNC.lastSyncTime ? ('Đã đồng bộ ' + BG_SYNC.lastSyncTime) : 'Đã đồng bộ');
  }
}

function hydrateStoreFromBundle(bundle) {
  APP_STORE.loaded = true;
  APP_STORE.syncedAt = bundle.syncedAt || '';
  if (bundle.config) APP_STATE.config = bundle.config;
  APP_STORE.employees = bundle.employees || [];
  APP_STORE.personalFamily = bundle.personalFamily || [];
  APP_STORE.familyMembers = bundle.familyMembers || [];
  APP_STORE.education = bundle.education || [];
  APP_STORE.employmentHistory = bundle.employmentHistory || [];
  APP_STORE.movements = bundle.movements || [];
  APP_STORE.onboarding = bundle.onboarding || [];
  APP_STORE.contracts = bundle.contracts || [];
  APP_STORE.leaves = bundle.leaves || [];
  APP_STORE.documents = bundle.documents || [];
  APP_STORE.offboarding = bundle.offboarding || [];
  APP_STORE.tasks = bundle.tasks || [];
  APP_STORE.payrollMaster = bundle.payrollMaster || [];
  APP_STORE.salaryHistory = bundle.salaryHistory || [];
  APP_STORE.payrollNotes = bundle.payrollNotes || [];
  APP_STORE.employeeRelations = bundle.employeeRelations || [];
  APP_STORE.notifications = bundle.notifications || { items: [], unreadCount: 0 };

  const now = new Date();
  BG_SYNC.lastSyncTime = String(now.getHours()).padStart(2, '0') + ':' + String(now.getMinutes()).padStart(2, '0');
  BG_SYNC.hasError = false;
  updateSyncPillUI('synced');
  updateNotificationBadgeFromStore();
}

async function forceSyncBundle(silent) {
  if (BG_SYNC.isProcessing) {
    showToast('Đang có dữ liệu lưu ngầm lên Sheet, vui lòng đợi vài giây...', 'info');
    return;
  }
  updateSyncPillUI('syncing', 'Đang đồng bộ...');
  try {
    const bundle = await callApi('GET_INITIAL_BUNDLE', {}, { silent: Boolean(silent), loadingText: 'Đang đồng bộ dữ liệu từ Google Sheets...' });
    hydrateStoreFromBundle(bundle);
    renderLocationScopeSelector();
    refreshActiveViewOnly();
    if (!silent) showToast('Đã đồng bộ dữ liệu mới nhất!', 'success');
  } catch (e) {
    BG_SYNC.hasError = true;
    updateSyncPillUI('error', 'Lỗi đồng bộ');
    if (!silent) showToast('Lỗi đồng bộ: ' + e.message, 'error');
  }
}

function enqueueBackgroundSave(task) {
  BG_SYNC.queue.push(task);
  processBackgroundQueue();
}

async function processBackgroundQueue() {
  if (BG_SYNC.isProcessing) return;
  if (BG_SYNC.queue.length === 0) {
    const now = new Date();
    BG_SYNC.lastSyncTime = String(now.getHours()).padStart(2, '0') + ':' + String(now.getMinutes()).padStart(2, '0');
    updateSyncPillUI('synced');
    return;
  }

  BG_SYNC.isProcessing = true;
  updateSyncPillUI('syncing', 'Đang lưu ngầm (' + BG_SYNC.queue.length + ')...');

  const job = BG_SYNC.queue.shift();
  try {
    const serverRes = await callApi(job.action, job.payload, { silent: true });
    if (job.onSuccess) job.onSuccess(serverRes);
    BG_SYNC.hasError = false;
  } catch (err) {
    BG_SYNC.hasError = true;
    updateSyncPillUI('error', 'Lỗi lưu ngầm');
    showToast('Lỗi đồng bộ ngầm về Google Sheets: ' + err.message + '. Đang khôi phục dữ liệu chuẩn...', 'error');
    if (job.onError) job.onError(err);
    // Re-sync authoritative state from sheet on write failure
    try {
      const bundle = await callApi('GET_INITIAL_BUNDLE', {}, { silent: true });
      hydrateStoreFromBundle(bundle);
      refreshActiveViewOnly();
    } catch (syncErr) {}
  } finally {
    BG_SYNC.isProcessing = false;
    processBackgroundQueue();
  }
}

function refreshActiveViewOnly() {
  const r = APP_STATE.currentRoute;
  if (r === 'dashboard') renderDashboardView();
  else if (r === 'employees') fetchEmployeeTable();
  else if (r === 'employee360') openEmployee360(APP_STATE.active360EmpId, APP_STATE.active360Tab);
  else if (r === 'operations') fetchScopedEntityList(APP_STATE.opsSubTab, 1);
  else if (r === 'payroll') fetchScopedEntityList(APP_STATE.cbSubTab, 1);
  else if (r === 'relations') fetchScopedEntityList('relations', 1);
  else if (r === 'reports') runSelectedReport();
}

/* ============================================================================
 * 3. UI UTILITIES (TOAST, MODAL, CONFIRM, FORMATTERS, EXPORT, IMAGE COMPRESS)
 * ============================================================================ */
function showLoading(text) {
  document.getElementById('loading-text').textContent = text || 'Đang xử lý...';
  document.getElementById('loading-overlay').classList.remove('hidden');
}
function hideLoading() {
  document.getElementById('loading-overlay').classList.add('hidden');
}

function showToast(message, type) {
  const container = document.getElementById('toast-container');
  const el = document.createElement('div');
  el.className = 'toast-item ' + (type || 'info');
  el.innerHTML = '<span>' + escapeHtml(message) + '</span>';
  container.appendChild(el);
  setTimeout(function () {
    el.style.opacity = '0';
    el.style.transition = 'opacity 0.25s';
    setTimeout(function () { el.remove(); }, 250);
  }, 3600);
}

function openModal(title, bodyHtml, footerHtml, sizeClass) {
  const box = document.getElementById('app-modal-box');
  box.className = 'modal-box' + (sizeClass ? ' ' + sizeClass : '');
  document.getElementById('app-modal-title').textContent = title;
  document.getElementById('app-modal-body').innerHTML = bodyHtml;
  document.getElementById('app-modal-footer').innerHTML = footerHtml || '';
  document.getElementById('app-modal').classList.remove('hidden');
  refreshIcons();
}
function closeModal() {
  document.getElementById('app-modal').classList.add('hidden');
}

function showConfirmDialog(title, message, okLabel, isDanger) {
  return new Promise(function (resolve) {
    APP_STATE.confirmResolver = resolve;
    document.getElementById('confirm-title').textContent = title || 'Xác nhận';
    document.getElementById('confirm-message').textContent = message || 'Bạn có chắc chắn muốn thực hiện thao tác này?';
    const btn = document.getElementById('confirm-ok-btn');
    btn.textContent = okLabel || 'Xác nhận';
    btn.className = 'btn ' + (isDanger ? 'btn-danger' : 'btn-primary');
    document.getElementById('confirm-modal').classList.remove('hidden');
    refreshIcons();
  });
}
function resolveConfirmDialog(result) {
  document.getElementById('confirm-modal').classList.add('hidden');
  if (APP_STATE.confirmResolver) {
    const fn = APP_STATE.confirmResolver;
    APP_STATE.confirmResolver = null;
    fn(Boolean(result));
  }
}

function refreshIcons() {
  if (window.lucide) {
    try { lucide.createIcons(); } catch (e) {}
  }
}

function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatMoney(val) {
  const num = Number(val);
  if (isNaN(num) || val === '' || val === null || val === undefined) return '0 ₫';
  return num.toLocaleString('vi-VN') + ' ₫';
}

function formatNumber(val) {
  const num = Number(val);
  return isNaN(num) ? '0' : num.toLocaleString('vi-VN');
}

function formatDateLocal(d) {
  if (!d) return '';
  const dt = d instanceof Date ? d : new Date(d);
  if (isNaN(dt.getTime())) return '';
  return dt.getFullYear() + '-' + String(dt.getMonth() + 1).padStart(2, '0') + '-' + String(dt.getDate()).padStart(2, '0');
}

function togglePasswordVisibility(inputId, btn) {
  const input = document.getElementById(inputId);
  if (!input) return;
  const isPwd = input.type === 'password';
  input.type = isPwd ? 'text' : 'password';
  btn.innerHTML = '<i data-lucide="' + (isPwd ? 'eye-off' : 'eye') + '" width="16" height="16"></i>';
  refreshIcons();
}

function getStatusBadge(status) {
  const s = String(status || '').trim();
  const map = {
    'Active': 'badge-success', 'Approved': 'badge-success', 'Completed': 'badge-success',
    'Processed': 'badge-success', 'Verified': 'badge-success', 'Resolved': 'badge-success', 'Closed': 'badge-success',
    'Probation': 'badge-info', 'Onboarding': 'badge-info', 'Planned': 'badge-info', 'In Progress': 'badge-info', 'In Review': 'badge-info',
    'Pending': 'badge-warning', 'Open': 'badge-warning', 'Unprocessed': 'badge-warning', 'Expiring Soon': 'badge-warning',
    'Maternity Leave': 'badge-warning', 'Unpaid Leave': 'badge-warning', 'Investigating': 'badge-warning', 'Medium': 'badge-warning',
    'Resigned': 'badge-danger', 'Terminated': 'badge-danger', 'Rejected': 'badge-danger', 'Expired': 'badge-danger',
    'Overdue': 'badge-danger', 'Missing': 'badge-danger', 'High': 'badge-danger', 'Critical': 'badge-danger', 'Inactive': 'badge-danger'
  };
  return '<span class="badge ' + (map[s] || 'badge-neutral') + '">' + escapeHtml(s || 'N/A') + '</span>';
}

function canPerm(moduleName, flag) {
  if (!APP_STATE.session) return false;
  if (APP_STATE.session.scope && APP_STATE.session.scope.isAllLocations) return true;
  const perms = APP_STATE.session.permissions || {};
  return Boolean(perms[moduleName] && perms[moduleName][flag || 'CanView']);
}

function getLocationName(locId) {
  const found = (APP_STATE.config.locations || []).find(function (l) { return l.LocationID === locId; });
  return found ? (found.LocationName + ' (' + found.LocationCode + ')') : (locId || '—');
}
function getCompanyName(compId) {
  const found = (APP_STATE.config.companies || []).find(function (c) { return c.CompanyID === compId; });
  return found ? (found.CompanyName || found.CompanyCode) : (compId || '—');
}
function getDeptName(deptId) {
  const found = (APP_STATE.config.departments || []).find(function (d) { return d.DepartmentID === deptId; });
  return found ? found.DepartmentName : (deptId || '—');
}
function buildSelectOptions(items, valKey, labelFn, selectedVal, emptyLabel) {
  let html = emptyLabel !== undefined ? '<option value="">' + escapeHtml(emptyLabel) + '</option>' : '';
  (items || []).forEach(function (item) {
    const val = item[valKey];
    const lbl = typeof labelFn === 'function' ? labelFn(item) : item[labelFn];
    const sel = String(val) === String(selectedVal || '') ? ' selected' : '';
    html += '<option value="' + escapeHtml(val) + '"' + sel + '>' + escapeHtml(lbl) + '</option>';
  });
  return html;
}

function getActiveLocationParam() {
  if (!APP_STATE.session) return '';
  if (APP_STATE.session.scope.isAllLocations) {
    return APP_STATE.selectedLocationFilter || 'ALL';
  }
  const allowed = APP_STATE.session.scope.allowedLocationIds || [];
  if (allowed.length === 1) return allowed[0];
  return APP_STATE.selectedLocationFilter !== 'ALL' ? APP_STATE.selectedLocationFilter : '';
}

function renderEmptyState(msg) {
  return '<div class="empty-state"><i data-lucide="inbox" width="32" height="32"></i><p>' + escapeHtml(msg || 'Chưa có dữ liệu hiển thị.') + '</p></div>';
}

function destroyChart(id) {
  if (APP_STATE.charts[id]) {
    try { APP_STATE.charts[id].destroy(); } catch (e) {}
    delete APP_STATE.charts[id];
  }
}

function exportRowsToFile(exportPayload, format) {
  const cols = exportPayload.columns || [];
  const rows = exportPayload.rows || [];
  const fileName = exportPayload.fileName || 'HRIS_Export';

  const aoa = [cols.map(function (c) { return c.label || c.key; })];
  rows.forEach(function (r) {
    aoa.push(cols.map(function (c) {
      const v = r[c.key];
      return v === null || v === undefined ? '' : v;
    }));
  });

  if (format === 'csv') {
    const csvLines = aoa.map(function (row) {
      return row.map(function (cell) {
        const s = String(cell).replace(/"/g, '""');
        return '"' + s + '"';
      }).join(',');
    });
    const blob = new Blob(['\uFEFF' + csvLines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
    triggerDownloadBlob(blob, fileName + '.csv');
  } else if (window.XLSX) {
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Data');
    XLSX.writeFile(wb, fileName + '.xlsx');
  } else {
    showToast('Thư viện Excel chưa sẵn sàng, đã xuất sang CSV.', 'warning');
    exportRowsToFile(exportPayload, 'csv');
  }
}

function triggerDownloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(function () { URL.revokeObjectURL(url); a.remove(); }, 200);
}

/**
 * Nén ảnh avatar phía client trước khi upload lên Drive giúp lưu cực nhanh.
 */
function compressAvatarImage(file) {
  return new Promise(function (resolve, reject) {
    const reader = new FileReader();
    reader.onerror = function () { reject(new Error('Không thể đọc tệp ảnh.')); };
    reader.onload = function (ev) {
      const img = new Image();
      img.onerror = function () { reject(new Error('Tệp ảnh không hợp lệ.')); };
      img.onload = function () {
        const maxDim = 480;
        let w = img.width;
        let h = img.height;
        if (w > maxDim || h > maxDim) {
          if (w > h) { h = Math.round(h * maxDim / w); w = maxDim; }
          else { w = Math.round(w * maxDim / h); h = maxDim; }
        }
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, w, h);
        const dataUrl = canvas.toDataURL('image/jpeg', 0.82);
        resolve({
          fileName: (file.name || 'avatar').replace(/\.[^.]+$/, '') + '.jpg',
          mimeType: 'image/jpeg',
          base64Data: dataUrl
        });
      };
      img.src = ev.target.result;
    };
    reader.readAsDataURL(file);
  });
}

/**
 * Dự đoán mã nhân sự tiếp theo theo quy tắc 1 + YY + MM + NNN ngay trên APP_STORE (0ms lag).
 */
function predictNextEmployeeCodeLocal(hireDateStr) {
  const d = hireDateStr ? new Date(hireDateStr + 'T00:00:00') : new Date();
  const validD = isNaN(d.getTime()) ? new Date() : d;
  const yy = String(validD.getFullYear()).slice(-2);
  const mm = String(validD.getMonth() + 1).padStart(2, '0');
  const prefix = '1' + yy + mm;
  const regex = new RegExp('^' + prefix + '(\\d+)$');
  let maxSeq = 0;
  (APP_STORE.employees || []).forEach(function (emp) {
    const code = String(emp.EmployeeCode || '').trim();
    const m = code.match(regex);
    if (m) {
      const seq = parseInt(m[1], 10);
      if (!isNaN(seq) && seq > maxSeq) maxSeq = seq;
    }
  });
  return prefix + String(maxSeq + 1).padStart(3, '0');
}

function renderAvatarHtml(emp, cls) {
  const initials = ((emp && emp.FullName) || 'NV').split(' ').slice(-2).map(function (w) { return w[0] || ''; }).join('').toUpperCase();
  if (emp && emp.AvatarURL) {
    return '<div class="' + cls + '"><img src="' + escapeHtml(emp.AvatarURL) + '" alt="Avatar" onerror="this.style.display=\'none\';this.parentNode.textContent=\'' + escapeHtml(initials) + '\'"></div>';
  }
  return '<div class="' + cls + '">' + escapeHtml(initials) + '</div>';
}

/* ============================================================================
 * 4. AUTHENTICATION, BOOTSTRAP & API URL CONFIG
 * ============================================================================ */
function saveGasApiUrlFromBoot() {
  const val = (document.getElementById('boot-gas-url').value || '').trim();
  if (!val || val.indexOf('https://script.google.com/') !== 0) {
    return showToast('Vui lòng nhập đúng URL Web App bắt đầu bằng https://script.google.com/', 'error');
  }
  localStorage.setItem(API_URL_STORAGE_KEY, val);
  document.getElementById('boot-api-setup-box').classList.add('hidden');
  initApp();
}

function openApiConfigModal() {
  const cur = getGasApiUrl();
  const body = '<p style="font-size:13px;color:var(--text-secondary);margin-top:0;">Nhập URL Web App của Google Apps Script (<code>/exec</code>) để kết nối database Google Sheets.</p>' +
    '<div class="form-group"><label class="form-label">GAS Web App URL</label><input type="url" id="cfg-gas-url" class="form-control" value="' + escapeHtml(cur) + '" placeholder="https://script.google.com/macros/s/.../exec"></div>';
  openModal('Cấu hình kết nối Google Sheets API', body,
    '<button class="btn btn-secondary" onclick="closeModal()">Đóng</button>' +
    '<button class="btn btn-primary" onclick="saveGasApiUrlFromModal()">Lưu & Kết nối lại</button>', 'sm');
}

function saveGasApiUrlFromModal() {
  const val = (document.getElementById('cfg-gas-url').value || '').trim();
  if (!val) return showToast('Vui lòng nhập URL.', 'error');
  localStorage.setItem(API_URL_STORAGE_KEY, val);
  closeModal();
  location.reload();
}

function clearLocalSession() {
  APP_STATE.token = '';
  APP_STATE.session = null;
  APP_STORE.loaded = false;
  sessionStorage.removeItem(TOKEN_STORAGE_KEY);
  document.getElementById('app-shell').classList.add('hidden');
}

function showLoginScreen(errorMsg) {
  document.getElementById('boot-screen').classList.add('hidden');
  document.getElementById('setup-screen').classList.add('hidden');
  document.getElementById('app-shell').classList.add('hidden');
  document.getElementById('login-screen').classList.remove('hidden');
  const errEl = document.getElementById('login-error');
  if (errorMsg) {
    errEl.textContent = errorMsg;
    errEl.classList.remove('hidden');
  } else {
    errEl.classList.add('hidden');
  }
  document.getElementById('login-password').value = '';
  refreshIcons();
}

function showSetupScreen() {
  document.getElementById('boot-screen').classList.add('hidden');
  document.getElementById('login-screen').classList.add('hidden');
  document.getElementById('app-shell').classList.add('hidden');
  document.getElementById('setup-screen').classList.remove('hidden');
  refreshIcons();
}

async function initApp() {
  if (!window._eventsBound) {
    bindGlobalEvents();
    window._eventsBound = true;
  }

  if (!isRunningInsideGas() && !getGasApiUrl()) {
    document.getElementById('boot-status-text').textContent = 'Chưa cấu hình URL Backend Google Apps Script';
    document.getElementById('boot-api-setup-box').classList.remove('hidden');
    refreshIcons();
    return;
  }

  try {
    const boot = await runGas_('apiBootstrap', []);
    if (boot && boot.success && boot.data) {
      const sysName = boot.data.systemName || 'HRIS Multi-Location Enterprise';
      document.getElementById('login-system-name').textContent = sysName;
      document.getElementById('setup-system-name').textContent = sysName;
      document.getElementById('header-brand-name').textContent = sysName;

      if (boot.data.needsInitialSetup) {
        showSetupScreen();
        return;
      }
    }

    if (APP_STATE.token) {
      try {
        const sessionInfo = await callApi('GET_SESSION_INFO', {}, { silent: true });
        await enterAuthenticatedApp(sessionInfo);
        return;
      } catch (e) {
        clearLocalSession();
      }
    }
    showLoginScreen();
  } catch (e) {
    showLoginScreen('Không thể kết nối máy chủ: ' + e.message);
  }
}

async function enterAuthenticatedApp(sessionInfo) {
  APP_STATE.session = sessionInfo;
  if (sessionInfo.scope && !sessionInfo.scope.isAllLocations && sessionInfo.scope.allowedLocationIds.length === 1) {
    APP_STATE.selectedLocationFilter = sessionInfo.scope.allowedLocationIds[0];
  } else {
    APP_STATE.selectedLocationFilter = 'ALL';
  }

  document.getElementById('boot-screen').classList.add('hidden');
  document.getElementById('setup-screen').classList.add('hidden');
  document.getElementById('login-screen').classList.add('hidden');
  document.getElementById('app-shell').classList.remove('hidden');

  if (sessionInfo.user.MustChangePassword) {
    renderUserHeader();
    openChangePasswordModal(true);
    return;
  }

  // Tải 1 lần toàn bộ dữ liệu được phân quyền vào APP_STORE để toàn hệ thống chạy mượt 0ms lag
  const bundle = await callApi('GET_INITIAL_BUNDLE', {}, { loadingText: 'Đang tải & đồng bộ dữ liệu một lần (tối ưu tốc độ)...' });
  hydrateStoreFromBundle(bundle);

  renderUserHeader();
  setupTopNavigation();
  renderLocationScopeSelector();

  const defaultRoute = canPerm('DASHBOARD', 'CanView') ? 'dashboard' : 'employees';
  navigateTo(defaultRoute);
}

function renderUserHeader() {
  const u = APP_STATE.session.user;
  const scope = APP_STATE.session.scope;
  const initials = (u.DisplayName || u.Username || 'HR').split(' ').map(function (w) { return w[0]; }).join('').substring(0, 2).toUpperCase();
  const locLabel = scope.isAllLocations
    ? 'Toàn hệ thống'
    : ((scope.allowedLocations && scope.allowedLocations[0] && scope.allowedLocations[0].LocationName) || u.PrimaryLocationID || 'N/A');

  document.getElementById('user-avatar-initials').textContent = initials;
  document.getElementById('user-chip-name').textContent = u.DisplayName || u.Username;
  document.getElementById('user-chip-sub').textContent = u.Role + ' · ' + locLabel;
  document.getElementById('dd-display-name').textContent = u.DisplayName || u.Username;
  document.getElementById('dd-username-role').textContent = '@' + u.Username + ' · ' + u.AccountType + ' (' + u.Role + ')';
  document.getElementById('dd-location-scope').textContent = 'Phạm vi: ' + locLabel;
}

function setupTopNavigation() {
  const navItems = [
    { id: 'dashboard', label: 'Dashboard', icon: 'layout-dashboard', visible: canPerm('DASHBOARD', 'CanView') },
    { id: 'employees', label: 'Nhân sự', icon: 'users', visible: canPerm('EMPLOYEES', 'CanView') },
    { id: 'operations', label: 'Vận hành HR', icon: 'git-branch', visible: canPerm('MOVEMENTS', 'CanView') || canPerm('ONBOARDING', 'CanView') || canPerm('CONTRACTS', 'CanView') || canPerm('LEAVE', 'CanView') || canPerm('OFFBOARDING', 'CanView') },
    { id: 'payroll', label: 'C&B / Lương', icon: 'wallet', visible: canPerm('PAYROLL', 'CanView') },
    { id: 'reports', label: 'Báo cáo', icon: 'bar-chart-3', visible: canPerm('REPORTS', 'CanView') },
    { id: 'relations', label: 'Quan hệ LĐ', icon: 'shield-alert', visible: canPerm('EMPLOYEE_RELATIONS', 'CanView') },
    { id: 'admin', label: 'Quản trị', icon: 'settings-2', visible: canPerm('ADMIN', 'CanView') || canPerm('USERS', 'CanView') || canPerm('AUDIT_LOG', 'CanView') }
  ].filter(function (i) { return i.visible; });

  const desktopHtml = navItems.map(function (item) {
    const activeCls = APP_STATE.currentRoute === item.id ? ' active' : '';
    return '<button type="button" class="nav-pill' + activeCls + '" data-route="' + item.id + '" onclick="navigateTo(\'' + item.id + '\')">' +
      '<i data-lucide="' + item.icon + '" width="15" height="15"></i> ' + escapeHtml(item.label) + '</button>';
  }).join('');
  document.getElementById('top-nav-pills').innerHTML = desktopHtml;

  const mobileHtml = navItems.map(function (item) {
    const activeCls = APP_STATE.currentRoute === item.id ? ' btn-primary' : ' btn-ghost';
    return '<button type="button" class="btn' + activeCls + '" style="justify-content:flex-start;" onclick="navigateTo(\'' + item.id + '\');document.getElementById(\'mobile-nav-drawer\').classList.add(\'hidden\');">' +
      '<i data-lucide="' + item.icon + '" width="16" height="16"></i> ' + escapeHtml(item.label) + '</button>';
  }).join('');
  document.getElementById('mobile-nav-list').innerHTML = mobileHtml;
  refreshIcons();
}

function renderLocationScopeSelector() {
  const container = document.getElementById('location-scope-container');
  const scope = APP_STATE.session.scope;
  const locs = scope.allowedLocations || [];

  if (scope.isAllLocations || locs.length > 1) {
    let opts = scope.isAllLocations ? '<option value="ALL">Tất cả cơ sở</option>' : '';
    locs.forEach(function (l) {
      const sel = APP_STATE.selectedLocationFilter === l.LocationID ? ' selected' : '';
      opts += '<option value="' + escapeHtml(l.LocationID) + '"' + sel + '>' + escapeHtml(l.LocationName) + '</option>';
    });
    container.innerHTML = '<div class="scope-pill"><i data-lucide="map-pin" width="14" height="14" style="color:var(--accent-sage);"></i>' +
      '<select id="global-loc-select" style="border:none;background:transparent;font-weight:600;outline:none;cursor:pointer;" onchange="onGlobalLocationChange(this.value)">' + opts + '</select></div>';
  } else {
    const locName = (locs[0] && locs[0].LocationName) || scope.primaryLocationId || 'Chưa gán cơ sở';
    container.innerHTML = '<div class="scope-pill"><i data-lucide="lock" width="14" height="14" style="color:var(--accent-sage);"></i><span>Cơ sở: <strong>' + escapeHtml(locName) + '</strong></span></div>';
  }
  refreshIcons();
}

function onGlobalLocationChange(locId) {
  APP_STATE.selectedLocationFilter = locId;
  if (APP_STATE.currentRoute === 'employees') APP_STATE.empListState.locationId = locId === 'ALL' ? '' : locId;
  navigateTo(APP_STATE.currentRoute);
}

function navigateTo(route, params) {
  APP_STATE.currentRoute = route;
  document.querySelectorAll('.nav-pill').forEach(function (el) {
    el.classList.toggle('active', el.getAttribute('data-route') === route);
  });
  document.getElementById('page-primary-actions').innerHTML = '';

  if (route === 'dashboard') renderDashboardView();
  else if (route === 'employees') renderEmployeesView(params);
  else if (route === 'employee360') openEmployee360(params && params.employeeId, params && params.tab);
  else if (route === 'operations') renderOperationsView(params);
  else if (route === 'payroll') renderPayrollView(params);
  else if (route === 'reports') renderReportsView(params);
  else if (route === 'relations') renderEmployeeRelationsView();
  else if (route === 'admin') renderAdminView(params);
}

async function performLogout() {
  try {
    await callApi('LOGOUT', {}, { silent: true });
  } catch (e) {}
  clearLocalSession();
  showLoginScreen();
  showToast('Đã đăng xuất an toàn.', 'success');
}

function openChangePasswordModal(mandatory) {
  const body = '<form id="change-pwd-form">' +
    (mandatory ? '<div class="auth-error" style="background:var(--warning-bg);color:var(--warning-text);">Tài khoản được yêu cầu đổi mật khẩu trước khi tiếp tục sử dụng hệ thống.</div>' : '') +
    '<div class="form-group"><label class="form-label">Mật khẩu hiện tại <span class="req">*</span></label><input type="password" id="cp-current" class="form-control" required></div>' +
    '<div class="form-group"><label class="form-label">Mật khẩu mới <span class="req">*</span></label><input type="password" id="cp-new" class="form-control" minlength="8" required></div>' +
    '<div class="form-group"><label class="form-label">Xác nhận mật khẩu mới <span class="req">*</span></label><input type="password" id="cp-confirm" class="form-control" minlength="8" required></div>' +
    '</form>';
  const footer = (mandatory ? '<button type="button" class="btn btn-secondary" onclick="performLogout()">Đăng xuất</button>' : '<button type="button" class="btn btn-secondary" onclick="closeModal()">Hủy</button>') +
    '<button type="button" class="btn btn-primary" onclick="submitChangePassword(' + Boolean(mandatory) + ')">Cập nhật mật khẩu</button>';
  openModal('Đổi mật khẩu tài khoản', body, footer, 'sm');
}

async function submitChangePassword(mandatory) {
  const cur = document.getElementById('cp-current').value;
  const nw = document.getElementById('cp-new').value;
  const cf = document.getElementById('cp-confirm').value;
  if (!cur || !nw) return showToast('Vui lòng nhập đầy đủ thông tin.', 'error');
  if (nw !== cf) return showToast('Xác nhận mật khẩu mới không khớp.', 'error');
  try {
    await callApi('CHANGE_PASSWORD', { currentPassword: cur, newPassword: nw, confirmPassword: cf }, { loadingText: 'Đang đổi mật khẩu...' });
    closeModal();
    showToast('Đổi mật khẩu thành công!', 'success');
    if (mandatory) {
      const sessionInfo = await callApi('GET_SESSION_INFO', {}, { silent: true });
      await enterAuthenticatedApp(sessionInfo);
    }
  } catch (e) {
    showToast(e.message, 'error');
  }
}

function bindGlobalEvents() {
  document.getElementById('setup-form').addEventListener('submit', async function (e) {
    e.preventDefault();
    const displayName = document.getElementById('setup-displayname').value.trim();
    const username = document.getElementById('setup-username').value.trim();
    const password = document.getElementById('setup-password').value;
    const confirm = document.getElementById('setup-confirm').value;
    const errEl = document.getElementById('setup-error');
    errEl.classList.add('hidden');

    if (password !== confirm) {
      errEl.textContent = 'Mật khẩu xác nhận không khớp.';
      errEl.classList.remove('hidden');
      return;
    }
    showLoading('Đang khởi tạo tài khoản Super Admin...');
    try {
      const res = await runGas_('apiSetupInitialAdmin', [{ displayName: displayName, username: username, password: password }]);
      if (!res || !res.success) throw new Error((res && res.error) || 'Khởi tạo thất bại.');
      showToast(res.message || 'Khởi tạo thành công! Vui lòng đăng nhập.', 'success');
      showLoginScreen();
    } catch (err) {
      errEl.textContent = err.message;
      errEl.classList.remove('hidden');
    } finally {
      hideLoading();
    }
  });

  document.getElementById('login-form').addEventListener('submit', async function (e) {
    e.preventDefault();
    const username = document.getElementById('login-username').value.trim();
    const password = document.getElementById('login-password').value;
    const errEl = document.getElementById('login-error');
    errEl.classList.add('hidden');

    showLoading('Đang xác thực tài khoản...');
    try {
      const res = await runGas_('apiLogin', [{ username: username, password: password, clientInfo: navigator.userAgent.substring(0, 80) }]);
      if (!res || !res.success) {
        throw new Error((res && res.error) || 'Đăng nhập thất bại.');
      }
      APP_STATE.token = res.data.token;
      sessionStorage.setItem(TOKEN_STORAGE_KEY, res.data.token);
      document.getElementById('login-password').value = '';
      await enterAuthenticatedApp(res.data.session);
    } catch (err) {
      errEl.textContent = err.message;
      errEl.classList.remove('hidden');
    } finally {
      hideLoading();
    }
  });

  document.getElementById('user-menu-btn').addEventListener('click', function (e) {
    e.stopPropagation();
    document.getElementById('user-dropdown').classList.toggle('hidden');
  });
  document.getElementById('btn-mobile-menu').addEventListener('click', function () {
    document.getElementById('mobile-nav-drawer').classList.remove('hidden');
  });
  document.getElementById('btn-notifications').addEventListener('click', openNotificationsDrawer);

  // Global search chạy ngay trên APP_STORE (0ms lag)
  document.getElementById('global-search-input').addEventListener('input', function (e) {
    const q = e.target.value.trim().toLowerCase();
    const box = document.getElementById('global-search-results');
    if (q.length < 2) {
      box.classList.add('hidden');
      return;
    }
    const locFilter = getActiveLocationParam();
    const inScope = function (r) { return !locFilter || locFilter === 'ALL' || r.LocationID === locFilter; };

    const emps = (APP_STORE.employees || []).filter(function (e) {
      return !e.IsDeleted && inScope(e) && (
        String(e.FullName || '').toLowerCase().indexOf(q) !== -1 ||
        String(e.EmployeeCode || '').toLowerCase().indexOf(q) !== -1 ||
        String(e.CompanyEmail || '').toLowerCase().indexOf(q) !== -1 ||
        String(e.JobTitle || '').toLowerCase().indexOf(q) !== -1
      );
    }).slice(0, 12);

    const contracts = canPerm('CONTRACTS', 'CanView') ? (APP_STORE.contracts || []).filter(function (c) {
      return !c.IsDeleted && inScope(c) && (String(c.ContractNumber || '').toLowerCase().indexOf(q) !== -1 || String(c.ContractID || '').toLowerCase().indexOf(q) !== -1);
    }).slice(0, 8) : [];

    renderGlobalSearchDropdown({ employees: emps, contracts: contracts });
  });

  document.addEventListener('click', function (e) {
    if (!document.getElementById('user-chip').contains(e.target)) {
      document.getElementById('user-dropdown').classList.add('hidden');
    }
    if (!document.getElementById('global-search-container').contains(e.target)) {
      document.getElementById('global-search-results').classList.add('hidden');
    }
  });
}

function renderGlobalSearchDropdown(data) {
  const box = document.getElementById('global-search-results');
  const emps = data.employees || [];
  const contracts = data.contracts || [];
  if (emps.length === 0 && contracts.length === 0) {
    box.innerHTML = '<div style="padding:14px;text-align:center;color:var(--text-muted);font-size:12px;">Không tìm thấy kết quả phù hợp trong phạm vi cơ sở.</div>';
    box.classList.remove('hidden');
    return;
  }
  let html = '';
  if (emps.length > 0) {
    html += '<div style="font-size:11px;font-weight:700;color:var(--text-muted);padding:4px 8px;">NHÂN SỰ</div>';
    emps.forEach(function (e) {
      html += '<div class="dropdown-item" onclick="document.getElementById(\'global-search-results\').classList.add(\'hidden\');navigateTo(\'employee360\',{employeeId:\'' + e.EmployeeID + '\'})">' +
        '<div><div style="font-weight:600;">' + escapeHtml(e.FullName) + '</div><div style="font-size:11px;color:var(--text-muted);">' + escapeHtml(e.EmployeeCode) + ' · ' + escapeHtml(getLocationName(e.LocationID)) + '</div></div></div>';
    });
  }
  if (contracts.length > 0) {
    html += '<div style="font-size:11px;font-weight:700;color:var(--text-muted);padding:6px 8px 4px;">HỢP ĐỒNG</div>';
    contracts.forEach(function (c) {
      html += '<div class="dropdown-item" onclick="document.getElementById(\'global-search-results\').classList.add(\'hidden\');navigateTo(\'operations\',{subTab:\'contracts\'})">' +
        '<div><div style="font-weight:600;">' + escapeHtml(c.ContractNumber) + '</div><div style="font-size:11px;color:var(--text-muted);">' + escapeHtml(c.ContractType) + ' · ' + escapeHtml(c.ContractStatus) + '</div></div></div>';
    });
  }
  box.innerHTML = html;
  box.classList.remove('hidden');
}

/* ============================================================================
 * 5. NOTIFICATION CENTER (LOCAL STORE + BACKGROUND MARK READ)
 * ============================================================================ */
function updateNotificationBadgeFromStore() {
  const data = APP_STORE.notifications || { items: [], unreadCount: 0 };
  const loc = getActiveLocationParam();
  const filtered = (data.items || []).filter(function (n) {
    return !loc || loc === 'ALL' || !n.LocationID || n.LocationID === loc;
  });
  const unread = filtered.filter(function (a) { return !a.IsRead; }).length;
  const badge = document.getElementById('notif-badge');
  if (!badge) return;
  badge.textContent = unread > 99 ? '99+' : String(unread);
  badge.classList.toggle('hidden', unread === 0);
}

function openNotificationsDrawer() {
  document.getElementById('notif-drawer').classList.remove('hidden');
  const body = document.getElementById('notif-drawer-body');
  const loc = getActiveLocationParam();
  const items = ((APP_STORE.notifications && APP_STORE.notifications.items) || []).filter(function (n) {
    return !loc || loc === 'ALL' || !n.LocationID || n.LocationID === loc;
  });
  if (items.length === 0) {
    body.innerHTML = renderEmptyState('Không có cảnh báo hoặc thông báo mới.');
    refreshIcons();
    return;
  }
  body.innerHTML = items.map(function (n) {
    const bg = n.IsRead ? 'var(--bg-surface)' : '#F2F7F4';
    return '<div style="padding:12px 14px;border-radius:14px;border:1px solid var(--border-subtle);background:' + bg + ';margin-bottom:10px;">' +
      '<div style="display:flex;justify-content:space-between;gap:8px;align-items:center;">' +
      '<strong style="font-size:13px;">' + escapeHtml(n.Title) + '</strong>' + getStatusBadge(n.Priority) + '</div>' +
      '<div style="font-size:12px;color:var(--text-secondary);margin:5px 0 8px;">' + escapeHtml(n.Message) + '</div>' +
      '<div style="display:flex;justify-content:space-between;align-items:center;">' +
      '<span style="font-size:11px;color:var(--text-muted);">' + escapeHtml(getLocationName(n.LocationID)) + '</span>' +
      '<div style="display:flex;gap:6px;">' +
      (!n.IsRead ? '<button class="btn btn-ghost btn-sm" onclick="markNotifRead(\'' + escapeHtml(n.NotificationType) + '\',\'' + escapeHtml(n.RelatedRecordID) + '\',\'' + escapeHtml(n.LocationID) + '\')">Đã đọc</button>' : '') +
      '<button class="btn btn-secondary btn-sm" onclick="jumpFromNotification(\'' + escapeHtml(n.TargetModule) + '\',\'' + escapeHtml(n.RelatedRecordID) + '\')">Mở</button>' +
      '</div></div></div>';
  }).join('');
  refreshIcons();
}

function markNotifRead(type, relId, locId) {
  const item = (APP_STORE.notifications.items || []).find(function (n) {
    return n.NotificationType === type && n.RelatedRecordID === relId;
  });
  if (item) item.IsRead = true;
  updateNotificationBadgeFromStore();
  openNotificationsDrawer();
  enqueueBackgroundSave({
    action: 'MARK_NOTIFICATION_READ',
    payload: { notificationType: type, relatedRecordId: relId, locationId: locId }
  });
}

function jumpFromNotification(targetMod, relId) {
  document.getElementById('notif-drawer').classList.add('hidden');
  if (targetMod === 'employees') navigateTo('employee360', { employeeId: relId });
  else if (targetMod === 'contracts') navigateTo('operations', { subTab: 'contracts' });
  else if (targetMod === 'leave') navigateTo('operations', { subTab: 'leave' });
  else if (targetMod === 'onboarding') navigateTo('operations', { subTab: 'onboarding' });
  else if (targetMod === 'tasks') navigateTo('operations', { subTab: 'tasks' });
  else if (targetMod === 'payroll') navigateTo('payroll', { subTab: 'payrollNotes' });
}

/* ============================================================================
 * 6. LOCAL HISTORICAL RECONSTRUCTION & MODULE 01 - EXECUTIVE DASHBOARD
 * ============================================================================ */
function isEmployedStatusLocal(status) {
  return ['Resigned', 'Terminated'].indexOf(status) === -1;
}

function reconstructWorkforceAtDateLocal(employees, historyRows, targetDateStr) {
  const histByEmp = {};
  (historyRows || []).forEach(function (h) {
    if (h.IsDeleted || !h.EmployeeID) return;
    if (!histByEmp[h.EmployeeID]) histByEmp[h.EmployeeID] = [];
    histByEmp[h.EmployeeID].push(h);
  });
  Object.keys(histByEmp).forEach(function (empId) {
    histByEmp[empId].sort(function (a, b) {
      return String(a.EffectiveDate || '').localeCompare(String(b.EffectiveDate || ''));
    });
  });

  const snapshot = [];
  employees.forEach(function (emp) {
    if (emp.IsDeleted) return;
    if (!emp.HireDate || emp.HireDate > targetDateStr) return;
    if (emp.LastWorkingDate && emp.LastWorkingDate < targetDateStr) return;
    if (!emp.LastWorkingDate && (emp.CurrentStatus === 'Resigned' || emp.CurrentStatus === 'Terminated')) return;

    let effCompanyId = emp.CompanyID;
    let effLocationId = emp.LocationID;
    let effDeptId = emp.DepartmentID;
    let effPosition = emp.JobPosition || emp.JobTitle;
    let effGrade = emp.JobGrade;

    const empHist = histByEmp[emp.EmployeeID] || [];
    if (empHist.length > 0) {
      let latestBefore = null;
      let firstAfter = null;
      for (let i = 0; i < empHist.length; i++) {
        const h = empHist[i];
        if (h.EffectiveDate && h.EffectiveDate <= targetDateStr) latestBefore = h;
        else if (h.EffectiveDate && h.EffectiveDate > targetDateStr && !firstAfter) firstAfter = h;
      }
      if (latestBefore) {
        if (latestBefore.NewCompanyID) effCompanyId = latestBefore.NewCompanyID;
        if (latestBefore.NewLocationID) effLocationId = latestBefore.NewLocationID;
        if (latestBefore.NewDepartmentID) effDeptId = latestBefore.NewDepartmentID;
        if (latestBefore.NewPosition) effPosition = latestBefore.NewPosition;
        if (latestBefore.NewGrade) effGrade = latestBefore.NewGrade;
      } else if (firstAfter) {
        if (firstAfter.PreviousCompanyID) effCompanyId = firstAfter.PreviousCompanyID;
        if (firstAfter.PreviousLocationID) effLocationId = firstAfter.PreviousLocationID;
        if (firstAfter.PreviousDepartmentID) effDeptId = firstAfter.PreviousDepartmentID;
        if (firstAfter.PreviousPosition) effPosition = firstAfter.PreviousPosition;
        if (firstAfter.PreviousGrade) effGrade = firstAfter.PreviousGrade;
      }
    }
    snapshot.push(Object.assign({}, emp, {
      CompanyID: effCompanyId,
      LocationID: effLocationId,
      DepartmentID: effDeptId,
      JobPosition: effPosition,
      JobGrade: effGrade
    }));
  });
  return snapshot;
}

function getMonthRangesLocal(rangeType, refDate) {
  const now = refDate || new Date();
  const curYear = now.getFullYear();
  const curMonth = now.getMonth() + 1;
  let monthsCount = 6;
  if (rangeType === '12M') monthsCount = 12;
  else if (rangeType === 'THIS_YEAR') monthsCount = curMonth;

  const periods = [];
  for (let i = monthsCount - 1; i >= 0; i--) {
    const d = new Date(curYear, curMonth - 1 - i, 1);
    const y = d.getFullYear();
    const m = d.getMonth() + 1;
    const startStr = y + '-' + String(m).padStart(2, '0') + '-01';
    const lastDay = new Date(y, m, 0).getDate();
    const endStr = y + '-' + String(m).padStart(2, '0') + '-' + String(lastDay).padStart(2, '0');
    periods.push({ label: 'T' + String(m).padStart(2, '0') + '/' + y, year: y, month: m, startDate: startStr, endDate: endStr });
  }
  return periods;
}

function calcAgeYearsLocal(dobStr, refDate) {
  if (!dobStr) return null;
  const dob = new Date(dobStr + 'T00:00:00');
  if (isNaN(dob.getTime())) return null;
  const r = refDate || new Date();
  let age = r.getFullYear() - dob.getFullYear();
  const m = r.getMonth() - dob.getMonth();
  if (m < 0 || (m === 0 && r.getDate() < dob.getDate())) age--;
  return age;
}

function calcSeniorityMonthsLocal(hireDateStr, refDate) {
  if (!hireDateStr) return null;
  const hd = new Date(hireDateStr + 'T00:00:00');
  if (isNaN(hd.getTime())) return null;
  const r = refDate || new Date();
  return Math.max(0, (r.getFullYear() - hd.getFullYear()) * 12 + (r.getMonth() - hd.getMonth()));
}

function groupCountLocal(items, keyFn) {
  const counts = {};
  items.forEach(function (item) {
    const k = keyFn(item);
    counts[k] = (counts[k] || 0) + 1;
  });
  return Object.keys(counts).map(function (k) {
    return { label: k, count: counts[k] };
  }).sort(function (a, b) { return b.count - a.count; });
}

function computeLocalDashboardData(reqLocId, trendRange) {
  const allEmployees = (APP_STORE.employees || []).filter(function (e) { return !e.IsDeleted; });
  const historyRows = (APP_STORE.employmentHistory || []).filter(function (h) { return !h.IsDeleted; });
  const filterByLoc = function (list) {
    if (!reqLocId || reqLocId === 'ALL') return list;
    return list.filter(function (item) { return item.LocationID === reqLocId; });
  };

  const scopedEmployees = filterByLoc(allEmployees);
  const currentWorkforce = scopedEmployees.filter(function (e) { return isEmployedStatusLocal(e.CurrentStatus); });

  const now = new Date();
  const todayStr = formatDateLocal(now);
  const monthStartStr = todayStr.substring(0, 7) + '-01';
  const lastDayOfMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  const monthEndStr = todayStr.substring(0, 7) + '-' + String(lastDayOfMonth).padStart(2, '0');

  const newHiresThisMonth = scopedEmployees.filter(function (e) {
    return e.HireDate && e.HireDate >= monthStartStr && e.HireDate <= monthEndStr;
  }).length;
  const resignationsThisMonth = scopedEmployees.filter(function (e) {
    return (e.CurrentStatus === 'Resigned' || e.CurrentStatus === 'Terminated') &&
      e.LastWorkingDate && e.LastWorkingDate >= monthStartStr && e.LastWorkingDate <= monthEndStr;
  }).length;

  const startCohort = filterByLoc(reconstructWorkforceAtDateLocal(allEmployees, historyRows, monthStartStr));
  const startCount = startCohort.length;
  const endCount = currentWorkforce.length;
  const avgHeadcount = (startCount + endCount) / 2;
  const turnoverRate = avgHeadcount > 0 ? Number(((resignationsThisMonth / avgHeadcount) * 100).toFixed(2)) : 0;
  const retainedCount = startCohort.filter(function (sEmp) {
    const cur = scopedEmployees.find(function (e) { return e.EmployeeID === sEmp.EmployeeID; });
    return cur && isEmployedStatusLocal(cur.CurrentStatus);
  }).length;
  const retentionRate = startCount > 0 ? Number(((retainedCount / startCount) * 100).toFixed(2)) : 100;

  const contracts = filterByLoc(APP_STORE.contracts || []);
  const leaves = filterByLoc(APP_STORE.leaves || []);
  const onboarding = filterByLoc(APP_STORE.onboarding || []);
  const docs = filterByLoc(APP_STORE.documents || []);
  const tasks = filterByLoc(APP_STORE.tasks || []);

  const contractCutoff = formatDateLocal(new Date(now.getTime() + 30 * 86400000));
  const probationCutoff = formatDateLocal(new Date(now.getTime() + 14 * 86400000));
  const maternityCutoff = formatDateLocal(new Date(now.getTime() + 14 * 86400000));

  const expiringContracts = contracts.filter(function (c) { return c.ContractStatus === 'Active' && c.EndDate && c.EndDate >= todayStr && c.EndDate <= contractCutoff; });
  const probationEnding = currentWorkforce.filter(function (e) { return e.CurrentStatus === 'Probation' && e.ProbationEndDate && e.ProbationEndDate <= probationCutoff; });
  const upcomingOnboarding = onboarding.filter(function (o) { return o.OnboardingStatus !== 'Completed' && o.OnboardingStatus !== 'Cancelled'; });
  const maternityReturning = leaves.filter(function (l) { return l.LeaveType === 'Maternity Leave' && l.ApprovalStatus === 'Approved' && !l.ActualReturnDate && l.ExpectedReturnDate && l.ExpectedReturnDate <= maternityCutoff; });
  const missingDocs = docs.filter(function (d) { return d.IsRequired && d.DocumentStatus === 'Missing'; });
  const openTasks = tasks.filter(function (t) { return t.TaskStatus !== 'Completed' && t.TaskStatus !== 'Cancelled'; });

  const canPayroll = canPerm('PAYROLL', 'CanView');
  const unprocessedPayrollNotes = canPayroll ? filterByLoc(APP_STORE.payrollNotes || []).filter(function (n) {
    return !n.ProcessedInPayroll && n.ProcessingStatus !== 'Processed' && n.ProcessingStatus !== 'Cancelled';
  }) : [];

  const periods = getMonthRangesLocal(trendRange, now);
  const headcountTrend = [];
  const hiresVsResignations = [];
  const turnoverTrend = [];
  const retentionTrend = [];

  periods.forEach(function (p) {
    const startSnap = filterByLoc(reconstructWorkforceAtDateLocal(allEmployees, historyRows, p.startDate));
    const endSnap = filterByLoc(reconstructWorkforceAtDateLocal(allEmployees, historyRows, p.endDate > todayStr ? todayStr : p.endDate));
    const hiresInP = scopedEmployees.filter(function (e) { return e.HireDate && e.HireDate >= p.startDate && e.HireDate <= p.endDate; }).length;
    const resInP = scopedEmployees.filter(function (e) {
      return (e.CurrentStatus === 'Resigned' || e.CurrentStatus === 'Terminated') && e.LastWorkingDate && e.LastWorkingDate >= p.startDate && e.LastWorkingDate <= p.endDate;
    }).length;
    const avgP = (startSnap.length + endSnap.length) / 2;
    const turnP = avgP > 0 ? Number(((resInP / avgP) * 100).toFixed(2)) : 0;
    const endSet = {};
    endSnap.forEach(function (e) { endSet[e.EmployeeID] = true; });
    const retainedP = startSnap.filter(function (e) { return endSet[e.EmployeeID]; }).length;
    const retP = startSnap.length > 0 ? Number(((retainedP / startSnap.length) * 100).toFixed(2)) : 100;

    headcountTrend.push({ label: p.label, count: endSnap.length });
    hiresVsResignations.push({ label: p.label, hires: hiresInP, resignations: resInP });
    turnoverTrend.push({ label: p.label, rate: turnP });
    retentionTrend.push({ label: p.label, rate: retP });
  });

  return {
    kpis: {
      totalHeadcount: currentWorkforce.length,
      activeEmployees: currentWorkforce.filter(function (e) { return e.CurrentStatus === 'Active'; }).length,
      newHiresThisMonth: newHiresThisMonth,
      resignationsThisMonth: resignationsThisMonth,
      turnoverRate: turnoverRate,
      retentionRate: retentionRate,
      probationEmployees: currentWorkforce.filter(function (e) { return e.CurrentStatus === 'Probation'; }).length,
      maternityLeaveEmployees: currentWorkforce.filter(function (e) { return e.CurrentStatus === 'Maternity Leave'; }).length,
      unpaidLeaveEmployees: currentWorkforce.filter(function (e) { return e.CurrentStatus === 'Unpaid Leave'; }).length,
      upcomingContractExpiry: expiringContracts.length,
      pendingHrTasks: openTasks.length
    },
    charts: {
      headcountTrend: headcountTrend,
      hiresVsResignations: hiresVsResignations,
      byCompany: groupCountLocal(currentWorkforce, function (e) { return getCompanyName(e.CompanyID); }),
      byLocation: groupCountLocal(currentWorkforce, function (e) { return getLocationName(e.LocationID); }),
      byDepartment: groupCountLocal(currentWorkforce, function (e) { return getDeptName(e.DepartmentID); }),
      byGender: groupCountLocal(currentWorkforce, function (e) { return e.Gender || 'Chưa cập nhật'; }),
      byAgeGroup: groupCountLocal(currentWorkforce, function (e) {
        const age = calcAgeYearsLocal(e.DateOfBirth, now);
        if (age === null) return 'Chưa cập nhật';
        if (age < 25) return 'Dưới 25';
        if (age <= 34) return '25 - 34';
        if (age <= 44) return '35 - 44';
        return '45+';
      }),
      turnoverTrend: turnoverTrend,
      retentionTrend: retentionTrend
    },
    alerts: {
      expiringContracts: expiringContracts.slice(0, 10),
      probationEnding: probationEnding.slice(0, 10),
      upcomingOnboarding: upcomingOnboarding.slice(0, 10),
      maternityReturning: maternityReturning.slice(0, 10),
      missingDocsCount: missingDocs.length,
      unprocessedPayrollNotesCount: canPayroll ? unprocessedPayrollNotes.length : null
    },
    upcomingTasks: openTasks.sort(function (a, b) {
      return String(a.DueDate || '9999-12-31').localeCompare(String(b.DueDate || '9999-12-31'));
    }).slice(0, 12)
  };
}

function renderDashboardView(trendRange) {
  const range = trendRange || '6M';
  document.getElementById('page-title').textContent = 'Tổng quan Điều hành Nhân sự';
  document.getElementById('page-subtitle').textContent = 'Phân tích quy mô nhân sự, biến động và cảnh báo nghiệp vụ tức thời';

  const container = document.getElementById('view-container');
  const data = computeLocalDashboardData(getActiveLocationParam(), range);
  const k = data.kpis;
  const al = data.alerts;
  const scopeLabel = APP_STATE.session.scope.isAllLocations && APP_STATE.selectedLocationFilter === 'ALL'
    ? 'Toàn bộ các cơ sở' : getLocationName(getActiveLocationParam());

  container.innerHTML =
    '<div class="dash-3col">' +
      '<div class="kpi-stack">' +
        renderKpiCardHtml('Tổng nhân sự', k.totalHeadcount, 'Đang thuộc biên chế quản lý', 'users', '', 'navigateTo(\'employees\')') +
        renderKpiCardHtml('Đang làm việc (Active)', k.activeEmployees, 'Nhân sự chính thức hoạt động', 'user-check', '', 'navigateTo(\'employees\',{status:\'Active\'})') +
        renderKpiCardHtml('Tuyển mới tháng này', k.newHiresThisMonth, 'Nhân sự gia nhập trong tháng', 'user-plus', 'blue', 'openReportShortcut(\'RPT_11\')') +
        renderKpiCardHtml('Nghỉ việc tháng này', k.resignationsThisMonth, 'Nhân sự rời công ty trong tháng', 'user-minus', 'warn', 'openReportShortcut(\'RPT_12\')') +
        renderKpiCardHtml('Công việc HR chờ xử lý', k.pendingHrTasks, 'Hạng mục cần theo dõi & xử lý', 'check-square', 'blue', 'navigateTo(\'operations\',{subTab:\'tasks\'})') +
      '</div>' +

      '<div>' +
        '<div class="hero-card">' +
          '<div class="hero-content">' +
            '<div class="hero-badge"><i data-lucide="sparkles" width="13" height="13"></i> PHẠM VI: ' + escapeHtml(scopeLabel.toUpperCase()) + '</div>' +
            '<h2 class="hero-title">Xin chào, ' + escapeHtml(APP_STATE.session.user.DisplayName) + '</h2>' +
            '<p class="hero-desc">Quản trị toàn diện hồ sơ 360°, hợp đồng, biến động nhân sự, C&B và phân tích dữ liệu lịch sử đa cơ sở.</p>' +
            '<div class="hero-actions">' +
              (canPerm('EMPLOYEES', 'CanCreate') ? '<button class="btn hero-btn-light" onclick="openEmployeeFormModal()"><i data-lucide="plus" width="15" height="15"></i> Thêm nhân viên</button>' : '') +
              (canPerm('REPORTS', 'CanView') ? '<button class="btn hero-btn-outline" onclick="navigateTo(\'reports\')"><i data-lucide="pie-chart" width="15" height="15"></i> Trung tâm Báo cáo</button>' : '') +
            '</div>' +
          '</div>' +
          '<div class="hero-visual">' +
            '<svg width="140" height="110" viewBox="0 0 140 110" fill="none"><circle cx="95" cy="52" r="44" fill="rgba(255,255,255,0.08)"/><circle cx="52" cy="68" r="28" fill="rgba(127,178,153,0.22)"/><rect x="34" y="28" width="76" height="48" rx="14" stroke="rgba(255,255,255,0.35)" stroke-width="1.5"/><path d="M48 60L62 48L74 55L94 38" stroke="#A7D7BE" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/><circle cx="94" cy="38" r="4" fill="#FFFFFF"/></svg>' +
          '</div>' +
        '</div>' +

        '<div class="card">' +
          '<div class="card-header">' +
            '<div><h3 class="card-title">Xu hướng Quy mô Nhân sự (Headcount Trend)</h3><div class="card-subtitle">Tái hiện chính xác quân số tại thời điểm cuối mỗi tháng</div></div>' +
            '<div style="display:flex;gap:6px;">' +
              ['6M', '12M', 'THIS_YEAR'].map(function (r) {
                const lbl = r === '6M' ? '6 tháng' : (r === '12M' ? '12 tháng' : 'Năm nay');
                return '<button class="btn btn-sm ' + (range === r ? 'btn-primary' : 'btn-secondary') + '" onclick="renderDashboardView(\'' + r + '\')">' + lbl + '</button>';
              }).join('') +
            '</div>' +
          '</div>' +
          '<div class="chart-box-lg"><canvas id="chart-headcount-trend"></canvas></div>' +
          '<div class="mini-kpi-strip">' +
            '<div class="mini-kpi-box" onclick="openReportShortcut(\'RPT_19\')"><div class="mini-kpi-label">Turnover Rate</div><div class="mini-kpi-val">' + k.turnoverRate + '%</div></div>' +
            '<div class="mini-kpi-box" onclick="openReportShortcut(\'RPT_20\')"><div class="mini-kpi-label">Retention Rate</div><div class="mini-kpi-val">' + k.retentionRate + '%</div></div>' +
            '<div class="mini-kpi-box" onclick="navigateTo(\'employees\',{status:\'Probation\'})"><div class="mini-kpi-label">Đang thử việc</div><div class="mini-kpi-val">' + k.probationEmployees + '</div></div>' +
            '<div class="mini-kpi-box" onclick="openReportShortcut(\'RPT_32\')"><div class="mini-kpi-label">Thai sản / Nghỉ KL</div><div class="mini-kpi-val">' + (k.maternityLeaveEmployees + k.unpaidLeaveEmployees) + '</div></div>' +
          '</div>' +
        '</div>' +
      '</div>' +

      '<div class="dash-right-col">' +
        '<div class="card" style="margin-bottom:18px;">' +
          '<div class="card-header"><h3 class="card-title">HR Insights & Cảnh báo</h3><span class="badge badge-neutral">Live</span></div>' +
          '<div class="insights-list">' +
            '<div class="insight-row" onclick="openReportShortcut(\'RPT_27\')"><span class="insight-left"><i data-lucide="file-warning" width="16" height="16" style="color:var(--warning-text);"></i> Hợp đồng sắp hết hạn</span><span class="insight-count">' + k.upcomingContractExpiry + '</span></div>' +
            '<div class="insight-row" onclick="openReportShortcut(\'RPT_29\')"><span class="insight-left"><i data-lucide="hourglass" width="16" height="16" style="color:var(--accent-blue);"></i> Sắp hết thử việc</span><span class="insight-count">' + al.probationEnding.length + '</span></div>' +
            '<div class="insight-row" onclick="openReportShortcut(\'RPT_31\')"><span class="insight-left"><i data-lucide="sparkles" width="16" height="16" style="color:var(--accent-sage);"></i> Onboarding sắp tới</span><span class="insight-count">' + al.upcomingOnboarding.length + '</span></div>' +
            '<div class="insight-row" onclick="openReportShortcut(\'RPT_33\')"><span class="insight-left"><i data-lucide="baby" width="16" height="16" style="color:var(--accent-sage);"></i> Sắp quay lại sau thai sản</span><span class="insight-count">' + al.maternityReturning.length + '</span></div>' +
            '<div class="insight-row" onclick="openReportShortcut(\'RPT_30\')"><span class="insight-left"><i data-lucide="folder-x" width="16" height="16" style="color:var(--danger-text);"></i> Hồ sơ bắt buộc còn thiếu</span><span class="insight-count">' + al.missingDocsCount + '</span></div>' +
            (al.unprocessedPayrollNotesCount !== null ? '<div class="insight-row" onclick="navigateTo(\'payroll\',{subTab:\'payrollNotes\'})"><span class="insight-left"><i data-lucide="receipt" width="16" height="16" style="color:var(--warning-text);"></i> Payroll Notes chưa xử lý</span><span class="insight-count">' + al.unprocessedPayrollNotesCount + '</span></div>' : '') +
          '</div>' +
        '</div>' +

        '<div class="card">' +
          '<div class="card-header"><h3 class="card-title">Công việc & Sự kiện HR</h3><button class="btn btn-ghost btn-sm" onclick="navigateTo(\'operations\',{subTab:\'tasks\'})">Xem tất cả</button></div>' +
          '<div class="task-list">' + renderDashboardTasksHtml(data.upcomingTasks || []) + '</div>' +
        '</div>' +
      '</div>' +
    '</div>' +

    '<div class="dash-charts-grid">' +
      '<div class="card"><div class="card-header"><h3 class="card-title">Tuyển mới vs Nghỉ việc</h3></div><div class="chart-box"><canvas id="chart-hires-resign"></canvas></div></div>' +
      '<div class="card"><div class="card-header"><h3 class="card-title">Phân bổ theo Cơ sở</h3></div><div class="chart-box"><canvas id="chart-by-location"></canvas></div></div>' +
      '<div class="card"><div class="card-header"><h3 class="card-title">Phân bổ theo Phòng ban</h3></div><div class="chart-box"><canvas id="chart-by-dept"></canvas></div></div>' +
      '<div class="card"><div class="card-header"><h3 class="card-title">Cơ cấu Giới tính</h3></div><div class="chart-box"><canvas id="chart-by-gender"></canvas></div></div>' +
      '<div class="card"><div class="card-header"><h3 class="card-title">Phân bổ Độ tuổi & Thâm niên</h3></div><div class="chart-box"><canvas id="chart-by-age"></canvas></div></div>' +
      '<div class="card"><div class="card-header"><h3 class="card-title">Xu hướng Turnover & Retention (%)</h3></div><div class="chart-box"><canvas id="chart-turnover-retention"></canvas></div></div>' +
    '</div>';

  refreshIcons();
  renderDashboardCharts(data.charts);
}

function renderKpiCardHtml(label, value, desc, icon, iconCls, onClickJs) {
  return '<div class="kpi-card" onclick="' + onClickJs + '">' +
    '<div><div class="kpi-label">' + escapeHtml(label) + '</div><div class="kpi-value">' + formatNumber(value) + '</div><div class="kpi-desc">' + escapeHtml(desc) + '</div></div>' +
    '<div class="kpi-icon ' + (iconCls || '') + '"><i data-lucide="' + icon + '" width="20" height="20"></i></div></div>';
}

function renderDashboardTasksHtml(tasks) {
  if (!tasks.length) return renderEmptyState('Không có công việc HR tồn đọng.');
  return tasks.slice(0, 6).map(function (t) {
    return '<div style="padding:10px 12px;border-radius:12px;background:var(--bg-surface-alt);display:flex;justify-content:space-between;align-items:flex-start;gap:10px;">' +
      '<div><div style="font-weight:600;font-size:13px;">' + escapeHtml(t.TaskTitle) + '</div>' +
      '<div style="font-size:11px;color:var(--text-muted);margin-top:2px;">Hạn: ' + escapeHtml(t.DueDate || 'Chưa đặt') + ' · ' + escapeHtml(t.AssignedTo || 'HR') + '</div></div>' +
      getStatusBadge(t.Priority) + '</div>';
  }).join('');
}

function renderDashboardCharts(charts) {
  const palette = ['#4B7863', '#7FB299', '#5B8FB9', '#8DA9C4', '#D4A373', '#A3B18A', '#588157', '#6B705C'];
  const baseOpts = { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } }, scales: { x: { grid: { display: false } }, y: { beginAtZero: true, grid: { color: 'rgba(0,0,0,0.04)' } } } };

  destroyChart('hcTrend');
  APP_STATE.charts.hcTrend = new Chart(document.getElementById('chart-headcount-trend'), {
    type: 'line',
    data: {
      labels: charts.headcountTrend.map(function (i) { return i.label; }),
      datasets: [{
        label: 'Nhân sự cuối kỳ',
        data: charts.headcountTrend.map(function (i) { return i.count; }),
        borderColor: '#4B7863', backgroundColor: 'rgba(75,120,99,0.12)', fill: true, tension: 0.35, borderWidth: 2.5, pointRadius: 4
      }]
    },
    options: baseOpts
  });

  destroyChart('hiresResign');
  APP_STATE.charts.hiresResign = new Chart(document.getElementById('chart-hires-resign'), {
    type: 'bar',
    data: {
      labels: charts.hiresVsResignations.map(function (i) { return i.label; }),
      datasets: [
        { label: 'Tuyển mới', data: charts.hiresVsResignations.map(function (i) { return i.hires; }), backgroundColor: '#4B7863', borderRadius: 6 },
        { label: 'Nghỉ việc', data: charts.hiresVsResignations.map(function (i) { return i.resignations; }), backgroundColor: '#D97757', borderRadius: 6 }
      ]
    },
    options: Object.assign({}, baseOpts, { plugins: { legend: { display: true, position: 'bottom' } } })
  });

  destroyChart('byLoc');
  APP_STATE.charts.byLoc = new Chart(document.getElementById('chart-by-location'), {
    type: 'bar',
    data: {
      labels: charts.byLocation.slice(0, 8).map(function (i) { return i.label; }),
      datasets: [{ data: charts.byLocation.slice(0, 8).map(function (i) { return i.count; }), backgroundColor: '#7FB299', borderRadius: 6 }]
    },
    options: Object.assign({}, baseOpts, { indexAxis: 'y' })
  });

  destroyChart('byDept');
  APP_STATE.charts.byDept = new Chart(document.getElementById('chart-by-dept'), {
    type: 'bar',
    data: {
      labels: charts.byDepartment.slice(0, 8).map(function (i) { return i.label; }),
      datasets: [{ data: charts.byDepartment.slice(0, 8).map(function (i) { return i.count; }), backgroundColor: '#5B8FB9', borderRadius: 6 }]
    },
    options: baseOpts
  });

  destroyChart('byGender');
  APP_STATE.charts.byGender = new Chart(document.getElementById('chart-by-gender'), {
    type: 'doughnut',
    data: {
      labels: charts.byGender.map(function (i) { return i.label; }),
      datasets: [{ data: charts.byGender.map(function (i) { return i.count; }), backgroundColor: palette, borderWidth: 0 }]
    },
    options: { responsive: true, maintainAspectRatio: false, cutout: '65%', plugins: { legend: { position: 'bottom' } } }
  });

  destroyChart('byAge');
  APP_STATE.charts.byAge = new Chart(document.getElementById('chart-by-age'), {
    type: 'bar',
    data: {
      labels: charts.byAgeGroup.map(function (i) { return i.label; }),
      datasets: [{ label: 'Độ tuổi', data: charts.byAgeGroup.map(function (i) { return i.count; }), backgroundColor: '#8DA9C4', borderRadius: 6 }]
    },
    options: baseOpts
  });

  destroyChart('turnRet');
  APP_STATE.charts.turnRet = new Chart(document.getElementById('chart-turnover-retention'), {
    type: 'line',
    data: {
      labels: charts.turnoverTrend.map(function (i) { return i.label; }),
      datasets: [
        { label: 'Retention %', data: charts.retentionTrend.map(function (i) { return i.rate; }), borderColor: '#4B7863', tension: 0.3, borderWidth: 2 },
        { label: 'Turnover %', data: charts.turnoverTrend.map(function (i) { return i.rate; }), borderColor: '#D97757', tension: 0.3, borderWidth: 2 }
      ]
    },
    options: Object.assign({}, baseOpts, { plugins: { legend: { display: true, position: 'bottom' } } })
  });
}

function openReportShortcut(reportId) {
  if (canPerm('REPORTS', 'CanView')) navigateTo('reports', { reportId: reportId });
  else showToast('Tài khoản không có quyền xem phân hệ Báo cáo.', 'warning');
}

function renderEmployeesView(params) {
  if (params && params.status !== undefined) APP_STATE.empListState.status = params.status;
  document.getElementById('page-title').textContent = 'Quản lý Hồ sơ Nhân sự';
  document.getElementById('page-subtitle').textContent = 'Danh sách nhân viên tức thời từ bộ nhớ đệm, tự động lưu ngầm về Google Sheets';

  const actions = [];
  if (canPerm('EMPLOYEES', 'CanCreate')) {
    actions.push('<button class="btn btn-secondary" onclick="downloadUnifiedEmployeeExcelTemplate()"><i data-lucide="file-spreadsheet" width="15" height="15"></i> Tải mẫu Excel</button>');
    actions.push('<button class="btn btn-secondary" onclick="openImportModal(\'EMPLOYEE_FULL\')"><i data-lucide="upload" width="15" height="15"></i> Import Excel</button>');
    actions.push('<button class="btn btn-primary" onclick="openEmployeeFormModal()"><i data-lucide="user-plus" width="15" height="15"></i> Thêm nhân viên</button>');
  }
  if (canPerm('EMPLOYEES', 'CanExport')) {
    actions.push('<button class="btn btn-secondary" onclick="exportEmployeesCurrent(\'xlsx\')"><i data-lucide="download" width="15" height="15"></i> Xuất Excel</button>');
  }
  document.getElementById('page-primary-actions').innerHTML = actions.join('');

  const st = APP_STATE.empListState;
  const allowedLocs = APP_STATE.session.scope.allowedLocations || [];
  const compOpts = buildSelectOptions(APP_STATE.config.companies, 'CompanyID', 'CompanyName', st.companyId, 'Tất cả công ty');
  const locOpts = buildSelectOptions(allowedLocs, 'LocationID', 'LocationName', st.locationId, 'Cơ sở trong phạm vi');
  const deptOpts = buildSelectOptions(APP_STATE.config.departments, 'DepartmentID', 'DepartmentName', st.departmentId, 'Tất cả phòng ban');

  const container = document.getElementById('view-container');
  container.innerHTML = '<div class="card">' +
    '<div class="toolbar">' +
      '<div class="toolbar-filters">' +
        '<input type="text" id="emp-search" class="filter-input" style="min-width:220px;" placeholder="Tìm mã NS, họ tên, email, SĐT..." value="' + escapeHtml(st.search) + '">' +
        '<select id="emp-filter-comp" class="filter-input">' + compOpts + '</select>' +
        (allowedLocs.length > 1 || APP_STATE.session.scope.isAllLocations ? '<select id="emp-filter-loc" class="filter-input">' + locOpts + '</select>' : '') +
        '<select id="emp-filter-dept" class="filter-input">' + deptOpts + '</select>' +
        '<select id="emp-filter-status" class="filter-input">' +
          ['', 'Active', 'Probation', 'Onboarding', 'Maternity Leave', 'Unpaid Leave', 'Resigned', 'Terminated'].map(function (s) {
            return '<option value="' + s + '"' + (st.status === s ? ' selected' : '') + '>' + (s || 'Tất cả trạng thái') + '</option>';
          }).join('') +
        '</select>' +
        '<input type="date" id="emp-filter-hire-from" class="filter-input" title="Nhận việc từ ngày" value="' + escapeHtml(st.hireDateFrom) + '">' +
        '<label style="display:inline-flex;align-items:center;gap:6px;font-size:12px;cursor:pointer;"><input type="checkbox" id="emp-only-deleted"' + (st.onlyDeleted ? ' checked' : '') + '> Đã xóa mềm</label>' +
      '</div>' +
      '<div class="toolbar-actions">' +
        '<button class="btn btn-secondary btn-sm" onclick="openColumnToggleModal()"><i data-lucide="columns-3" width="14" height="14"></i> Cột</button>' +
        '<button class="btn btn-ghost btn-sm" onclick="resetEmployeeFilters()">Đặt lại</button>' +
      '</div>' +
    '</div>' +
    '<div id="emp-table-wrap"></div>' +
  '</div>';

  document.getElementById('emp-search').addEventListener('input', function (e) {
    st.search = e.target.value.trim();
    st.page = 1;
    fetchEmployeeTable();
  });
  ['emp-filter-comp', 'emp-filter-loc', 'emp-filter-dept', 'emp-filter-status', 'emp-filter-hire-from', 'emp-only-deleted'].forEach(function (id) {
    const el = document.getElementById(id);
    if (!el) return;
    el.addEventListener('change', function () {
      st.companyId = document.getElementById('emp-filter-comp').value;
      if (document.getElementById('emp-filter-loc')) st.locationId = document.getElementById('emp-filter-loc').value;
      st.departmentId = document.getElementById('emp-filter-dept').value;
      st.status = document.getElementById('emp-filter-status').value;
      st.hireDateFrom = document.getElementById('emp-filter-hire-from').value;
      st.onlyDeleted = document.getElementById('emp-only-deleted').checked;
      st.page = 1;
      fetchEmployeeTable();
    });
  });

  refreshIcons();
  fetchEmployeeTable();
}

function resetEmployeeFilters() {
  APP_STATE.empListState = Object.assign(APP_STATE.empListState, {
    search: '', companyId: '', locationId: '', departmentId: '', status: '', hireDateFrom: '', onlyDeleted: false, page: 1
  });
  renderEmployeesView();
}

function queryLocalEmployees(opts) {
  let list = (APP_STORE.employees || []).slice();
  if (opts.onlyDeleted) list = list.filter(function (e) { return Boolean(e.IsDeleted); });
  else if (!opts.includeDeleted) list = list.filter(function (e) { return !e.IsDeleted; });

  if (opts.locationId && opts.locationId !== 'ALL') list = list.filter(function (e) { return e.LocationID === opts.locationId; });
  if (opts.companyId) list = list.filter(function (e) { return e.CompanyID === opts.companyId; });
  if (opts.departmentId) list = list.filter(function (e) { return e.DepartmentID === opts.departmentId; });
  if (opts.status) list = list.filter(function (e) { return e.CurrentStatus === opts.status; });
  if (opts.hireDateFrom) list = list.filter(function (e) { return e.HireDate && e.HireDate >= opts.hireDateFrom; });

  const q = String(opts.search || '').trim().toLowerCase();
  if (q) {
    const fields = ['EmployeeID', 'EmployeeCode', 'OldEmployeeCode', 'FullName', 'PreferredName', 'CompanyEmail', 'PersonalPhone', 'JobTitle', 'JobPosition'];
    list = list.filter(function (e) {
      return fields.some(function (f) { return String(e[f] || '').toLowerCase().indexOf(q) !== -1; });
    });
  }

  if (opts.sortBy) {
    const dir = String(opts.sortDir || 'asc').toLowerCase() === 'desc' ? -1 : 1;
    list.sort(function (a, b) {
      return String(a[opts.sortBy] || '').localeCompare(String(b[opts.sortBy] || ''), 'vi') * dir;
    });
  }

  const total = list.length;
  const pageSize = opts.pageSize || 20;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const safePage = Math.min(Math.max(1, opts.page || 1), totalPages);
  const start = (safePage - 1) * pageSize;
  const items = opts.noPagination ? list : list.slice(start, start + pageSize);

  return { items: items, total: total, page: safePage, pageSize: pageSize, totalPages: totalPages };
}

function fetchEmployeeTable() {
  const st = APP_STATE.empListState;
  const reqLoc = st.locationId || (getActiveLocationParam() === 'ALL' ? '' : getActiveLocationParam());
  const data = queryLocalEmployees({
    search: st.search, companyId: st.companyId, locationId: reqLoc, departmentId: st.departmentId,
    status: st.status, hireDateFrom: st.hireDateFrom, onlyDeleted: st.onlyDeleted,
    sortBy: st.sortBy, sortDir: st.sortDir, page: st.page, pageSize: st.pageSize
  });

  const cols = [
    { key: 'EmployeeCode', label: 'Mã NS' },
    { key: 'FullName', label: 'Nhân sự' },
    { key: 'LocationID', label: 'Cơ sở' },
    { key: 'DepartmentID', label: 'Phòng ban' },
    { key: 'JobTitle', label: 'Chức danh' },
    { key: 'HireDate', label: 'Ngày nhận việc' },
    { key: 'CurrentStatus', label: 'Trạng thái' }
  ].filter(function (c) { return !st.hiddenCols[c.key]; });

  const wrap = document.getElementById('emp-table-wrap');
  if (!wrap) return;
  if (!data.items || data.items.length === 0) {
    wrap.innerHTML = renderEmptyState('Không tìm thấy hồ sơ nhân viên nào.');
    refreshIcons();
    return;
  }

  let html = '<div class="table-wrap"><table class="data-table"><thead><tr>';
  cols.forEach(function (c) {
    html += '<th onclick="sortEmployees(\'' + c.key + '\')">' + escapeHtml(c.label) + (st.sortBy === c.key ? (st.sortDir === 'asc' ? ' ▲' : ' ▼') : '') + '</th>';
  });
  html += '<th style="text-align:right;">Thao tác</th></tr></thead><tbody>';

  data.items.forEach(function (emp) {
    html += '<tr>';
    cols.forEach(function (c) {
      let val = emp[c.key];
      if (c.key === 'FullName') {
        val = '<div style="display:flex;align-items:center;gap:10px;">' + renderAvatarHtml(emp, 'emp-row-avatar') +
          '<div><a href="javascript:void(0)" style="font-weight:600;" onclick="navigateTo(\'employee360\',{employeeId:\'' + emp.EmployeeID + '\'})">' + escapeHtml(emp.FullName) + '</a>' +
          '<div style="font-size:11px;color:var(--text-muted);">' + escapeHtml(emp.CompanyEmail || emp.PersonalPhone || '') + '</div></div></div>';
      } else if (c.key === 'LocationID') val = escapeHtml(getLocationName(emp.LocationID));
      else if (c.key === 'DepartmentID') val = escapeHtml(getDeptName(emp.DepartmentID));
      else if (c.key === 'CurrentStatus') val = getStatusBadge(emp.CurrentStatus);
      else val = escapeHtml(val || '—');
      html += '<td>' + val + '</td>';
    });
    html += '<td style="text-align:right;white-space:nowrap;">' +
      '<button class="btn btn-ghost btn-sm" title="Hồ sơ 360°" onclick="navigateTo(\'employee360\',{employeeId:\'' + emp.EmployeeID + '\'})"><i data-lucide="eye" width="14" height="14"></i></button>';
    if (!emp.IsDeleted) {
      if (canPerm('EMPLOYEES', 'CanEdit')) {
        html += '<button class="btn btn-ghost btn-sm" title="Sửa" onclick="openEmployeeFormModal(\'' + emp.EmployeeID + '\')"><i data-lucide="pencil" width="14" height="14"></i></button>';
      }
      if (canPerm('EMPLOYEES', 'CanDelete')) {
        html += '<button class="btn btn-ghost btn-sm" style="color:var(--danger-text);" title="Xóa mềm" onclick="softDeleteEmployee(\'' + emp.EmployeeID + '\',\'' + escapeHtml(emp.FullName) + '\')"><i data-lucide="trash-2" width="14" height="14"></i></button>';
      }
    } else if (canPerm('EMPLOYEES', 'CanEdit')) {
      html += '<button class="btn btn-secondary btn-sm" onclick="restoreEmployee(\'' + emp.EmployeeID + '\')">Khôi phục</button>';
    }
    html += '</td></tr>';
  });
  html += '</tbody></table></div>';

  html += '<div class="pagination"><span>Hiển thị ' + data.items.length + ' / ' + data.total + ' nhân sự (Trang ' + data.page + '/' + data.totalPages + ')</span>' +
    '<div class="pagination-btns">' +
    '<button class="btn btn-secondary btn-sm" ' + (data.page <= 1 ? 'disabled' : '') + ' onclick="APP_STATE.empListState.page--;fetchEmployeeTable()">Trước</button>' +
    '<button class="btn btn-secondary btn-sm" ' + (data.page >= data.totalPages ? 'disabled' : '') + ' onclick="APP_STATE.empListState.page++;fetchEmployeeTable()">Sau</button>' +
    '</div></div>';

  wrap.innerHTML = html;
  refreshIcons();
}

function sortEmployees(col) {
  const st = APP_STATE.empListState;
  if (st.sortBy === col) st.sortDir = st.sortDir === 'asc' ? 'desc' : 'asc';
  else { st.sortBy = col; st.sortDir = 'asc'; }
  fetchEmployeeTable();
}

function openColumnToggleModal() {
  const allCols = [
    ['EmployeeCode', 'Mã NS'], ['FullName', 'Nhân sự'], ['LocationID', 'Cơ sở'],
    ['DepartmentID', 'Phòng ban'], ['JobTitle', 'Chức danh'], ['HireDate', 'Ngày nhận việc'], ['CurrentStatus', 'Trạng thái']
  ];
  const body = allCols.map(function (c) {
    const checked = !APP_STATE.empListState.hiddenCols[c[0]] ? ' checked' : '';
    return '<label style="display:flex;align-items:center;gap:8px;padding:7px 0;cursor:pointer;"><input type="checkbox" class="col-toggle-chk" value="' + c[0] + '"' + checked + '> ' + escapeHtml(c[1]) + '</label>';
  }).join('');
  openModal('Ẩn / Hiện cột bảng Nhân sự', body, '<button class="btn btn-primary" onclick="applyColumnToggle()">Áp dụng</button>', 'sm');
}
function applyColumnToggle() {
  document.querySelectorAll('.col-toggle-chk').forEach(function (chk) {
    APP_STATE.empListState.hiddenCols[chk.value] = !chk.checked;
  });
  closeModal();
  fetchEmployeeTable();
}

/* ==================== FULL 5-TAB EMPLOYEE FORM + AVATAR + 1YYMMNNN ==================== */
window._empFormDraft = null;

function openEmployeeFormModal(employeeId) {
  const emp = employeeId ? ((APP_STORE.employees || []).find(function (e) { return e.EmployeeID === employeeId; }) || {}) : {};
  const personal = employeeId ? ((APP_STORE.personalFamily || []).find(function (p) { return p.EmployeeID === employeeId; }) || {}) : {};
  const familyMembers = employeeId ? (APP_STORE.familyMembers || []).filter(function (f) { return f.EmployeeID === employeeId && !f.IsDeleted; }) : [];
  const educationList = employeeId ? (APP_STORE.education || []).filter(function (e) { return e.EmployeeID === employeeId && !e.IsDeleted; }) : [];
  const payroll = employeeId ? ((APP_STORE.payrollMaster || []).find(function (p) { return p.EmployeeID === employeeId && !p.IsDeleted; }) || {}) : {};

  const allowedLocs = APP_STATE.session.scope.allowedLocations || [];
  const defaultLoc = emp.LocationID || (allowedLocs[0] && allowedLocs[0].LocationID) || '';
  const defaultHireDate = emp.HireDate || formatDateLocal(new Date());
  const defaultCode = emp.EmployeeCode || predictNextEmployeeCodeLocal(defaultHireDate);
  const canChangeLoc = APP_STATE.session.scope.isAllLocations || !employeeId;
  const canPayrollEdit = canPerm('PAYROLL', 'CanCreate') || canPerm('PAYROLL', 'CanEdit');

  window._empFormDraft = {
    employeeId: employeeId || '',
    avatarFileObj: null,
    existingAvatarUrl: emp.AvatarURL || '',
    familyList: familyMembers.length ? JSON.parse(JSON.stringify(familyMembers)) : [],
    educationList: educationList.length ? JSON.parse(JSON.stringify(educationList)) : []
  };

  const tabsHtml =
    '<div class="form-tabs">' +
      '<button type="button" class="form-tab-btn active" data-tab="basic" onclick="switchEmpFormTab(\'basic\')">1. Cơ bản & Ảnh</button>' +
      '<button type="button" class="form-tab-btn" data-tab="work" onclick="switchEmpFormTab(\'work\')">2. Công việc</button>' +
      '<button type="button" class="form-tab-btn" data-tab="family" onclick="switchEmpFormTab(\'family\')">3. Cá nhân & Gia đình</button>' +
      '<button type="button" class="form-tab-btn" data-tab="education" onclick="switchEmpFormTab(\'education\')">4. Học vấn & Chứng chỉ</button>' +
      (canPayrollEdit ? '<button type="button" class="form-tab-btn" data-tab="payroll" onclick="switchEmpFormTab(\'payroll\')">5. Lương & Phúc lợi</button>' : '') +
    '</div>';

  const tabBasic =
    '<div class="emp-form-panel" data-panel="basic">' +
      '<div class="avatar-upload-box">' +
        '<div class="avatar-preview-lg" id="ef-avatar-preview">' + (emp.AvatarURL ? '<img src="' + escapeHtml(emp.AvatarURL) + '">' : '<i data-lucide="user" width="28" height="28"></i>') + '</div>' +
        '<div style="flex:1;">' +
          '<div style="font-weight:600;font-size:13px;">Ảnh đại diện nhân viên (Avatar)</div>' +
          '<div style="font-size:11px;color:var(--text-muted);margin:3px 0 8px;" id="ef-drive-path-hint">Lưu phân tầng Drive: Pháp nhân → Cơ sở → Bộ phận → Mã NV_Họ tên</div>' +
          '<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">' +
            '<label class="btn btn-secondary btn-sm" style="cursor:pointer;"><i data-lucide="image-plus" width="14" height="14"></i> Chọn ảnh<input type="file" id="ef-avatar-input" accept="image/*" class="hidden" onchange="handleAvatarFileSelect(this)"></label>' +
            '<span id="ef-avatar-filename" style="font-size:12px;color:var(--text-secondary);">' + (emp.AvatarURL ? 'Đã có ảnh đại diện' : 'Chưa chọn ảnh') + '</span>' +
          '</div>' +
        '</div>' +
      '</div>' +
      '<div class="form-grid-3">' +
        '<div class="form-group"><label class="form-label">Mã nhân sự (1YYMMNNN)</label><input id="ef-code" class="form-control" value="' + escapeHtml(defaultCode) + '" placeholder="Tự sinh 1YYMMNNN" oninput="updateDrivePathPreview()"></div>' +
        '<div class="form-group"><label class="form-label">Mã nhân sự cũ</label><input id="ef-oldcode" class="form-control" value="' + escapeHtml(emp.OldEmployeeCode || '') + '"></div>' +
        '<div class="form-group"><label class="form-label">Họ và tên <span class="req">*</span></label><input id="ef-name" class="form-control" value="' + escapeHtml(emp.FullName || '') + '" required oninput="updateDrivePathPreview()"></div>' +
        '<div class="form-group"><label class="form-label">Tên thường gọi</label><input id="ef-pref" class="form-control" value="' + escapeHtml(emp.PreferredName || '') + '"></div>' +
        '<div class="form-group"><label class="form-label">Giới tính</label><select id="ef-gender" class="form-control">' + ['Nam', 'Nữ', 'Khác'].map(function (g) { return '<option' + (emp.Gender === g ? ' selected' : '') + '>' + g + '</option>'; }).join('') + '</select></div>' +
        '<div class="form-group"><label class="form-label">Ngày sinh</label><input type="date" id="ef-dob" class="form-control" value="' + escapeHtml(emp.DateOfBirth || '') + '"></div>' +
        '<div class="form-group"><label class="form-label">Quốc tịch</label><input id="ef-nat" class="form-control" value="' + escapeHtml(emp.Nationality || 'Việt Nam') + '"></div>' +
        '<div class="form-group"><label class="form-label">SĐT cá nhân</label><input id="ef-phone" class="form-control" value="' + escapeHtml(emp.PersonalPhone || '') + '"></div>' +
        '<div class="form-group"><label class="form-label">Email cá nhân</label><input type="email" id="ef-pemail" class="form-control" value="' + escapeHtml(emp.PersonalEmail || '') + '"></div>' +
        '<div class="form-group col-span-2"><label class="form-label">Email công ty</label><input type="email" id="ef-cemail" class="form-control" value="' + escapeHtml(emp.CompanyEmail || '') + '"></div>' +
      '</div>' +
    '</div>';

  const tabWork =
    '<div class="emp-form-panel hidden" data-panel="work">' +
      '<div class="form-grid-3">' +
        '<div class="form-group"><label class="form-label">Pháp nhân (Công ty)</label><select id="ef-comp" class="form-control" onchange="updateDrivePathPreview()">' + buildSelectOptions(APP_STATE.config.companies, 'CompanyID', 'CompanyName', emp.CompanyID, '-- Chọn công ty --') + '</select></div>' +
        '<div class="form-group"><label class="form-label">Cơ sở làm việc <span class="req">*</span></label><select id="ef-loc" class="form-control" onchange="updateDrivePathPreview()"' + (!canChangeLoc ? ' disabled' : '') + '>' + buildSelectOptions(allowedLocs, 'LocationID', 'LocationName', defaultLoc) + '</select></div>' +
        '<div class="form-group"><label class="form-label">Bộ phận / Phòng ban</label><select id="ef-dept" class="form-control" onchange="updateDrivePathPreview()">' + buildSelectOptions(APP_STATE.config.departments, 'DepartmentID', 'DepartmentName', emp.DepartmentID, '-- Chọn phòng ban --') + '</select></div>' +
        '<div class="form-group"><label class="form-label">Chức danh công việc</label><input id="ef-title" class="form-control" value="' + escapeHtml(emp.JobTitle || '') + '"></div>' +
        '<div class="form-group"><label class="form-label">Vị trí công việc</label><input id="ef-pos" class="form-control" value="' + escapeHtml(emp.JobPosition || '') + '"></div>' +
        '<div class="form-group"><label class="form-label">Ngạch/bậc</label><input id="ef-grade" class="form-control" value="' + escapeHtml(emp.JobGrade || '') + '"></div>' +
        '<div class="form-group"><label class="form-label">Mã quản lý trực tiếp</label><input id="ef-mgr" class="form-control" value="' + escapeHtml(emp.DirectManagerID || '') + '"></div>' +
        '<div class="form-group"><label class="form-label">Loại nhân viên</label><select id="ef-type" class="form-control">' + ['Full-time', 'Part-time', 'Contract', 'Intern', 'Collaborator'].map(function (t) { return '<option' + (emp.EmployeeType === t ? ' selected' : '') + '>' + t + '</option>'; }).join('') + '</select></div>' +
        '<div class="form-group"><label class="form-label">Nhóm lao động</label><input id="ef-cat" class="form-control" value="' + escapeHtml(emp.EmploymentCategory || '') + '"></div>' +
        '<div class="form-group"><label class="form-label">Nguồn tuyển dụng</label><input id="ef-src" class="form-control" value="' + escapeHtml(emp.RecruitmentSource || '') + '"></div>' +
        '<div class="form-group"><label class="form-label">Người tuyển dụng</label><input id="ef-recruiter" class="form-control" value="' + escapeHtml(emp.Recruiter || '') + '"></div>' +
        '<div class="form-group"><label class="form-label">Trạng thái hiện tại <span class="req">*</span></label><select id="ef-status" class="form-control">' + ['Onboarding', 'Probation', 'Active', 'Maternity Leave', 'Unpaid Leave', 'Resigned', 'Terminated'].map(function (s) { return '<option' + ((emp.CurrentStatus || 'Active') === s ? ' selected' : '') + '>' + s + '</option>'; }).join('') + '</select></div>' +
        '<div class="form-group"><label class="form-label">Ngày nhận việc <span class="req">*</span></label><input type="date" id="ef-hire" class="form-control" value="' + escapeHtml(defaultHireDate) + '" onchange="onHireDateChangeInForm(this.value)"></div>' +
        '<div class="form-group"><label class="form-label">Bắt đầu thử việc</label><input type="date" id="ef-probstart" class="form-control" value="' + escapeHtml(emp.ProbationStartDate || '') + '"></div>' +
        '<div class="form-group"><label class="form-label">Kết thúc thử việc</label><input type="date" id="ef-probend" class="form-control" value="' + escapeHtml(emp.ProbationEndDate || '') + '"></div>' +
        '<div class="form-group"><label class="form-label">Ngày chính thức</label><input type="date" id="ef-official" class="form-control" value="' + escapeHtml(emp.OfficialDate || '') + '"></div>' +
      '</div>' +
    '</div>';

  const tabFamily =
    '<div class="emp-form-panel hidden" data-panel="family">' +
      '<div style="font-weight:700;font-size:13px;margin-bottom:10px;">Thông tin cá nhân & Liên hệ khẩn cấp</div>' +
      '<div class="form-grid-3">' +
        '<div class="form-group"><label class="form-label">Số CCCD/CMND</label><input id="ef-cccd" class="form-control" value="' + escapeHtml(personal.CitizenID || '') + '"></div>' +
        '<div class="form-group"><label class="form-label">Ngày cấp CCCD</label><input type="date" id="ef-cccd-date" class="form-control" value="' + escapeHtml(personal.CitizenIDIssueDate || '') + '"></div>' +
        '<div class="form-group"><label class="form-label">Ngày hết hạn CCCD</label><input type="date" id="ef-cccd-exp" class="form-control" value="' + escapeHtml(personal.CitizenIDExpiryDate || '') + '"></div>' +
        '<div class="form-group"><label class="form-label">Nơi cấp CCCD</label><input id="ef-cccd-place" class="form-control" value="' + escapeHtml(personal.CitizenIDIssuePlace || '') + '"></div>' +
        '<div class="form-group"><label class="form-label">Tình trạng hôn nhân</label><select id="ef-marital" class="form-control">' + ['Độc thân', 'Đã kết hôn', 'Ly hôn', 'Khác'].map(function (m) { return '<option' + (personal.MaritalStatus === m ? ' selected' : '') + '>' + m + '</option>'; }).join('') + '</select></div>' +
        '<div class="form-group"><label class="form-label">Tỉnh / Thành phố</label><input id="ef-prov" class="form-control" value="' + escapeHtml(personal.Province || '') + '"></div>' +
        '<div class="form-group col-span-3"><label class="form-label">Địa chỉ thường trú</label><input id="ef-perm-addr" class="form-control" value="' + escapeHtml(personal.PermanentAddress || '') + '"></div>' +
        '<div class="form-group col-span-3"><label class="form-label">Địa chỉ hiện tại</label><input id="ef-addr" class="form-control" value="' + escapeHtml(personal.CurrentAddress || '') + '"></div>' +
        '<div class="form-group"><label class="form-label">Người liên hệ khẩn cấp</label><input id="ef-ec-name" class="form-control" value="' + escapeHtml(personal.EmergencyContactName || '') + '"></div>' +
        '<div class="form-group"><label class="form-label">Mối quan hệ</label><input id="ef-ec-rel" class="form-control" value="' + escapeHtml(personal.EmergencyContactRelationship || '') + '"></div>' +
        '<div class="form-group"><label class="form-label">SĐT liên hệ khẩn cấp</label><input id="ef-ec-phone" class="form-control" value="' + escapeHtml(personal.EmergencyContactPhone || '') + '"></div>' +
      '</div>' +
      '<div style="display:flex;justify-content:space-between;align-items:center;margin:14px 0 10px;border-top:1px solid var(--border-subtle);padding-top:14px;">' +
        '<div style="font-weight:700;font-size:13px;">Thành viên gia đình & Người phụ thuộc</div>' +
        '<button type="button" class="btn btn-secondary btn-sm" onclick="addEmpFormFamilyRow()">+ Thêm thành viên</button>' +
      '</div>' +
      '<div id="ef-family-repeater"></div>' +
    '</div>';

  const tabEdu =
    '<div class="emp-form-panel hidden" data-panel="education">' +
      '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;">' +
        '<div style="font-weight:700;font-size:13px;">Bằng cấp, Học vấn & Chứng chỉ chuyên môn</div>' +
        '<button type="button" class="btn btn-secondary btn-sm" onclick="addEmpFormEduRow()">+ Thêm học vấn / chứng chỉ</button>' +
      '</div>' +
      '<div id="ef-edu-repeater"></div>' +
    '</div>';

  const tabPayroll = canPayrollEdit ? (
    '<div class="emp-form-panel hidden" data-panel="payroll">' +
      '<div class="form-grid-3">' +
        '<div class="form-group"><label class="form-label">Loại lương</label><select id="ef-sal-type" class="form-control">' + ['Monthly', 'Hourly', 'Project', 'Commission'].map(function (x) { return '<option' + (payroll.SalaryType === x ? ' selected' : '') + '>' + x + '</option>'; }).join('') + '</select></div>' +
        '<div class="form-group"><label class="form-label">Hình thức Gross/Net</label><select id="ef-sal-gn" class="form-control">' + ['Gross', 'Net'].map(function (x) { return '<option' + (payroll.GrossNetType === x ? ' selected' : '') + '>' + x + '</option>'; }).join('') + '</select></div>' +
        '<div class="form-group"><label class="form-label">Lương cơ bản (VND)</label><input type="number" id="ef-sal-basic" class="form-control" value="' + escapeHtml(payroll.BasicSalary || '') + '"></div>' +
        '<div class="form-group"><label class="form-label">Lương chức danh (VND)</label><input type="number" id="ef-sal-pos" class="form-control" value="' + escapeHtml(payroll.PositionSalary || '') + '"></div>' +
        '<div class="form-group"><label class="form-label">Phụ cấp trách nhiệm</label><input type="number" id="ef-sal-resp" class="form-control" value="' + escapeHtml(payroll.ResponsibilityAllowance || '') + '"></div>' +
        '<div class="form-group"><label class="form-label">Phụ cấp ăn trưa</label><input type="number" id="ef-sal-meal" class="form-control" value="' + escapeHtml(payroll.MealAllowance || '') + '"></div>' +
        '<div class="form-group"><label class="form-label">Phụ cấp điện thoại</label><input type="number" id="ef-sal-phone" class="form-control" value="' + escapeHtml(payroll.PhoneAllowance || '') + '"></div>' +
        '<div class="form-group"><label class="form-label">Phụ cấp đi lại</label><input type="number" id="ef-sal-trans" class="form-control" value="' + escapeHtml(payroll.TransportAllowance || '') + '"></div>' +
        '<div class="form-group"><label class="form-label">Phụ cấp khác</label><input type="number" id="ef-sal-other" class="form-control" value="' + escapeHtml(payroll.OtherAllowance || '') + '"></div>' +
        '<div class="form-group"><label class="form-label">Mức lương đóng BHXH</label><input type="number" id="ef-sal-bhxh" class="form-control" value="' + escapeHtml(payroll.SocialInsuranceSalary || '') + '"></div>' +
        '<div class="form-group"><label class="form-label">Mức lương BHYT</label><input type="number" id="ef-sal-bhyt" class="form-control" value="' + escapeHtml(payroll.HealthInsuranceSalary || '') + '"></div>' +
        '<div class="form-group"><label class="form-label">Mức lương BHTN</label><input type="number" id="ef-sal-bhtn" class="form-control" value="' + escapeHtml(payroll.UnemploymentInsuranceSalary || '') + '"></div>' +
        '<div class="form-group"><label class="form-label">Mã số thuế cá nhân</label><input id="ef-sal-tax" class="form-control" value="' + escapeHtml(payroll.PersonalTaxCode || '') + '"></div>' +
        '<div class="form-group"><label class="form-label">Tên ngân hàng</label><input id="ef-sal-bank" class="form-control" value="' + escapeHtml(payroll.BankName || '') + '"></div>' +
        '<div class="form-group"><label class="form-label">Số tài khoản ngân hàng</label><input id="ef-sal-acc" class="form-control" value="' + escapeHtml(payroll.BankAccount || '') + '"></div>' +
        '<div class="form-group col-span-2"><label class="form-label">Chủ tài khoản</label><input id="ef-sal-holder" class="form-control" value="' + escapeHtml(payroll.AccountHolder || '') + '"></div>' +
      '</div>' +
    '</div>'
  ) : '';

  const footer = '<button class="btn btn-secondary" onclick="closeModal()">Hủy</button>' +
    '<button class="btn btn-primary" onclick="submitEmployeeForm(\'' + (employeeId || '') + '\')"><i data-lucide="check" width="15" height="15"></i> Lưu hồ sơ đầy đủ</button>';

  openModal(employeeId ? 'Cập nhật Hồ sơ Nhân viên Đầy đủ' : 'Tiếp nhận Nhân viên Mới (Đầy đủ thông tin)',
    '<form id="emp-save-form">' + tabsHtml + tabBasic + tabWork + tabFamily + tabEdu + tabPayroll + '</form>',
    footer, 'lg');

  renderEmpFormFamilyRepeater();
  renderEmpFormEduRepeater();
  updateDrivePathPreview();
}

function switchEmpFormTab(tabName) {
  document.querySelectorAll('.form-tab-btn').forEach(function (b) {
    b.classList.toggle('active', b.getAttribute('data-tab') === tabName);
  });
  document.querySelectorAll('.emp-form-panel').forEach(function (p) {
    p.classList.toggle('hidden', p.getAttribute('data-panel') !== tabName);
  });
}

function onHireDateChangeInForm(hireDateVal) {
  if (!window._empFormDraft || window._empFormDraft.employeeId) return;
  const codeInput = document.getElementById('ef-code');
  if (codeInput) {
    codeInput.value = predictNextEmployeeCodeLocal(hireDateVal);
    updateDrivePathPreview();
  }
}

function updateDrivePathPreview() {
  const hint = document.getElementById('ef-drive-path-hint');
  if (!hint) return;
  const compId = document.getElementById('ef-comp') ? document.getElementById('ef-comp').value : '';
  const locId = document.getElementById('ef-loc') ? document.getElementById('ef-loc').value : '';
  const deptId = document.getElementById('ef-dept') ? document.getElementById('ef-dept').value : '';
  const code = (document.getElementById('ef-code') ? document.getElementById('ef-code').value.trim() : '') || '1YYMMNNN';
  const name = (document.getElementById('ef-name') ? document.getElementById('ef-name').value.trim() : '') || 'Họ tên';
  hint.textContent = 'Folder Drive: ' + getCompanyName(compId) + ' → ' + getLocationName(locId) + ' → ' + getDeptName(deptId) + ' → ' + code + '_' + name;
}

async function handleAvatarFileSelect(inputEl) {
  const file = inputEl && inputEl.files && inputEl.files[0];
  if (!file) return;
  try {
    const compressed = await compressAvatarImage(file);
    window._empFormDraft.avatarFileObj = compressed;
    document.getElementById('ef-avatar-preview').innerHTML = '<img src="' + compressed.base64Data + '">';
    document.getElementById('ef-avatar-filename').textContent = file.name + ' (đã nén tối ưu)';
  } catch (e) {
    showToast(e.message, 'error');
  }
}

function syncFamilyDraftFromDom() {
  if (!window._empFormDraft) return;
  window._empFormDraft.familyList.forEach(function (item, idx) {
    const n = document.getElementById('ef-fam-name-' + idx);
    if (!n) return;
    item.FullName = n.value.trim();
    item.Relationship = document.getElementById('ef-fam-rel-' + idx).value.trim();
    item.DateOfBirth = document.getElementById('ef-fam-dob-' + idx).value;
    item.Occupation = document.getElementById('ef-fam-occ-' + idx).value.trim();
    item.IsDependent = document.getElementById('ef-fam-dep-' + idx).checked;
    item.TaxCode = document.getElementById('ef-fam-tax-' + idx).value.trim();
  });
}

function addEmpFormFamilyRow() {
  syncFamilyDraftFromDom();
  window._empFormDraft.familyList.push({ FullName: '', Relationship: '', DateOfBirth: '', Occupation: '', IsDependent: false, TaxCode: '' });
  renderEmpFormFamilyRepeater();
}

function removeEmpFormFamilyRow(idx) {
  syncFamilyDraftFromDom();
  window._empFormDraft.familyList.splice(idx, 1);
  renderEmpFormFamilyRepeater();
}

function renderEmpFormFamilyRepeater() {
  const wrap = document.getElementById('ef-family-repeater');
  if (!wrap) return;
  const list = window._empFormDraft.familyList || [];
  if (!list.length) {
    wrap.innerHTML = '<div style="font-size:12px;color:var(--text-muted);padding:10px;background:var(--bg-surface-alt);border-radius:10px;">Chưa có thành viên gia đình. Nhấn "+ Thêm thành viên" để khai báo người thân / người phụ thuộc.</div>';
    return;
  }
  wrap.innerHTML = list.map(function (fm, idx) {
    return '<div class="repeater-card">' +
      '<div class="repeater-header"><span>Thành viên #' + (idx + 1) + '</span>' +
      (!fm.FamilyMemberID ? '<button type="button" class="btn btn-ghost btn-sm" style="color:var(--danger-text);" onclick="removeEmpFormFamilyRow(' + idx + ')">Xóa</button>' : '') + '</div>' +
      '<div class="form-grid-3">' +
        '<div class="form-group"><label class="form-label">Họ và tên</label><input id="ef-fam-name-' + idx + '" class="form-control" value="' + escapeHtml(fm.FullName || '') + '"></div>' +
        '<div class="form-group"><label class="form-label">Mối quan hệ</label><input id="ef-fam-rel-' + idx + '" class="form-control" placeholder="Vợ/Chồng, Con, Bố/Mẹ" value="' + escapeHtml(fm.Relationship || '') + '"></div>' +
        '<div class="form-group"><label class="form-label">Ngày sinh</label><input type="date" id="ef-fam-dob-' + idx + '" class="form-control" value="' + escapeHtml(fm.DateOfBirth || '') + '"></div>' +
        '<div class="form-group"><label class="form-label">Nghề nghiệp</label><input id="ef-fam-occ-' + idx + '" class="form-control" value="' + escapeHtml(fm.Occupation || '') + '"></div>' +
        '<div class="form-group"><label class="form-label">Mã số thuế</label><input id="ef-fam-tax-' + idx + '" class="form-control" value="' + escapeHtml(fm.TaxCode || '') + '"></div>' +
        '<div class="form-group" style="display:flex;align-items:flex-end;padding-bottom:8px;"><label style="display:flex;align-items:center;gap:6px;font-size:12px;"><input type="checkbox" id="ef-fam-dep-' + idx + '"' + (fm.IsDependent ? ' checked' : '') + '> Người phụ thuộc</label></div>' +
      '</div></div>';
  }).join('');
}

function syncEduDraftFromDom() {
  if (!window._empFormDraft) return;
  window._empFormDraft.educationList.forEach(function (item, idx) {
    const lvl = document.getElementById('ef-edu-lvl-' + idx);
    if (!lvl) return;
    item.EducationLevel = lvl.value.trim();
    item.Institution = document.getElementById('ef-edu-inst-' + idx).value.trim();
    item.Major = document.getElementById('ef-edu-major-' + idx).value.trim();
    item.GraduationYear = document.getElementById('ef-edu-year-' + idx).value;
    item.DegreeType = document.getElementById('ef-edu-deg-' + idx).value.trim();
    item.CertificateName = document.getElementById('ef-edu-cert-' + idx).value.trim();
    item.IssuingOrganization = document.getElementById('ef-edu-org-' + idx).value.trim();
    item.IssueDate = document.getElementById('ef-edu-date-' + idx).value;
  });
}

function addEmpFormEduRow() {
  syncEduDraftFromDom();
  window._empFormDraft.educationList.push({ EducationLevel: '', Institution: '', Major: '', GraduationYear: '', DegreeType: '', CertificateName: '', IssuingOrganization: '', IssueDate: '' });
  renderEmpFormEduRepeater();
}

function removeEmpFormEduRow(idx) {
  syncEduDraftFromDom();
  window._empFormDraft.educationList.splice(idx, 1);
  renderEmpFormEduRepeater();
}

function renderEmpFormEduRepeater() {
  const wrap = document.getElementById('ef-edu-repeater');
  if (!wrap) return;
  const list = window._empFormDraft.educationList || [];
  if (!list.length) {
    wrap.innerHTML = '<div style="font-size:12px;color:var(--text-muted);padding:10px;background:var(--bg-surface-alt);border-radius:10px;">Chưa có học vấn / chứng chỉ. Nhấn "+ Thêm học vấn / chứng chỉ" để khai báo.</div>';
    return;
  }
  wrap.innerHTML = list.map(function (ed, idx) {
    return '<div class="repeater-card">' +
      '<div class="repeater-header"><span>Học vấn / Chứng chỉ #' + (idx + 1) + '</span>' +
      (!ed.EducationID ? '<button type="button" class="btn btn-ghost btn-sm" style="color:var(--danger-text);" onclick="removeEmpFormEduRow(' + idx + ')">Xóa</button>' : '') + '</div>' +
      '<div class="form-grid-3">' +
        '<div class="form-group"><label class="form-label">Trình độ học vấn</label><input id="ef-edu-lvl-' + idx + '" class="form-control" placeholder="Đại học, Thạc sĩ..." value="' + escapeHtml(ed.EducationLevel || '') + '"></div>' +
        '<div class="form-group"><label class="form-label">Cơ sở đào tạo</label><input id="ef-edu-inst-' + idx + '" class="form-control" value="' + escapeHtml(ed.Institution || '') + '"></div>' +
        '<div class="form-group"><label class="form-label">Chuyên ngành</label><input id="ef-edu-major-' + idx + '" class="form-control" value="' + escapeHtml(ed.Major || '') + '"></div>' +
        '<div class="form-group"><label class="form-label">Năm tốt nghiệp</label><input type="number" id="ef-edu-year-' + idx + '" class="form-control" value="' + escapeHtml(ed.GraduationYear || '') + '"></div>' +
        '<div class="form-group"><label class="form-label">Loại văn bằng</label><input id="ef-edu-deg-' + idx + '" class="form-control" value="' + escapeHtml(ed.DegreeType || '') + '"></div>' +
        '<div class="form-group"><label class="form-label">Tên chứng chỉ</label><input id="ef-edu-cert-' + idx + '" class="form-control" value="' + escapeHtml(ed.CertificateName || '') + '"></div>' +
        '<div class="form-group"><label class="form-label">Đơn vị cấp CC</label><input id="ef-edu-org-' + idx + '" class="form-control" value="' + escapeHtml(ed.IssuingOrganization || '') + '"></div>' +
        '<div class="form-group"><label class="form-label">Ngày cấp CC</label><input type="date" id="ef-edu-date-' + idx + '" class="form-control" value="' + escapeHtml(ed.IssueDate || '') + '"></div>' +
      '</div></div>';
  }).join('');
}

function submitEmployeeForm(employeeId) {
  const fullName = document.getElementById('ef-name').value.trim();
  const locId = document.getElementById('ef-loc').value;
  if (!fullName || !locId) return showToast('Họ tên và Cơ sở làm việc là bắt buộc.', 'error');

  syncFamilyDraftFromDom();
  syncEduDraftFromDom();

  const hireDate = document.getElementById('ef-hire').value || formatDateLocal(new Date());
  const codeVal = document.getElementById('ef-code').value.trim() || predictNextEmployeeCodeLocal(hireDate);

  const empObj = {
    EmployeeID: employeeId || undefined,
    EmployeeCode: codeVal,
    OldEmployeeCode: document.getElementById('ef-oldcode').value.trim(),
    FullName: fullName,
    PreferredName: document.getElementById('ef-pref').value.trim(),
    Gender: document.getElementById('ef-gender').value,
    DateOfBirth: document.getElementById('ef-dob').value,
    Nationality: document.getElementById('ef-nat').value.trim(),
    PersonalPhone: document.getElementById('ef-phone').value.trim(),
    PersonalEmail: document.getElementById('ef-pemail').value.trim(),
    CompanyEmail: document.getElementById('ef-cemail').value.trim(),
    CompanyID: document.getElementById('ef-comp').value,
    LocationID: locId,
    DepartmentID: document.getElementById('ef-dept').value,
    JobTitle: document.getElementById('ef-title').value.trim(),
    JobPosition: document.getElementById('ef-pos').value.trim(),
    JobGrade: document.getElementById('ef-grade').value.trim(),
    DirectManagerID: document.getElementById('ef-mgr').value.trim(),
    EmployeeType: document.getElementById('ef-type').value,
    EmploymentCategory: document.getElementById('ef-cat').value.trim(),
    RecruitmentSource: document.getElementById('ef-src').value.trim(),
    Recruiter: document.getElementById('ef-recruiter').value.trim(),
    HireDate: hireDate,
    ProbationStartDate: document.getElementById('ef-probstart').value,
    ProbationEndDate: document.getElementById('ef-probend').value,
    OfficialDate: document.getElementById('ef-official').value,
    CurrentStatus: document.getElementById('ef-status').value,
    AvatarURL: (window._empFormDraft.avatarFileObj && window._empFormDraft.avatarFileObj.base64Data) || window._empFormDraft.existingAvatarUrl || ''
  };

  const personalObj = {
    CitizenID: document.getElementById('ef-cccd').value.trim(),
    CitizenIDIssueDate: document.getElementById('ef-cccd-date').value,
    CitizenIDExpiryDate: document.getElementById('ef-cccd-exp').value,
    CitizenIDIssuePlace: document.getElementById('ef-cccd-place').value.trim(),
    MaritalStatus: document.getElementById('ef-marital').value,
    Province: document.getElementById('ef-prov').value.trim(),
    PermanentAddress: document.getElementById('ef-perm-addr').value.trim(),
    CurrentAddress: document.getElementById('ef-addr').value.trim(),
    EmergencyContactName: document.getElementById('ef-ec-name').value.trim(),
    EmergencyContactRelationship: document.getElementById('ef-ec-rel').value.trim(),
    EmergencyContactPhone: document.getElementById('ef-ec-phone').value.trim()
  };

  const familyList = (window._empFormDraft.familyList || []).filter(function (f) { return f.FullName; });
  const eduList = (window._empFormDraft.educationList || []).filter(function (e) { return e.EducationLevel || e.Institution || e.CertificateName; });

  let payrollObj = null;
  if (document.getElementById('ef-sal-basic')) {
    payrollObj = {
      SalaryType: document.getElementById('ef-sal-type').value,
      GrossNetType: document.getElementById('ef-sal-gn').value,
      BasicSalary: Number(document.getElementById('ef-sal-basic').value) || 0,
      PositionSalary: Number(document.getElementById('ef-sal-pos').value) || 0,
      ResponsibilityAllowance: Number(document.getElementById('ef-sal-resp').value) || 0,
      MealAllowance: Number(document.getElementById('ef-sal-meal').value) || 0,
      PhoneAllowance: Number(document.getElementById('ef-sal-phone').value) || 0,
      TransportAllowance: Number(document.getElementById('ef-sal-trans').value) || 0,
      OtherAllowance: Number(document.getElementById('ef-sal-other').value) || 0,
      SocialInsuranceSalary: Number(document.getElementById('ef-sal-bhxh').value) || 0,
      HealthInsuranceSalary: Number(document.getElementById('ef-sal-bhyt').value) || 0,
      UnemploymentInsuranceSalary: Number(document.getElementById('ef-sal-bhtn').value) || 0,
      PersonalTaxCode: document.getElementById('ef-sal-tax').value.trim(),
      BankName: document.getElementById('ef-sal-bank').value.trim(),
      BankAccount: document.getElementById('ef-sal-acc').value.trim(),
      AccountHolder: document.getElementById('ef-sal-holder').value.trim()
    };
  }

  // 1. Cập nhật lạc quan vào APP_STORE ngay lập tức (0ms lag)
  const tempEmpId = employeeId || ('EMP-TEMP-' + Date.now());
  const optimisticEmp = Object.assign({ EmployeeID: tempEmpId, IsDeleted: false }, empObj);
  if (employeeId) {
    const idx = APP_STORE.employees.findIndex(function (e) { return e.EmployeeID === employeeId; });
    if (idx !== -1) APP_STORE.employees[idx] = Object.assign({}, APP_STORE.employees[idx], optimisticEmp);
  } else {
    APP_STORE.employees.unshift(optimisticEmp);
  }

  const pfIdx = APP_STORE.personalFamily.findIndex(function (p) { return p.EmployeeID === tempEmpId; });
  if (pfIdx !== -1) APP_STORE.personalFamily[pfIdx] = Object.assign({}, APP_STORE.personalFamily[pfIdx], personalObj, { EmployeeID: tempEmpId });
  else APP_STORE.personalFamily.push(Object.assign({ EmployeeID: tempEmpId }, personalObj));

  if (payrollObj && (payrollObj.BasicSalary > 0 || payrollObj.BankAccount)) {
    const payIdx = APP_STORE.payrollMaster.findIndex(function (p) { return p.EmployeeID === tempEmpId && !p.IsDeleted; });
    if (payIdx !== -1) APP_STORE.payrollMaster[payIdx] = Object.assign({}, APP_STORE.payrollMaster[payIdx], payrollObj);
    else APP_STORE.payrollMaster.push(Object.assign({ EmployeeID: tempEmpId, CompanyID: empObj.CompanyID, LocationID: empObj.LocationID }, payrollObj));
  }

  closeModal();
  showToast('Đã lưu nhanh hồ sơ! Đang đồng bộ ngầm về Google Sheets...', 'success');
  refreshActiveViewOnly();

  // 2. Đẩy vào hàng đợi đồng bộ ngầm
  const apiPayload = {
    employee: Object.assign({}, empObj, { AvatarURL: window._empFormDraft.existingAvatarUrl || '' }),
    personal: personalObj,
    familyMembers: familyList,
    educationList: eduList,
    payroll: payrollObj,
    avatar: window._empFormDraft.avatarFileObj || null
  };

  enqueueBackgroundSave({
    action: 'SAVE_EMPLOYEE',
    payload: apiPayload,
    onSuccess: function (res) {
      if (!res || !res.employee) return;
      const realEmp = res.employee;
      const idx = APP_STORE.employees.findIndex(function (e) { return e.EmployeeID === tempEmpId || e.EmployeeID === realEmp.EmployeeID; });
      if (idx !== -1) APP_STORE.employees[idx] = realEmp;
      else APP_STORE.employees.unshift(realEmp);

      if (res.personal) {
        const pIdx = APP_STORE.personalFamily.findIndex(function (p) { return p.EmployeeID === tempEmpId || p.EmployeeID === realEmp.EmployeeID; });
        if (pIdx !== -1) APP_STORE.personalFamily[pIdx] = res.personal;
        else APP_STORE.personalFamily.push(res.personal);
      }
      if (res.familyMembers && res.familyMembers.length) {
        APP_STORE.familyMembers = APP_STORE.familyMembers.filter(function (f) { return f.EmployeeID !== realEmp.EmployeeID; }).concat(res.familyMembers);
      }
      if (res.education && res.education.length) {
        APP_STORE.education = APP_STORE.education.filter(function (e) { return e.EmployeeID !== realEmp.EmployeeID; }).concat(res.education);
      }
      if (res.payroll) {
        const pmIdx = APP_STORE.payrollMaster.findIndex(function (p) { return p.EmployeeID === tempEmpId || p.EmployeeID === realEmp.EmployeeID; });
        if (pmIdx !== -1) APP_STORE.payrollMaster[pmIdx] = res.payroll;
        else APP_STORE.payrollMaster.push(res.payroll);
      }
      if (APP_STATE.active360EmpId === tempEmpId) APP_STATE.active360EmpId = realEmp.EmployeeID;
      refreshActiveViewOnly();
    }
  });
}

async function softDeleteEmployee(empId, name) {
  const ok = await showConfirmDialog('Xác nhận xóa mềm', 'Bạn có chắc chắn muốn xóa mềm hồ sơ "' + name + '"? Dữ liệu lịch sử vẫn được bảo toàn.', 'Xóa mềm', true);
  if (!ok) return;
  const emp = APP_STORE.employees.find(function (e) { return e.EmployeeID === empId; });
  if (emp) emp.IsDeleted = true;
  fetchEmployeeTable();
  showToast('Đã xóa mềm hồ sơ (đang lưu ngầm).', 'success');
  enqueueBackgroundSave({ action: 'SOFT_DELETE_EMPLOYEE', payload: { employeeId: empId } });
}

function restoreEmployee(empId) {
  const emp = APP_STORE.employees.find(function (e) { return e.EmployeeID === empId; });
  if (emp) emp.IsDeleted = false;
  fetchEmployeeTable();
  showToast('Đã khôi phục hồ sơ (đang lưu ngầm).', 'success');
  enqueueBackgroundSave({ action: 'RESTORE_EMPLOYEE', payload: { employeeId: empId } });
}

async function exportEmployeesCurrent(format) {
  try {
    const st = APP_STATE.empListState;
    const data = await callApi('EXPORT_DATA', {
      exportType: 'EMPLOYEES',
      companyId: st.companyId,
      locationId: st.locationId || getActiveLocationParam(),
      departmentId: st.departmentId,
      status: st.status,
      search: st.search
    }, { loadingText: 'Đang kết xuất dữ liệu...' });
    exportRowsToFile(data, format || 'xlsx');
    showToast('Xuất dữ liệu thành công.', 'success');
  } catch (e) { showToast(e.message, 'error'); }
}

/* ==================== EMPLOYEE 360 PROFILE (14 TABS - 0ms LOCAL BUILD) ==================== */
function buildLocalEmployee360(employeeId) {
  const emp = (APP_STORE.employees || []).find(function (e) { return e.EmployeeID === employeeId; });
  if (!emp) return null;

  const personal = (APP_STORE.personalFamily || []).find(function (p) { return p.EmployeeID === employeeId; }) || {};
  const familyMembers = (APP_STORE.familyMembers || []).filter(function (f) { return f.EmployeeID === employeeId && !f.IsDeleted; });
  const education = (APP_STORE.education || []).filter(function (e) { return e.EmployeeID === employeeId && !e.IsDeleted; });
  const history = (APP_STORE.employmentHistory || []).filter(function (h) { return h.EmployeeID === employeeId && !h.IsDeleted; })
    .sort(function (a, b) { return String(b.EffectiveDate).localeCompare(String(a.EffectiveDate)); });
  const movements = (APP_STORE.movements || []).filter(function (m) { return m.EmployeeID === employeeId && !m.IsDeleted; })
    .sort(function (a, b) { return String(b.MovementDate).localeCompare(String(a.MovementDate)); });

  const canContracts = canPerm('CONTRACTS', 'CanView');
  const contracts = canContracts ? (APP_STORE.contracts || []).filter(function (c) { return c.EmployeeID === employeeId && !c.IsDeleted; }) : [];

  const canPayroll = canPerm('PAYROLL', 'CanView');
  const payrollMaster = canPayroll ? (APP_STORE.payrollMaster || []).filter(function (p) { return p.EmployeeID === employeeId && !p.IsDeleted; }) : [];
  const salaryHistory = canPayroll ? (APP_STORE.salaryHistory || []).filter(function (s) { return s.EmployeeID === employeeId && !s.IsDeleted; }) : [];
  const payrollNotes = canPayroll ? (APP_STORE.payrollNotes || []).filter(function (n) { return n.EmployeeID === employeeId && !n.IsDeleted; }) : [];

  const canLeave = canPerm('LEAVE', 'CanView');
  const leaves = canLeave ? (APP_STORE.leaves || []).filter(function (l) { return l.EmployeeID === employeeId && !l.IsDeleted; }) : [];

  const canOnboarding = canPerm('ONBOARDING', 'CanView');
  const onboarding = canOnboarding ? (APP_STORE.onboarding || []).filter(function (o) { return o.EmployeeID === employeeId && !o.IsDeleted; }) : [];

  const canOffboarding = canPerm('OFFBOARDING', 'CanView');
  const offboarding = canOffboarding ? (APP_STORE.offboarding || []).filter(function (o) { return o.EmployeeID === employeeId && !o.IsDeleted; }) : [];

  const canDocuments = canPerm('DOCUMENTS', 'CanView');
  const documents = canDocuments ? (APP_STORE.documents || []).filter(function (d) { return d.EmployeeID === employeeId && !d.IsDeleted; }) : [];

  const canER = canPerm('EMPLOYEE_RELATIONS', 'CanView');
  const employeeRelations = canER ? (APP_STORE.employeeRelations || []).filter(function (r) { return r.EmployeeID === employeeId && !r.IsDeleted; }) : [];

  const timeline = [];
  history.forEach(function (h) { timeline.push({ date: h.EffectiveDate, type: 'HISTORY', title: h.MovementType, detail: h.Reason || h.NewPosition || h.NewLocationID || '' }); });
  movements.forEach(function (m) { timeline.push({ date: m.EffectiveDate || m.MovementDate, type: 'MOVEMENT', title: m.MovementType, detail: (m.PreviousValue || '') + ' -> ' + (m.NewValue || '') }); });
  if (canContracts) contracts.forEach(function (c) { timeline.push({ date: c.StartDate || c.SigningDate, type: 'CONTRACT', title: 'Hợp đồng: ' + c.ContractType, detail: c.ContractNumber + ' (' + c.ContractStatus + ')' }); });
  if (canOnboarding) onboarding.forEach(function (o) { timeline.push({ date: o.ActualStartDate || o.ExpectedStartDate, type: 'ONBOARDING', title: 'Onboarding', detail: 'Trạng thái: ' + o.OnboardingStatus + ' (' + (o.CompletionRate || 0) + '%)' }); });
  if (canOffboarding) offboarding.forEach(function (o) { timeline.push({ date: o.LastWorkingDate || o.ResignationDate, type: 'OFFBOARDING', title: 'Offboarding', detail: (o.ResignationType || '') + ' - ' + (o.OffboardingStatus || '') }); });
  timeline.sort(function (a, b) { return String(b.date || '').localeCompare(String(a.date || '')); });

  return {
    employee: emp, personal: personal, familyMembers: familyMembers, education: education,
    employmentHistory: history, movements: movements,
    contracts: { restricted: !canContracts, items: contracts },
    payroll: { restricted: !canPayroll, master: payrollMaster, salaryHistory: salaryHistory, notes: payrollNotes },
    leaves: { restricted: !canLeave, items: leaves },
    onboarding: { restricted: !canOnboarding, items: onboarding },
    offboarding: { restricted: !canOffboarding, items: offboarding },
    documents: { restricted: !canDocuments, items: documents },
    employeeRelations: { restricted: !canER, items: employeeRelations },
    timeline: timeline
  };
}

function openEmployee360(employeeId, tab) {
  if (!employeeId) return navigateTo('employees');
  APP_STATE.active360EmpId = employeeId;
  APP_STATE.active360Tab = tab || APP_STATE.active360Tab || 'overview';
  document.getElementById('page-title').textContent = 'Hồ sơ Nhân viên 360°';
  document.getElementById('page-subtitle').textContent = 'Toàn bộ vòng đời làm việc, hợp đồng, chế độ và lịch sử biến động';
  document.getElementById('page-primary-actions').innerHTML = '<button class="btn btn-secondary" onclick="navigateTo(\'employees\')"><i data-lucide="arrow-left" width="15" height="15"></i> Danh sách nhân sự</button>';

  const container = document.getElementById('view-container');
  const data = buildLocalEmployee360(employeeId);
  if (!data) {
    container.innerHTML = '<div class="card">' + renderEmptyState('Không tìm thấy nhân viên trong phạm vi cơ sở.') + '</div>';
    return;
  }

  const emp = data.employee;
  const tabs = [
    ['overview', '1. Tổng quan'], ['personal', '2. Thông tin cá nhân'], ['family', '3. Gia đình'],
    ['education', '4. Học vấn'], ['employment', '5. Công việc'], ['history', '6. Lịch sử công tác'],
    ['contracts', '7. Hợp đồng'], ['salary', '8. Lương & Phúc lợi'], ['leave', '9. Nghỉ chế độ'],
    ['payrollNotes', '10. Payroll Notes'], ['onboarding', '11. Onboarding'], ['relations', '12. Quan hệ LĐ'],
    ['documents', '13. Tài liệu'], ['timeline', '14. Timeline']
  ];

  container.innerHTML =
    '<div class="profile-hero">' +
      '<div class="profile-identity">' +
        renderAvatarHtml(emp, 'profile-avatar-lg') +
        '<div>' +
          '<div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">' +
            '<h2 style="margin:0;font-size:20px;">' + escapeHtml(emp.FullName) + '</h2>' + getStatusBadge(emp.CurrentStatus) +
          '</div>' +
          '<div style="font-size:13px;color:var(--text-secondary);margin-top:4px;">' +
            escapeHtml(emp.EmployeeCode) + ' · ' + escapeHtml(emp.JobTitle || 'Chưa gán chức danh') + ' · ' + escapeHtml(getLocationName(emp.LocationID)) +
          '</div>' +
        '</div>' +
      '</div>' +
      (canPerm('EMPLOYEES', 'CanEdit') ? '<button class="btn btn-primary" onclick="openEmployeeFormModal(\'' + emp.EmployeeID + '\')"><i data-lucide="pencil" width="14" height="14"></i> Sửa hồ sơ</button>' : '') +
    '</div>' +
    '<div class="profile-tabs">' +
      tabs.map(function (t) {
        return '<button class="profile-tab' + (APP_STATE.active360Tab === t[0] ? ' active' : '') + '" onclick="switch360Tab(\'' + t[0] + '\')">' + t[1] + '</button>';
      }).join('') +
    '</div>' +
    '<div class="card" id="tab-360-content"></div>';

  window._last360Data = data;
  render360TabContent(APP_STATE.active360Tab);
  refreshIcons();
}

function switch360Tab(tabId) {
  APP_STATE.active360Tab = tabId;
  document.querySelectorAll('.profile-tab').forEach(function (el) {
    el.classList.toggle('active', el.getAttribute('onclick').indexOf("'" + tabId + "'") !== -1);
  });
  render360TabContent(tabId);
  refreshIcons();
}

function render360TabContent(tabId) {
  const d = window._last360Data;
  const emp = d.employee;
  const p = d.personal || {};
  const el = document.getElementById('tab-360-content');

  if (tabId === 'overview') {
    el.innerHTML = '<div class="kv-grid">' +
      kv('Mã nhân viên', emp.EmployeeID) + kv('Mã nhân sự', emp.EmployeeCode) + kv('Họ và tên', emp.FullName) +
      kv('Công ty', getCompanyName(emp.CompanyID)) + kv('Cơ sở', getLocationName(emp.LocationID)) + kv('Phòng ban', getDeptName(emp.DepartmentID)) +
      kv('Chức danh', emp.JobTitle) + kv('Loại nhân viên', emp.EmployeeType) + kv('Ngày nhận việc', emp.HireDate) +
      kv('Email công ty', emp.CompanyEmail) + kv('SĐT cá nhân', emp.PersonalPhone) + kv('Ngày chính thức', emp.OfficialDate) +
    '</div>';
  } else if (tabId === 'personal') {
    el.innerHTML = '<div class="card-header"><h3 class="card-title">Thông tin cá nhân & Liên hệ khẩn cấp</h3>' +
      (canPerm('EMPLOYEES', 'CanEdit') ? '<button class="btn btn-secondary btn-sm" onclick="openPersonalModal(\'' + emp.EmployeeID + '\')">Cập nhật thông tin cá nhân</button>' : '') +
      '</div><div class="kv-grid">' +
      kv('Số CCCD/CMND', p.CitizenID) + kv('Ngày cấp', p.CitizenIDIssueDate) + kv('Nơi cấp', p.CitizenIDIssuePlace) +
      kv('Địa chỉ thường trú', p.PermanentAddress) + kv('Địa chỉ hiện tại', p.CurrentAddress) + kv('Tình trạng hôn nhân', p.MaritalStatus) +
      kv('Liên hệ khẩn cấp', p.EmergencyContactName) + kv('Mối quan hệ', p.EmergencyContactRelationship) + kv('SĐT khẩn cấp', p.EmergencyContactPhone) +
    '</div>';
  } else if (tabId === 'family') {
    el.innerHTML = '<div class="card-header"><h3 class="card-title">Thành viên gia đình & Người phụ thuộc</h3>' +
      (canPerm('EMPLOYEES', 'CanEdit') ? '<button class="btn btn-primary btn-sm" onclick="openSubRecordModal(\'FAMILY_MEMBER\',\'' + emp.EmployeeID + '\')">+ Thêm thành viên</button>' : '') +
      '</div>' + renderSimpleTable(d.familyMembers, [
        { key: 'FullName', label: 'Họ tên' }, { key: 'Relationship', label: 'Quan hệ' }, { key: 'DateOfBirth', label: 'Ngày sinh' },
        { key: 'IsDependent', label: 'Phụ thuộc', fmt: function (v) { return v ? 'Có' : 'Không'; } }, { key: 'TaxCode', label: 'Mã số thuế' }
      ], 'FAMILY_MEMBER', 'FamilyMemberID');
  } else if (tabId === 'education') {
    el.innerHTML = '<div class="card-header"><h3 class="card-title">Học vấn & Chứng chỉ</h3>' +
      (canPerm('EMPLOYEES', 'CanEdit') ? '<button class="btn btn-primary btn-sm" onclick="openSubRecordModal(\'EDUCATION\',\'' + emp.EmployeeID + '\')">+ Thêm bằng cấp</button>' : '') +
      '</div>' + renderSimpleTable(d.education, [
        { key: 'EducationLevel', label: 'Trình độ' }, { key: 'Institution', label: 'Trường / Đơn vị' }, { key: 'Major', label: 'Chuyên ngành' },
        { key: 'GraduationYear', label: 'Năm TN' }, { key: 'CertificateName', label: 'Chứng chỉ' }
      ], 'EDUCATION', 'EducationID');
  } else if (tabId === 'employment') {
    el.innerHTML = '<div class="kv-grid">' +
      kv('Loại nhân viên', emp.EmployeeType) + kv('Nhóm lao động', emp.EmploymentCategory) + kv('Nguồn tuyển dụng', emp.RecruitmentSource) +
      kv('Ngày nhận việc', emp.HireDate) + kv('Bắt đầu thử việc', emp.ProbationStartDate) + kv('Kết thúc thử việc', emp.ProbationEndDate) +
      kv('Ngày chính thức', emp.OfficialDate) + kv('Ngạch/bậc', emp.JobGrade) + kv('Ngày nghỉ cuối cùng', emp.LastWorkingDate) +
    '</div>';
  } else if (tabId === 'history') {
    el.innerHTML = '<div class="card-header"><h3 class="card-title">Lịch sử công tác & Điều chuyển</h3></div>' +
      renderSimpleTable(d.employmentHistory, [
        { key: 'EffectiveDate', label: 'Ngày hiệu lực' }, { key: 'MovementType', label: 'Loại biến động' },
        { key: 'PreviousLocationID', label: 'Cơ sở trước', fmt: getLocationName }, { key: 'NewLocationID', label: 'Cơ sở mới', fmt: getLocationName },
        { key: 'NewPosition', label: 'Vị trí mới' }, { key: 'Reason', label: 'Lý do' }
      ]);
  } else if (tabId === 'contracts') {
    if (d.contracts.restricted) el.innerHTML = renderEmptyState('Tài khoản không có quyền xem thông tin Hợp đồng.');
    else el.innerHTML = '<div class="card-header"><h3 class="card-title">Hợp đồng lao động</h3></div>' +
      renderSimpleTable(d.contracts.items, [
        { key: 'ContractNumber', label: 'Số HĐ' }, { key: 'ContractType', label: 'Loại HĐ' },
        { key: 'StartDate', label: 'Bắt đầu' }, { key: 'EndDate', label: 'Kết thúc' },
        { key: 'ContractStatus', label: 'Trạng thái', fmt: getStatusBadge }
      ]);
  } else if (tabId === 'salary') {
    if (d.payroll.restricted) el.innerHTML = renderEmptyState('Tài khoản không có quyền xem dữ liệu Lương & Phúc lợi.');
    else {
      const pm = (d.payroll.master || [])[0] || {};
      el.innerHTML = '<h3 class="card-title" style="margin-bottom:12px;">Hồ sơ lương hiện hành</h3><div class="kv-grid" style="margin-bottom:18px;">' +
        kv('Hình thức', pm.GrossNetType) + kv('Lương cơ bản', formatMoney(pm.BasicSalary)) + kv('Lương chức danh', formatMoney(pm.PositionSalary)) +
        kv('Lương đóng BHXH', formatMoney(pm.SocialInsuranceSalary)) + kv('Ngân hàng', pm.BankName) + kv('Số tài khoản', pm.BankAccount) +
        '</div><h3 class="card-title" style="margin-bottom:10px;">Lịch sử điều chỉnh lương</h3>' +
        renderSimpleTable(d.payroll.salaryHistory, [
          { key: 'EffectiveDate', label: 'Hiệu lực' }, { key: 'PreviousSalary', label: 'Lương cũ', fmt: formatMoney },
          { key: 'NewSalary', label: 'Lương mới', fmt: formatMoney }, { key: 'AdjustmentReason', label: 'Lý do' }, { key: 'ApprovalStatus', label: 'Trạng thái', fmt: getStatusBadge }
        ]);
    }
  } else if (tabId === 'leave') {
    if (d.leaves.restricted) el.innerHTML = renderEmptyState('Tài khoản không có quyền xem Nghỉ chế độ.');
    else el.innerHTML = renderSimpleTable(d.leaves.items, [
      { key: 'LeaveType', label: 'Loại nghỉ' }, { key: 'StartDate', label: 'Từ ngày' }, { key: 'EndDate', label: 'Đến ngày' },
      { key: 'TotalDays', label: 'Số ngày' }, { key: 'ApprovalStatus', label: 'Phê duyệt', fmt: getStatusBadge }
    ]);
  } else if (tabId === 'payrollNotes') {
    if (d.payroll.restricted) el.innerHTML = renderEmptyState('Tài khoản không có quyền xem Monthly Payroll Notes.');
    else el.innerHTML = renderSimpleTable(d.payroll.notes, [
      { key: 'PayrollMonth', label: 'Tháng' }, { key: 'PayrollYear', label: 'Năm' }, { key: 'NoteType', label: 'Loại lưu ý' },
      { key: 'AmountAddition', label: 'Cộng', fmt: formatMoney }, { key: 'AmountDeduction', label: 'Trừ', fmt: formatMoney }, { key: 'ProcessingStatus', label: 'Xử lý', fmt: getStatusBadge }
    ]);
  } else if (tabId === 'onboarding') {
    if (d.onboarding.restricted) el.innerHTML = renderEmptyState('Tài khoản không có quyền xem Onboarding.');
    else el.innerHTML = renderSimpleTable(d.onboarding.items, [
      { key: 'ExpectedStartDate', label: 'Dự kiến' }, { key: 'ActualStartDate', label: 'Thực tế' },
      { key: 'CompletionRate', label: 'Tiến độ (%)', fmt: function (v) { return (v || 0) + '%'; } }, { key: 'OnboardingStatus', label: 'Trạng thái', fmt: getStatusBadge }
    ]);
  } else if (tabId === 'relations') {
    if (d.employeeRelations.restricted) el.innerHTML = renderEmptyState('Tài khoản không có quyền xem Quan hệ lao động (dữ liệu nhạy cảm).');
    else el.innerHTML = renderSimpleTable(d.employeeRelations.items, [
      { key: 'CaseDate', label: 'Ngày phát sinh' }, { key: 'CaseType', label: 'Loại vụ việc' },
      { key: 'Severity', label: 'Mức độ', fmt: getStatusBadge }, { key: 'CaseStatus', label: 'Trạng thái', fmt: getStatusBadge }
    ]);
  } else if (tabId === 'documents') {
    if (d.documents.restricted) el.innerHTML = renderEmptyState('Tài khoản không có quyền xem Tài liệu hồ sơ.');
    else el.innerHTML = renderSimpleTable(d.documents.items, [
      { key: 'DocumentType', label: 'Loại tài liệu' }, { key: 'DocumentName', label: 'Tên tài liệu' },
      { key: 'ReceivedDate', label: 'Ngày nhận' }, { key: 'ExpiryDate', label: 'Hết hạn' }, { key: 'DocumentStatus', label: 'Trạng thái', fmt: getStatusBadge }
    ]);
  } else if (tabId === 'timeline') {
    if (!d.timeline || !d.timeline.length) el.innerHTML = renderEmptyState('Chưa có sự kiện nào trong timeline.');
    else el.innerHTML = d.timeline.map(function (t) {
      return '<div style="display:flex;gap:14px;padding:12px 0;border-bottom:1px solid var(--border-subtle);">' +
        '<div style="min-width:100px;font-size:12px;color:var(--text-muted);font-weight:600;">' + escapeHtml(t.date || '—') + '</div>' +
        '<div><div style="font-weight:600;">' + escapeHtml(t.title) + '</div><div style="font-size:12px;color:var(--text-secondary);">' + escapeHtml(t.detail) + '</div></div></div>';
    }).join('');
  }
}

function kv(label, val) {
  return '<div class="kv-item"><div class="kv-label">' + escapeHtml(label) + '</div><div class="kv-val">' + escapeHtml(val || '—') + '</div></div>';
}

function renderSimpleTable(items, cols, subType, idKey) {
  if (!items || items.length === 0) return renderEmptyState('Chưa có bản ghi.');
  let html = '<div class="table-wrap"><table class="data-table"><thead><tr>' +
    cols.map(function (c) { return '<th>' + escapeHtml(c.label) + '</th>'; }).join('') +
    (subType && canPerm('EMPLOYEES', 'CanDelete') ? '<th></th>' : '') + '</tr></thead><tbody>';
  items.forEach(function (item) {
    html += '<tr>' + cols.map(function (c) {
      const v = c.fmt ? c.fmt(item[c.key]) : escapeHtml(item[c.key] || '—');
      return '<td>' + v + '</td>';
    }).join('');
    if (subType && canPerm('EMPLOYEES', 'CanDelete')) {
      html += '<td><button class="btn btn-ghost btn-sm" style="color:var(--danger-text);" onclick="deleteSubRecord360(\'' + subType + '\',\'' + item[idKey] + '\')"><i data-lucide="trash-2" width="14" height="14"></i></button></td>';
    }
    html += '</tr>';
  });
  return html + '</tbody></table></div>';
}

function openPersonalModal(empId) {
  const p = (window._last360Data && window._last360Data.personal) || {};
  const body = '<div class="form-grid">' +
    '<div class="form-group"><label class="form-label">Số CCCD/CMND</label><input id="pf-cccd" class="form-control" value="' + escapeHtml(p.CitizenID || '') + '"></div>' +
    '<div class="form-group"><label class="form-label">Ngày cấp</label><input type="date" id="pf-issue" class="form-control" value="' + escapeHtml(p.CitizenIDIssueDate || '') + '"></div>' +
    '<div class="form-group"><label class="form-label">Nơi cấp</label><input id="pf-place" class="form-control" value="' + escapeHtml(p.CitizenIDIssuePlace || '') + '"></div>' +
    '<div class="form-group"><label class="form-label">Tình trạng hôn nhân</label><select id="pf-mar" class="form-control">' + ['Độc thân', 'Đã kết hôn', 'Ly hôn', 'Khác'].map(function (m) { return '<option' + (p.MaritalStatus === m ? ' selected' : '') + '>' + m + '</option>'; }).join('') + '</select></div>' +
    '<div class="form-group col-span-2"><label class="form-label">Địa chỉ thường trú</label><input id="pf-perm" class="form-control" value="' + escapeHtml(p.PermanentAddress || '') + '"></div>' +
    '<div class="form-group col-span-2"><label class="form-label">Địa chỉ hiện tại</label><input id="pf-curr" class="form-control" value="' + escapeHtml(p.CurrentAddress || '') + '"></div>' +
    '<div class="form-group"><label class="form-label">Liên hệ khẩn cấp</label><input id="pf-ecname" class="form-control" value="' + escapeHtml(p.EmergencyContactName || '') + '"></div>' +
    '<div class="form-group"><label class="form-label">SĐT khẩn cấp</label><input id="pf-ecphone" class="form-control" value="' + escapeHtml(p.EmergencyContactPhone || '') + '"></div>' +
    '</div>';
  openModal('Cập nhật Thông tin Cá nhân', body, '<button class="btn btn-secondary" onclick="closeModal()">Hủy</button><button class="btn btn-primary" onclick="savePersonal360(\'' + empId + '\')">Lưu</button>');
}
function savePersonal360(empId) {
  const data = {
    EmployeeID: empId,
    CitizenID: document.getElementById('pf-cccd').value.trim(),
    CitizenIDIssueDate: document.getElementById('pf-issue').value,
    CitizenIDIssuePlace: document.getElementById('pf-place').value.trim(),
    MaritalStatus: document.getElementById('pf-mar').value,
    PermanentAddress: document.getElementById('pf-perm').value.trim(),
    CurrentAddress: document.getElementById('pf-curr').value.trim(),
    EmergencyContactName: document.getElementById('pf-ecname').value.trim(),
    EmergencyContactPhone: document.getElementById('pf-ecphone').value.trim()
  };
  const idx = APP_STORE.personalFamily.findIndex(function (p) { return p.EmployeeID === empId; });
  if (idx !== -1) APP_STORE.personalFamily[idx] = Object.assign({}, APP_STORE.personalFamily[idx], data);
  else APP_STORE.personalFamily.push(data);
  closeModal();
  showToast('Đã lưu thông tin cá nhân (đang lưu ngầm).', 'success');
  openEmployee360(empId, 'personal');
  enqueueBackgroundSave({ action: 'SAVE_PERSONAL_FAMILY', payload: { data: data } });
}

function openSubRecordModal(subType, empId) {
  let body = '';
  if (subType === 'FAMILY_MEMBER') {
    body = '<div class="form-grid">' +
      '<div class="form-group"><label class="form-label">Họ và tên <span class="req">*</span></label><input id="sr-name" class="form-control"></div>' +
      '<div class="form-group"><label class="form-label">Mối quan hệ <span class="req">*</span></label><input id="sr-rel" class="form-control" placeholder="VD: Con, Vợ/Chồng, Bố/Mẹ"></div>' +
      '<div class="form-group"><label class="form-label">Ngày sinh</label><input type="date" id="sr-dob" class="form-control"></div>' +
      '<div class="form-group"><label class="form-label">Mã số thuế</label><input id="sr-tax" class="form-control"></div>' +
      '<div class="form-group col-span-2"><label><input type="checkbox" id="sr-dep"> Là người phụ thuộc giảm trừ gia cảnh</label></div></div>';
  } else {
    body = '<div class="form-grid">' +
      '<div class="form-group"><label class="form-label">Trình độ học vấn</label><input id="sr-lvl" class="form-control" placeholder="VD: Đại học, Thạc sĩ"></div>' +
      '<div class="form-group"><label class="form-label">Cơ sở đào tạo</label><input id="sr-inst" class="form-control"></div>' +
      '<div class="form-group"><label class="form-label">Chuyên ngành</label><input id="sr-major" class="form-control"></div>' +
      '<div class="form-group"><label class="form-label">Năm tốt nghiệp</label><input type="number" id="sr-year" class="form-control"></div>' +
      '<div class="form-group col-span-2"><label class="form-label">Tên chứng chỉ</label><input id="sr-cert" class="form-control"></div></div>';
  }
  openModal(subType === 'FAMILY_MEMBER' ? 'Thêm Thành viên Gia đình' : 'Thêm Học vấn / Chứng chỉ', body,
    '<button class="btn btn-secondary" onclick="closeModal()">Hủy</button><button class="btn btn-primary" onclick="saveSubRecord360(\'' + subType + '\',\'' + empId + '\')">Lưu</button>');
}
function saveSubRecord360(subType, empId) {
  const data = { EmployeeID: empId };
  if (subType === 'FAMILY_MEMBER') {
    data.FullName = document.getElementById('sr-name').value.trim();
    data.Relationship = document.getElementById('sr-rel').value.trim();
    data.DateOfBirth = document.getElementById('sr-dob').value;
    data.TaxCode = document.getElementById('sr-tax').value.trim();
    data.IsDependent = document.getElementById('sr-dep').checked;
    if (!data.FullName) return showToast('Vui lòng nhập họ tên.', 'error');
    const tempId = 'FAM-TEMP-' + Date.now();
    APP_STORE.familyMembers.push(Object.assign({ FamilyMemberID: tempId }, data));
  } else {
    data.EducationLevel = document.getElementById('sr-lvl').value.trim();
    data.Institution = document.getElementById('sr-inst').value.trim();
    data.Major = document.getElementById('sr-major').value.trim();
    data.GraduationYear = document.getElementById('sr-year').value;
    data.CertificateName = document.getElementById('sr-cert').value.trim();
    const tempId = 'EDU-TEMP-' + Date.now();
    APP_STORE.education.push(Object.assign({ EducationID: tempId }, data));
  }
  closeModal();
  showToast('Đã lưu (đang đồng bộ ngầm).', 'success');
  openEmployee360(empId, subType === 'FAMILY_MEMBER' ? 'family' : 'education');
  enqueueBackgroundSave({
    action: 'SAVE_EMPLOYEE_SUB_RECORD',
    payload: { subType: subType, data: data },
    onSuccess: function (saved) {
      if (subType === 'FAMILY_MEMBER') {
        APP_STORE.familyMembers = APP_STORE.familyMembers.filter(function (f) { return !String(f.FamilyMemberID).startsWith('FAM-TEMP-'); });
        APP_STORE.familyMembers.push(saved);
      } else {
        APP_STORE.education = APP_STORE.education.filter(function (e) { return !String(e.EducationID).startsWith('EDU-TEMP-'); });
        APP_STORE.education.push(saved);
      }
      if (APP_STATE.currentRoute === 'employee360') openEmployee360(empId, APP_STATE.active360Tab);
    }
  });
}
async function deleteSubRecord360(subType, id) {
  const ok = await showConfirmDialog('Xóa bản ghi', 'Bạn có chắc muốn xóa bản ghi này?', 'Xóa', true);
  if (!ok) return;
  if (subType === 'FAMILY_MEMBER') APP_STORE.familyMembers = APP_STORE.familyMembers.filter(function (f) { return f.FamilyMemberID !== id; });
  else APP_STORE.education = APP_STORE.education.filter(function (e) { return e.EducationID !== id; });
  openEmployee360(APP_STATE.active360EmpId, APP_STATE.active360Tab);
  enqueueBackgroundSave({ action: 'DELETE_EMPLOYEE_SUB_RECORD', payload: { subType: subType, id: id } });
}

/* ==================== UNIFIED 1-SHEET EXCEL TEMPLATE (EXCELJS) & SMART IMPORTER ==================== */
const UNIFIED_IMPORT_COLUMNS = [
  // Group 1: Cơ bản & Công việc
  { key: 'EmployeeCode', label: 'Mã nhân sự', group: '1. THÔNG TIN CƠ BẢN & CÔNG VIỆC', width: 16, note: 'Để trống để hệ thống tự sinh theo quy tắc 1YYMM001 (VD: 12612031). Nếu đã có mã cũ (VD: 12612030) có thể nhập vào để hệ thống tự đếm tiếp.', example: '' },
  { key: 'OldEmployeeCode', label: 'Mã nhân sự cũ', group: '1. THÔNG TIN CƠ BẢN & CÔNG VIỆC', width: 15, note: 'Mã tham chiếu hệ thống cũ (nếu có).', example: 'OLD-001' },
  { key: 'FullName', label: 'Họ và tên *', group: '1. THÔNG TIN CƠ BẢN & CÔNG VIỆC', width: 24, note: 'BẮT BUỘC. Nhập đầy đủ họ và tên tiếng Việt có dấu.', example: 'Nguyễn Minh Anh' },
  { key: 'PreferredName', label: 'Tên thường gọi', group: '1. THÔNG TIN CƠ BẢN & CÔNG VIỆC', width: 16, note: 'Tên gọi nội bộ (tùy chọn).', example: 'Minh Anh' },
  { key: 'Gender', label: 'Giới tính', group: '1. THÔNG TIN CƠ BẢN & CÔNG VIỆC', width: 12, note: 'Chọn: Nam / Nữ / Khác.', dropdown: ['Nam', 'Nữ', 'Khác'], example: 'Nữ' },
  { key: 'DateOfBirth', label: 'Ngày sinh', group: '1. THÔNG TIN CƠ BẢN & CÔNG VIỆC', width: 15, note: 'Định dạng yyyy-mm-dd (VD: 1996-08-15).', example: '1996-08-15' },
  { key: 'Nationality', label: 'Quốc tịch', group: '1. THÔNG TIN CƠ BẢN & CÔNG VIỆC', width: 14, note: 'Mặc định: Việt Nam.', example: 'Việt Nam' },
  { key: 'PersonalPhone', label: 'SĐT cá nhân', group: '1. THÔNG TIN CƠ BẢN & CÔNG VIỆC', width: 15, note: 'Nhập dạng chuỗi, giữ số 0 đầu (VD: 0901234567).', example: '0901234567' },
  { key: 'PersonalEmail', label: 'Email cá nhân', group: '1. THÔNG TIN CƠ BẢN & CÔNG VIỆC', width: 22, note: 'Email cá nhân hợp lệ.', example: 'minhanh@gmail.com' },
  { key: 'CompanyEmail', label: 'Email công ty', group: '1. THÔNG TIN CƠ BẢN & CÔNG VIỆC', width: 24, note: 'Email nội bộ công ty.', example: 'anh.nm@company.vn' },
  { key: 'CompanyID', label: 'Pháp nhân / Công ty', group: '1. THÔNG TIN CƠ BẢN & CÔNG VIỆC', width: 22, note: 'Nhập Mã viết tắt, Tên công ty hoặc Mã công ty (xem sheet DANH_MUC_THAM_KHAO).', example: '' },
  { key: 'LocationID', label: 'Cơ sở làm việc *', group: '1. THÔNG TIN CƠ BẢN & CÔNG VIỆC', width: 22, note: 'BẮT BUỘC. Nhập Mã cơ sở, Tên cơ sở hoặc ID cơ sở (xem sheet DANH_MUC_THAM_KHAO).', example: '' },
  { key: 'DepartmentID', label: 'Phòng ban / Bộ phận', group: '1. THÔNG TIN CƠ BẢN & CÔNG VIỆC', width: 22, note: 'Nhập Tên phòng ban hoặc Mã phòng ban (xem sheet DANH_MUC_THAM_KHAO).', example: '' },
  { key: 'JobTitle', label: 'Chức danh công việc', group: '1. THÔNG TIN CƠ BẢN & CÔNG VIỆC', width: 20, note: 'VD: Chuyên viên Nhân sự, Giáo viên...', example: 'Chuyên viên Tuyển dụng' },
  { key: 'JobPosition', label: 'Vị trí công việc', group: '1. THÔNG TIN CƠ BẢN & CÔNG VIỆC', width: 18, note: 'Tên vị trí theo khung năng lực.', example: 'Talent Acquisition' },
  { key: 'JobGrade', label: 'Ngạch/bậc', group: '1. THÔNG TIN CƠ BẢN & CÔNG VIỆC', width: 12, note: 'VD: G3, L2...', example: 'G3' },
  { key: 'DirectManagerID', label: 'Mã quản lý trực tiếp', group: '1. THÔNG TIN CƠ BẢN & CÔNG VIỆC', width: 18, note: 'Mã nhân viên quản lý (tùy chọn).', example: '' },
  { key: 'EmployeeType', label: 'Loại nhân viên', group: '1. THÔNG TIN CƠ BẢN & CÔNG VIỆC', width: 15, note: 'Full-time / Part-time / Contract / Intern / Collaborator.', dropdown: ['Full-time', 'Part-time', 'Contract', 'Intern', 'Collaborator'], example: 'Full-time' },
  { key: 'EmploymentCategory', label: 'Nhóm lao động', group: '1. THÔNG TIN CƠ BẢN & CÔNG VIỆC', width: 16, note: 'VD: Khối Văn phòng, Khối Vận hành...', example: 'Khối Văn phòng' },
  { key: 'RecruitmentSource', label: 'Nguồn tuyển dụng', group: '1. THÔNG TIN CƠ BẢN & CÔNG VIỆC', width: 16, note: 'VD: LinkedIn, TopCV, Referral...', example: 'LinkedIn' },
  { key: 'Recruiter', label: 'Người tuyển dụng', group: '1. THÔNG TIN CƠ BẢN & CÔNG VIỆC', width: 16, note: 'Tên HR phụ trách tuyển.', example: 'HR Team' },
  { key: 'HireDate', label: 'Ngày nhận việc *', group: '1. THÔNG TIN CƠ BẢN & CÔNG VIỆC', width: 16, note: 'BẮT BUỘC (dùng để sinh mã 1YYMMNNN). Định dạng yyyy-mm-dd (VD: 2026-12-01).', example: '2026-12-01' },
  { key: 'ProbationStartDate', label: 'Bắt đầu thử việc', group: '1. THÔNG TIN CƠ BẢN & CÔNG VIỆC', width: 16, note: 'Định dạng yyyy-mm-dd.', example: '2026-12-01' },
  { key: 'ProbationEndDate', label: 'Kết thúc thử việc', group: '1. THÔNG TIN CƠ BẢN & CÔNG VIỆC', width: 16, note: 'Định dạng yyyy-mm-dd.', example: '2027-01-31' },
  { key: 'OfficialDate', label: 'Ngày chính thức', group: '1. THÔNG TIN CƠ BẢN & CÔNG VIỆC', width: 16, note: 'Định dạng yyyy-mm-dd (nếu đã chính thức).', example: '' },
  { key: 'CurrentStatus', label: 'Trạng thái *', group: '1. THÔNG TIN CƠ BẢN & CÔNG VIỆC', width: 16, note: 'Onboarding / Probation / Active / Maternity Leave / Unpaid Leave / Resigned / Terminated.', dropdown: ['Onboarding', 'Probation', 'Active', 'Maternity Leave', 'Unpaid Leave', 'Resigned', 'Terminated'], example: 'Probation' },

  // Group 2: Cá nhân & Liên hệ khẩn cấp
  { key: 'CitizenID', label: 'Số CCCD/CMND', group: '2. CÁ NHÂN & LIÊN HỆ KHẨN CẤP', width: 17, note: '12 số CCCD (VD: 001196001234).', example: '001196001234' },
  { key: 'CitizenIDIssueDate', label: 'Ngày cấp CCCD', group: '2. CÁ NHÂN & LIÊN HỆ KHẨN CẤP', width: 15, note: 'Định dạng yyyy-mm-dd.', example: '2021-05-10' },
  { key: 'CitizenIDExpiryDate', label: 'Ngày hết hạn CCCD', group: '2. CÁ NHÂN & LIÊN HỆ KHẨN CẤP', width: 16, note: 'Định dạng yyyy-mm-dd.', example: '2036-08-15' },
  { key: 'CitizenIDIssuePlace', label: 'Nơi cấp CCCD', group: '2. CÁ NHÂN & LIÊN HỆ KHẨN CẤP', width: 24, note: 'VD: Cục CSQLHC về TTXH.', example: 'Cục CSQLHC về TTXH' },
  { key: 'PermanentAddress', label: 'Địa chỉ thường trú', group: '2. CÁ NHÂN & LIÊN HỆ KHẨN CẤP', width: 28, note: 'Địa chỉ theo hộ khẩu / VNeID.', example: '120 Cầu Giấy, Hà Nội' },
  { key: 'CurrentAddress', label: 'Địa chỉ hiện tại', group: '2. CÁ NHÂN & LIÊN HỆ KHẨN CẤP', width: 28, note: 'Nơi ở hiện tại.', example: '120 Cầu Giấy, Hà Nội' },
  { key: 'Province', label: 'Tỉnh/Thành phố', group: '2. CÁ NHÂN & LIÊN HỆ KHẨN CẤP', width: 16, note: 'VD: Hà Nội, TP.HCM...', example: 'Hà Nội' },
  { key: 'MaritalStatus', label: 'Tình trạng hôn nhân', group: '2. CÁ NHÂN & LIÊN HỆ KHẨN CẤP', width: 16, note: 'Độc thân / Đã kết hôn / Ly hôn / Khác.', dropdown: ['Độc thân', 'Đã kết hôn', 'Ly hôn', 'Khác'], example: 'Độc thân' },
  { key: 'EmergencyContactName', label: 'Người liên hệ khẩn cấp', group: '2. CÁ NHÂN & LIÊN HỆ KHẨN CẤP', width: 22, note: 'Họ tên người thân liên hệ khi khẩn cấp.', example: 'Nguyễn Văn Hùng' },
  { key: 'EmergencyContactRelationship', label: 'Quan hệ khẩn cấp', group: '2. CÁ NHÂN & LIÊN HỆ KHẨN CẤP', width: 16, note: 'Bố / Mẹ / Vợ / Chồng...', example: 'Bố' },
  { key: 'EmergencyContactPhone', label: 'SĐT khẩn cấp', group: '2. CÁ NHÂN & LIÊN HỆ KHẨN CẤP', width: 16, note: 'Số điện thoại người liên hệ khẩn cấp.', example: '0912345678' },

  // Group 3: Gia đình / Người phụ thuộc
  { key: 'FamilyFullName', label: 'Họ tên người thân/PT', group: '3. GIA ĐÌNH / NGƯỜI PHỤ THUỘC', width: 22, note: 'Tên thành viên gia đình hoặc người phụ thuộc (nếu có).', example: 'Nguyễn Gia Bảo' },
  { key: 'FamilyRelationship', label: 'Quan hệ gia đình', group: '3. GIA ĐÌNH / NGƯỜI PHỤ THUỘC', width: 16, note: 'Con / Vợ / Chồng / Bố / Mẹ.', example: 'Con' },
  { key: 'FamilyDateOfBirth', label: 'Ngày sinh người thân', group: '3. GIA ĐÌNH / NGƯỜI PHỤ THUỘC', width: 16, note: 'Định dạng yyyy-mm-dd.', example: '2022-03-10' },
  { key: 'FamilyOccupation', label: 'Nghề nghiệp người thân', group: '3. GIA ĐÌNH / NGƯỜI PHỤ THUỘC', width: 18, note: 'Nghề nghiệp (tùy chọn).', example: 'Học sinh' },
  { key: 'FamilyIsDependent', label: 'Là người phụ thuộc', group: '3. GIA ĐÌNH / NGƯỜI PHỤ THUỘC', width: 16, note: 'Nhập TRUE hoặc FALSE.', dropdown: ['TRUE', 'FALSE'], example: 'TRUE' },
  { key: 'FamilyTaxCode', label: 'MST người phụ thuộc', group: '3. GIA ĐÌNH / NGƯỜI PHỤ THUỘC', width: 18, note: 'Mã số thuế người phụ thuộc (nếu có).', example: '' },

  // Group 4: Học vấn & Chứng chỉ
  { key: 'EducationLevel', label: 'Trình độ học vấn', group: '4. HỌC VẤN & CHỨNG CHỈ', width: 16, note: 'THPT / Cao đẳng / Đại học / Thạc sĩ / Tiến sĩ.', example: 'Đại học' },
  { key: 'Institution', label: 'Cơ sở đào tạo', group: '4. HỌC VẤN & CHỨNG CHỈ', width: 24, note: 'Tên trường Đại học / Cao đẳng.', example: 'ĐH Kinh tế Quốc dân' },
  { key: 'Major', label: 'Chuyên ngành', group: '4. HỌC VẤN & CHỨNG CHỈ', width: 20, note: 'Chuyên ngành đào tạo.', example: 'Quản trị Nhân lực' },
  { key: 'GraduationYear', label: 'Năm tốt nghiệp', group: '4. HỌC VẤN & CHỨNG CHỈ', width: 14, note: 'Nhập số năm (VD: 2018).', example: '2018' },
  { key: 'DegreeType', label: 'Loại văn bằng', group: '4. HỌC VẤN & CHỨNG CHỈ', width: 16, note: 'Cử nhân / Kỹ sư / Thạc sĩ...', example: 'Cử nhân' },
  { key: 'CertificateName', label: 'Tên chứng chỉ', group: '4. HỌC VẤN & CHỨNG CHỈ', width: 22, note: 'Chứng chỉ chuyên môn (VD: IELTS 7.5, SHRM).', example: 'IELTS 7.0' },
  { key: 'IssuingOrganization', label: 'Đơn vị cấp chứng chỉ', group: '4. HỌC VẤN & CHỨNG CHỈ', width: 20, note: 'Tổ chức cấp chứng chỉ.', example: 'British Council' },
  { key: 'CertificateIssueDate', label: 'Ngày cấp chứng chỉ', group: '4. HỌC VẤN & CHỨNG CHỈ', width: 16, note: 'Định dạng yyyy-mm-dd.', example: '2024-06-01' },

  // Group 5: Lương & Phúc lợi C&B
  { key: 'SalaryType', label: 'Loại lương', group: '5. LƯƠNG & PHÚC LỢI (C&B)', width: 14, note: 'Monthly / Hourly / Project / Commission.', dropdown: ['Monthly', 'Hourly', 'Project', 'Commission'], example: 'Monthly' },
  { key: 'GrossNetType', label: 'Hình thức Gross/Net', group: '5. LƯƠNG & PHÚC LỢI (C&B)', width: 16, note: 'Gross hoặc Net.', dropdown: ['Gross', 'Net'], example: 'Gross' },
  { key: 'BasicSalary', label: 'Lương cơ bản', group: '5. LƯƠNG & PHÚC LỢI (C&B)', width: 16, note: 'Số tiền VND không dấu phân cách (VD: 15000000).', example: 15000000 },
  { key: 'PositionSalary', label: 'Lương chức danh', group: '5. LƯƠNG & PHÚC LỢI (C&B)', width: 16, note: 'Số tiền VND (VD: 3000000).', example: 3000000 },
  { key: 'ResponsibilityAllowance', label: 'PC Trách nhiệm', group: '5. LƯƠNG & PHÚC LỢI (C&B)', width: 15, note: 'Số tiền VND.', example: 1000000 },
  { key: 'MealAllowance', label: 'PC Ăn trưa', group: '5. LƯƠNG & PHÚC LỢI (C&B)', width: 14, note: 'Số tiền VND.', example: 730000 },
  { key: 'PhoneAllowance', label: 'PC Điện thoại', group: '5. LƯƠNG & PHÚC LỢI (C&B)', width: 14, note: 'Số tiền VND.', example: 300000 },
  { key: 'TransportAllowance', label: 'PC Đi lại', group: '5. LƯƠNG & PHÚC LỢI (C&B)', width: 14, note: 'Số tiền VND.', example: 500000 },
  { key: 'OtherAllowance', label: 'PC Khác', group: '5. LƯƠNG & PHÚC LỢI (C&B)', width: 14, note: 'Số tiền VND.', example: 0 },
  { key: 'SocialInsuranceSalary', label: 'Mức lương BHXH', group: '5. LƯƠNG & PHÚC LỢI (C&B)', width: 16, note: 'Mức đóng BHXH (VND).', example: 15000000 },
  { key: 'HealthInsuranceSalary', label: 'Mức lương BHYT', group: '5. LƯƠNG & PHÚC LỢI (C&B)', width: 16, note: 'Mức đóng BHYT (VND).', example: 15000000 },
  { key: 'UnemploymentInsuranceSalary', label: 'Mức lương BHTN', group: '5. LƯƠNG & PHÚC LỢI (C&B)', width: 16, note: 'Mức đóng BHTN (VND).', example: 15000000 },
  { key: 'PersonalTaxCode', label: 'MST cá nhân', group: '5. LƯƠNG & PHÚC LỢI (C&B)', width: 16, note: 'Mã số thuế TNCN.', example: '8391029381' },
  { key: 'BankName', label: 'Tên ngân hàng', group: '5. LƯƠNG & PHÚC LỢI (C&B)', width: 20, note: 'VD: Vietcombank, Techcombank...', example: 'Techcombank' },
  { key: 'BankAccount', label: 'Số tài khoản NH', group: '5. LƯƠNG & PHÚC LỢI (C&B)', width: 18, note: 'Nhập dạng chuỗi.', example: '19033456789012' },
  { key: 'AccountHolder', label: 'Chủ tài khoản', group: '5. LƯƠNG & PHÚC LỢI (C&B)', width: 22, note: 'Tên chủ tài khoản in hoa không dấu.', example: 'NGUYEN MINH ANH' }
];

async function downloadUnifiedEmployeeExcelTemplate() {
  if (!window.ExcelJS) {
    return showToast('Thư viện ExcelJS đang tải, vui lòng thử lại sau giây lát.', 'warning');
  }
  showLoading('Đang tạo file Excel mẫu chuẩn (định dạng đẹp & ghi chú)...');
  try {
    const wb = new ExcelJS.Workbook();
    wb.creator = 'HRIS Multi-Location Enterprise';
    wb.created = new Date();

    const ws = wb.addWorksheet('NHAP_NHAN_SU_FULL', {
      views: [{ state: 'frozen', xSplit: 3, ySplit: 3 }]
    });

    const groupColors = {
      '1. THÔNG TIN CƠ BẢN & CÔNG VIỆC': 'FF2D5A43',
      '2. CÁ NHÂN & LIÊN HỆ KHẨN CẤP': 'FF2C5282',
      '3. GIA ĐÌNH / NGƯỜI PHỤ THUỘC': 'FF8C5A1E',
      '4. HỌC VẤN & CHỨNG CHỈ': 'FF553C7B',
      '5. LƯƠNG & PHÚC LỢI (C&B)': 'FF1F5F61'
    };

    // Row 1: Group Banners, Row 2: Column Headers, Row 3: Ghi chú hướng dẫn, Row 4: Sample Row
    const row1 = ws.getRow(1);
    const row2 = ws.getRow(2);
    const row3 = ws.getRow(3);
    const row4 = ws.getRow(4);

    row1.height = 28;
    row2.height = 30;
    row3.height = 46;
    row4.height = 24;

    const firstComp = (APP_STATE.config.companies || [])[0];
    const firstLoc = (APP_STATE.session.scope.allowedLocations || [])[0];
    const firstDept = (APP_STATE.config.departments || [])[0];

    let curGroup = '';
    let groupStartCol = 1;

    UNIFIED_IMPORT_COLUMNS.forEach(function (col, idx) {
      const colIdx = idx + 1;
      ws.getColumn(colIdx).width = col.width || 18;

      if (col.group !== curGroup) {
        if (curGroup && colIdx - 1 >= groupStartCol) {
          ws.mergeCells(1, groupStartCol, 1, colIdx - 1);
        }
        curGroup = col.group;
        groupStartCol = colIdx;
      }

      const c1 = row1.getCell(colIdx);
      c1.value = col.group;
      c1.font = { name: 'Be Vietnam Pro', size: 10, bold: true, color: { argb: 'FFFFFFFF' } };
      c1.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: groupColors[col.group] || 'FF1E2421' } };
      c1.alignment = { vertical: 'middle', horizontal: 'center' };

      const c2 = row2.getCell(colIdx);
      c2.value = col.label;
      c2.font = { name: 'Be Vietnam Pro', size: 10, bold: true, color: { argb: 'FFFFFFFF' } };
      c2.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E2421' } };
      c2.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
      c2.border = { top: { style: 'thin', color: { argb: 'FFCBD5E1' } }, left: { style: 'thin', color: { argb: 'FF475569' } }, right: { style: 'thin', color: { argb: 'FF475569' } }, bottom: { style: 'medium', color: { argb: 'FF94A3B8' } } };
      c2.note = { texts: [{ font: { size: 9, bold: true }, text: col.label + '\n' }, { font: { size: 9 }, text: col.note }] };

      const c3 = row3.getCell(colIdx);
      c3.value = 'Ghi chú: ' + col.note;
      c3.font = { name: 'Be Vietnam Pro', size: 8, italic: true, color: { argb: 'FF334155' } };
      c3.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F2' } };
      c3.alignment = { vertical: 'middle', horizontal: 'left', wrapText: true };
      c3.border = { left: { style: 'thin', color: { argb: 'FFD1D5DB' } }, right: { style: 'thin', color: { argb: 'FFD1D5DB' } }, bottom: { style: 'thin', color: { argb: 'FF94A3B8' } } };

      let exVal = col.example;
      if (col.key === 'CompanyID') exVal = firstComp ? (firstComp.CompanyCode || firstComp.CompanyID) : 'COMP01';
      if (col.key === 'LocationID') exVal = firstLoc ? (firstLoc.LocationCode || firstLoc.LocationID) : 'LOC01';
      if (col.key === 'DepartmentID') exVal = firstDept ? firstDept.DepartmentName : 'Phòng Nhân sự';

      const c4 = row4.getCell(colIdx);
      c4.value = exVal;
      c4.font = { name: 'Be Vietnam Pro', size: 9, color: { argb: 'FF1E293B' } };
      c4.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFFBEB' } };
      c4.alignment = { vertical: 'middle', horizontal: typeof exVal === 'number' ? 'right' : 'left' };
      c4.border = { top: { style: 'thin', color: { argb: 'FFE2E8F0' } }, left: { style: 'thin', color: { argb: 'FFE2E8F0' } }, right: { style: 'thin', color: { argb: 'FFE2E8F0' } }, bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } } };

      // Data Validation dropdowns for rows 4..100
      if (col.dropdown && col.dropdown.length) {
        const listStr = '"' + col.dropdown.join(',') + '"';
        for (let r = 4; r <= 100; r++) {
          ws.getRow(r).getCell(colIdx).dataValidation = {
            type: 'list',
            allowBlank: true,
            formulae: [listStr]
          };
        }
      }
    });
    if (UNIFIED_IMPORT_COLUMNS.length >= groupStartCol) {
      ws.mergeCells(1, groupStartCol, 1, UNIFIED_IMPORT_COLUMNS.length);
    }

    // Sheet 2: Danh mục tham khảo (Companies, Locations, Departments)
    const wsRef = wb.addWorksheet('DANH_MUC_THAM_KHAO');
    wsRef.getColumn(1).width = 16;
    wsRef.getColumn(2).width = 28;
    wsRef.getColumn(3).width = 18;
    wsRef.getColumn(4).width = 28;
    wsRef.getColumn(5).width = 18;
    wsRef.getColumn(6).width = 28;

    const refHeader = wsRef.getRow(1);
    refHeader.values = ['Mã Công ty', 'Tên Công ty', 'Mã Cơ sở', 'Tên Cơ sở', 'Mã Phòng ban', 'Tên Phòng ban'];
    refHeader.height = 26;
    refHeader.eachCell(function (cell) {
      cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 10 };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF2D5A43' } };
      cell.alignment = { vertical: 'middle', horizontal: 'left' };
    });

    const comps = APP_STATE.config.companies || [];
    const locs = APP_STATE.session.scope.allowedLocations || [];
    const depts = APP_STATE.config.departments || [];
    const maxLen = Math.max(comps.length, locs.length, depts.length, 1);
    for (let i = 0; i < maxLen; i++) {
      wsRef.getRow(i + 2).values = [
        comps[i] ? (comps[i].CompanyCode || comps[i].CompanyID) : '',
        comps[i] ? comps[i].CompanyName : '',
        locs[i] ? (locs[i].LocationCode || locs[i].LocationID) : '',
        locs[i] ? locs[i].LocationName : '',
        depts[i] ? depts[i].DepartmentID : '',
        depts[i] ? depts[i].DepartmentName : ''
      ];
    }

    const buf = await wb.xlsx.writeBuffer();
    const blob = new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    triggerDownloadBlob(blob, 'HRIS_Mau_Nhap_Nhan_Su_Full.xlsx');
    showToast('Đã tải xuống file Excel mẫu chuẩn!', 'success');
  } catch (e) {
    showToast('Lỗi tạo file Excel mẫu: ' + e.message, 'error');
  } finally {
    hideLoading();
  }
}

function openImportModal(targetType) {
  const isFullEmp = targetType === 'EMPLOYEE_FULL' || targetType === 'EMPLOYEE_MASTER';
  const body =
    '<div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:14px;padding:12px 14px;background:var(--bg-surface-alt);border-radius:14px;">' +
      '<div style="font-size:13px;color:var(--text-secondary);">' +
        (isFullEmp ? 'Sử dụng file mẫu 1-sheet duy nhất để nhập đồng thời: <strong>Nhân sự + Cá nhân + Gia đình + Học vấn + Lương</strong>.' : 'Tải lên tệp Excel (.xlsx) hoặc CSV đúng cấu trúc.') +
      '</div>' +
      (isFullEmp ? '<button type="button" class="btn btn-sage btn-sm" onclick="downloadUnifiedEmployeeExcelTemplate()"><i data-lucide="file-spreadsheet" width="14" height="14"></i> Tải file mẫu Excel (.xlsx)</button>' : '') +
    '</div>' +
    '<div class="form-group"><label class="form-label">Chọn tệp Excel / CSV đã nhập liệu</label><input type="file" id="import-file-input" class="form-control" accept=".xlsx,.xls,.csv"></div>' +
    '<div id="import-preview-area"></div>';
  const footer = '<button class="btn btn-secondary" onclick="closeModal()">Đóng</button>' +
    '<button class="btn btn-secondary" onclick="runImportPreview(\'' + targetType + '\')">1. Kiểm tra dữ liệu</button>' +
    '<button class="btn btn-primary" id="btn-commit-import" disabled onclick="commitImportData(\'' + targetType + '\')">2. Xác nhận Import</button>';
  openModal('Import Dữ liệu (' + (isFullEmp ? 'Hồ sơ Nhân sự Full 1-Sheet' : targetType) + ')', body, footer, 'lg');
  window._parsedImportRows = null;
}

function normalizeExcelCellValue(val) {
  if (val === null || val === undefined) return '';
  if (val instanceof Date) return formatDateLocal(val);
  if (typeof val === 'number' && val > 25000 && val < 70000 && window.XLSX && XLSX.SSF) {
    // Only convert if it looks like an Excel serial date? Wait: salaries are > 1,000,000 so safe!
    return val;
  }
  return val;
}

function parseUnifiedExcelRows(ws) {
  const aoa = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '', raw: false });
  if (!aoa || aoa.length === 0) return [];

  // Map Vietnamese header labels (trimmed, without *) -> canonical key
  const labelToKey = {};
  UNIFIED_IMPORT_COLUMNS.forEach(function (c) {
    labelToKey[c.label.replace(/\s*\*\s*$/, '').trim().toLowerCase()] = c.key;
    labelToKey[c.label.trim().toLowerCase()] = c.key;
    labelToKey[c.key.toLowerCase()] = c.key;
  });

  // Detect header row (row 1 or row 2 in template)
  let headerRowIdx = -1;
  for (let r = 0; r < Math.min(5, aoa.length); r++) {
    const row = aoa[r] || [];
    const hits = row.filter(function (cell) {
      const s = String(cell || '').trim().toLowerCase();
      return s && labelToKey[s];
    }).length;
    if (hits >= 3) {
      headerRowIdx = r;
      break;
    }
  }
  if (headerRowIdx === -1) {
    return XLSX.utils.sheet_to_json(ws, { defval: '', raw: false });
  }

  const headerRow = aoa[headerRowIdx];
  const colKeys = headerRow.map(function (cell) {
    const s = String(cell || '').trim().toLowerCase();
    return labelToKey[s] || String(cell || '').trim();
  });

  const parsed = [];
  for (let r = headerRowIdx + 1; r < aoa.length; r++) {
    const row = aoa[r] || [];
    // Skip instruction note row
    const firstNonEmpty = row.find(function (c) { return String(c || '').trim() !== ''; });
    if (!firstNonEmpty) continue;
    if (String(firstNonEmpty).trim().indexOf('Ghi chú:') === 0) continue;

    const obj = {};
    let hasData = false;
    colKeys.forEach(function (k, cIdx) {
      if (!k) return;
      const v = row[cIdx] !== undefined && row[cIdx] !== null ? String(row[cIdx]).trim() : '';
      if (v !== '') hasData = true;
      obj[k] = v;
    });
    if (hasData) parsed.push(obj);
  }
  return parsed;
}

async function runImportPreview(targetType) {
  const fileInput = document.getElementById('import-file-input');
  const file = fileInput && fileInput.files && fileInput.files[0];
  if (!file) return showToast('Vui lòng chọn tệp để kiểm tra.', 'error');
  try {
    const buf = await file.arrayBuffer();
    const wb = XLSX.read(buf, { type: 'array', cellDates: true });
    const targetSheetName = wb.SheetNames.indexOf('NHAP_NHAN_SU_FULL') !== -1 ? 'NHAP_NHAN_SU_FULL' : wb.SheetNames[0];
    const ws = wb.Sheets[targetSheetName];
    const rawRows = (targetType === 'EMPLOYEE_FULL' || targetType === 'EMPLOYEE_MASTER')
      ? parseUnifiedExcelRows(ws)
      : XLSX.utils.sheet_to_json(ws, { defval: '', raw: false });

    if (!rawRows.length) return showToast('Tệp không có dòng dữ liệu nào hợp lệ.', 'error');

    const preview = await callApi('IMPORT_PREVIEW', { targetType: targetType, rows: rawRows }, { loadingText: 'Đang kiểm tra từng dòng...' });
    window._parsedImportRows = rawRows;
    document.getElementById('btn-commit-import').disabled = preview.validCount === 0;

    let html = '<div style="margin:12px 0;display:flex;gap:12px;flex-wrap:wrap;">' +
      '<span class="badge badge-success">Hợp lệ: ' + preview.validCount + '</span>' +
      '<span class="badge badge-danger">Lỗi: ' + preview.errorCount + '</span></div>' +
      '<div class="table-wrap" style="max-height:280px;"><table class="data-table"><thead><tr><th>Dòng</th><th>Mã NS dự kiến</th><th>Họ tên</th><th>Trạng thái</th><th>Chi tiết lỗi</th></tr></thead><tbody>';
    preview.rows.slice(0, 100).forEach(function (r) {
      html += '<tr><td>#' + r.rowNumber + '</td><td><strong>' + escapeHtml(r.data.EmployeeCode || '—') + '</strong></td><td>' + escapeHtml(r.data.FullName || r.data.EmployeeID || '—') + '</td>' +
        '<td>' + (r.valid ? '<span class="badge badge-success">Hợp lệ</span>' : '<span class="badge badge-danger">Lỗi</span>') + '</td>' +
        '<td style="color:var(--danger-text);font-size:12px;">' + escapeHtml((r.errors || []).join('; ')) + '</td></tr>';
    });
    html += '</tbody></table></div>';
    document.getElementById('import-preview-area').innerHTML = html;
  } catch (e) { showToast(e.message, 'error'); }
}

async function commitImportData(targetType) {
  if (!window._parsedImportRows) return;
  try {
    const res = await callApi('IMPORT_COMMIT', { targetType: targetType, rows: window._parsedImportRows }, { loadingText: 'Đang ghi đồng bộ đa bảng vào Google Sheets...' });
    closeModal();
    showToast('Đã import thành công ' + res.importedCount + ' bản ghi!', 'success');
    await forceSyncBundle(true);
  } catch (e) { showToast(e.message, 'error'); }
}

/* ============================================================================
 * 8. GENERIC SCOPED ENTITY CRUD ENGINE (0ms LOCAL QUERY + OPTIMISTIC BG SAVE)
 * ============================================================================ */
const ENTITY_DEFS = {
  movements: {
    title: 'Biến động Nhân sự hàng tháng', module: 'MOVEMENTS', storeKey: 'movements',
    listAction: 'LIST_MOVEMENTS', saveAction: 'SAVE_MOVEMENT', deleteAction: 'DELETE_MOVEMENT', exportType: 'MOVEMENTS',
    idKey: 'MovementID',
    columns: [
      { key: 'MovementID', label: 'Mã' }, { key: 'EmployeeName', label: 'Nhân viên' },
      { key: 'LocationID', label: 'Cơ sở', fmt: getLocationName }, { key: 'MovementType', label: 'Loại biến động' },
      { key: 'EffectiveDate', label: 'Hiệu lực' }, { key: 'ApprovalStatus', label: 'Phê duyệt', fmt: getStatusBadge },
      { key: 'ProcessingStatus', label: 'Xử lý', fmt: getStatusBadge }
    ],
    fields: [
      { key: 'EmployeeID', label: 'Nhân viên', type: 'employee', required: true },
      { key: 'MovementType', label: 'Loại biến động', type: 'select', required: true, options: ['New Hire', 'Probation', 'Official', 'Salary Adjustment', 'Promotion', 'Transfer', 'Department Change', 'Location Transfer', 'Position Change', 'Manager Change', 'Maternity Leave', 'Return From Maternity', 'Unpaid Leave', 'Resignation', 'Termination', 'Personal Information Change', 'Other'] },
      { key: 'MovementDate', label: 'Ngày biến động', type: 'date' },
      { key: 'EffectiveDate', label: 'Ngày hiệu lực', type: 'date', required: true },
      { key: 'PreviousValue', label: 'Giá trị trước', type: 'text' },
      { key: 'NewValue', label: 'Giá trị mới', type: 'text' },
      { key: 'Reason', label: 'Lý do', type: 'text', span: 2 },
      { key: 'ResponsiblePerson', label: 'Người phụ trách', type: 'text' },
      { key: 'Notes', label: 'Ghi chú', type: 'text' }
    ]
  },
  onboarding: {
    title: 'Quản lý Onboarding', module: 'ONBOARDING', storeKey: 'onboarding',
    listAction: 'LIST_ONBOARDING', saveAction: 'SAVE_ONBOARDING', deleteAction: 'DELETE_ONBOARDING', exportType: 'ONBOARDING',
    idKey: 'OnboardingID',
    columns: [
      { key: 'OnboardingID', label: 'Mã' }, { key: 'EmployeeName', label: 'Nhân viên' },
      { key: 'LocationID', label: 'Cơ sở', fmt: getLocationName }, { key: 'ExpectedStartDate', label: 'Dự kiến' },
      { key: 'ActualStartDate', label: 'Thực tế' }, { key: 'CompletionRate', label: 'Tiến độ', fmt: function (v) { return (v || 0) + '%'; } },
      { key: 'OnboardingStatus', label: 'Trạng thái', fmt: getStatusBadge }
    ],
    fields: [
      { key: 'EmployeeID', label: 'Nhân viên', type: 'employee', required: true },
      { key: 'ExpectedStartDate', label: 'Ngày dự kiến bắt đầu', type: 'date', required: true },
      { key: 'ActualStartDate', label: 'Ngày bắt đầu thực tế', type: 'date' },
      { key: 'HRResponsible', label: 'Nhân sự phụ trách', type: 'text' },
      { key: 'DirectManager', label: 'Quản lý trực tiếp', type: 'text' },
      { key: 'Buddy', label: 'Người hướng dẫn', type: 'text' },
      { key: 'DocumentStatus', label: 'Tài liệu', type: 'select', options: ['Not Started', 'In Progress', 'Completed'] },
      { key: 'ContractStatus', label: 'Hợp đồng', type: 'select', options: ['Not Started', 'In Progress', 'Completed'] },
      { key: 'EmailStatus', label: 'Email công ty', type: 'select', options: ['Not Started', 'In Progress', 'Completed'] },
      { key: 'EquipmentStatus', label: 'Trang thiết bị', type: 'select', options: ['Not Started', 'In Progress', 'Completed'] },
      { key: 'TrainingStatus', label: 'Đào tạo', type: 'select', options: ['Not Started', 'In Progress', 'Completed'] },
      { key: 'OrientationStatus', label: 'Hội nhập', type: 'select', options: ['Not Started', 'In Progress', 'Completed'] },
      { key: 'Day7Review', label: 'Đánh giá ngày 7', type: 'text' },
      { key: 'Day30Review', label: 'Đánh giá ngày 30', type: 'text' },
      { key: 'Day60Review', label: 'Đánh giá ngày 60', type: 'text' },
      { key: 'Day90Review', label: 'Đánh giá ngày 90', type: 'text' },
      { key: 'OnboardingStatus', label: 'Trạng thái Onboarding', type: 'select', options: ['Planned', 'In Progress', 'Completed', 'Cancelled'] },
      { key: 'PendingItems', label: 'Hạng mục tồn đọng', type: 'text' }
    ]
  },
  contracts: {
    title: 'Hợp đồng Lao động', module: 'CONTRACTS', storeKey: 'contracts',
    listAction: 'LIST_CONTRACTS', saveAction: 'SAVE_CONTRACT', deleteAction: 'DELETE_CONTRACT', exportType: 'CONTRACTS',
    idKey: 'ContractID',
    columns: [
      { key: 'ContractNumber', label: 'Số HĐ' }, { key: 'EmployeeName', label: 'Nhân viên' },
      { key: 'LocationID', label: 'Cơ sở', fmt: getLocationName }, { key: 'ContractType', label: 'Loại HĐ' },
      { key: 'StartDate', label: 'Bắt đầu' }, { key: 'EndDate', label: 'Kết thúc' },
      { key: 'ContractStatus', label: 'Trạng thái', fmt: getStatusBadge }
    ],
    fields: [
      { key: 'EmployeeID', label: 'Nhân viên', type: 'employee', required: true },
      { key: 'ContractNumber', label: 'Số hợp đồng', type: 'text' },
      { key: 'ContractType', label: 'Loại hợp đồng', type: 'select', required: true, options: ['Probation Contract', 'Fixed-term 1 Year', 'Fixed-term 2 Years', 'Fixed-term 3 Years', 'Indefinite-term', 'Service Contract', 'Addendum', 'Other'] },
      { key: 'SigningDate', label: 'Ngày ký', type: 'date' },
      { key: 'StartDate', label: 'Ngày bắt đầu', type: 'date', required: true },
      { key: 'EndDate', label: 'Ngày kết thúc', type: 'date' },
      { key: 'JobTitle', label: 'Chức danh công việc', type: 'text' },
      { key: 'WorkLocation', label: 'Địa điểm làm việc', type: 'text' },
      { key: 'Salary', label: 'Mức lương', type: 'number' },
      { key: 'Allowance', label: 'Phụ cấp', type: 'number' },
      { key: 'InsuranceSalary', label: 'Lương đóng BH', type: 'number' },
      { key: 'Signatory', label: 'Người ký', type: 'text' },
      { key: 'ContractStatus', label: 'Trạng thái HĐ', type: 'select', options: ['Draft', 'Active', 'Expiring Soon', 'Expired', 'Renewed', 'Terminated'] },
      { key: 'RenewalStatus', label: 'Trạng thái gia hạn', type: 'select', options: ['Not Due', 'Pending Review', 'Approved', 'Not Renewing', 'Renewed'] },
      { key: 'Notes', label: 'Ghi chú', type: 'text', span: 2 }
    ]
  },
  leave: {
    title: 'Nghỉ chế độ & Thai sản (Không chấm công)', module: 'LEAVE', storeKey: 'leaves',
    listAction: 'LIST_LEAVES', saveAction: 'SAVE_LEAVE', deleteAction: 'DELETE_LEAVE', exportType: 'LEAVE',
    idKey: 'LeaveID',
    columns: [
      { key: 'LeaveID', label: 'Mã' }, { key: 'EmployeeName', label: 'Nhân viên' },
      { key: 'LocationID', label: 'Cơ sở', fmt: getLocationName }, { key: 'LeaveType', label: 'Loại nghỉ' },
      { key: 'StartDate', label: 'Từ ngày' }, { key: 'EndDate', label: 'Đến ngày' },
      { key: 'TotalDays', label: 'Số ngày' }, { key: 'ApprovalStatus', label: 'Phê duyệt', fmt: getStatusBadge }
    ],
    fields: [
      { key: 'EmployeeID', label: 'Nhân viên', type: 'employee', required: true },
      { key: 'LeaveType', label: 'Loại nghỉ chế độ', type: 'select', required: true, options: ['Annual Leave', 'Unpaid Leave', 'Maternity Leave', 'Paternity Leave', 'Sick Leave', 'Marriage Leave', 'Bereavement Leave', 'Other Benefit Leave'] },
      { key: 'StartDate', label: 'Ngày bắt đầu', type: 'date', required: true },
      { key: 'EndDate', label: 'Ngày kết thúc', type: 'date' },
      { key: 'TotalDays', label: 'Tổng số ngày', type: 'number' },
      { key: 'MaternityExpectedDate', label: 'Ngày dự sinh', type: 'date' },
      { key: 'MaternityStartDate', label: 'Ngày bắt đầu thai sản', type: 'date' },
      { key: 'ExpectedReturnDate', label: 'Ngày dự kiến quay lại', type: 'date' },
      { key: 'ActualReturnDate', label: 'Ngày quay lại thực tế', type: 'date' },
      { key: 'HandoverPerson', label: 'Người nhận bàn giao', type: 'text' },
      { key: 'SocialInsuranceStatus', label: 'Trạng thái BHXH', type: 'select', options: ['Not Applicable', 'Pending', 'Submitted', 'Settled'] },
      { key: 'Notes', label: 'Ghi chú', type: 'text' }
    ]
  },
  documents: {
    title: 'Danh mục Tài liệu Hồ sơ', module: 'DOCUMENTS', storeKey: 'documents',
    listAction: 'LIST_DOCUMENTS', saveAction: 'SAVE_DOCUMENT', deleteAction: 'DELETE_DOCUMENT',
    idKey: 'DocumentID',
    columns: [
      { key: 'DocumentID', label: 'Mã' }, { key: 'EmployeeName', label: 'Nhân viên' },
      { key: 'DocumentType', label: 'Loại TL' }, { key: 'DocumentName', label: 'Tên tài liệu' },
      { key: 'ReceivedDate', label: 'Ngày nhận' }, { key: 'ExpiryDate', label: 'Hết hạn' },
      { key: 'DocumentStatus', label: 'Trạng thái', fmt: getStatusBadge }
    ],
    fields: [
      { key: 'EmployeeID', label: 'Nhân viên', type: 'employee', required: true },
      { key: 'DocumentType', label: 'Loại tài liệu', type: 'text', required: true },
      { key: 'DocumentName', label: 'Tên tài liệu', type: 'text', required: true },
      { key: 'IsRequired', label: 'Bắt buộc', type: 'checkbox' },
      { key: 'ReceivedDate', label: 'Ngày tiếp nhận', type: 'date' },
      { key: 'IssueDate', label: 'Ngày cấp', type: 'date' },
      { key: 'ExpiryDate', label: 'Ngày hết hạn', type: 'date' },
      { key: 'DocumentStatus', label: 'Trạng thái tài liệu', type: 'select', options: ['Missing', 'Submitted', 'Verified', 'Expired', 'Waived'] },
      { key: 'StorageType', label: 'Hình thức lưu trữ', type: 'select', options: ['Hard Copy', 'Soft Copy', 'Both'] },
      { key: 'FileURL', label: 'URL tệp đính kèm', type: 'text' },
      { key: 'Notes', label: 'Ghi chú', type: 'text', span: 2 }
    ]
  },
  offboarding: {
    title: 'Quản lý Offboarding', module: 'OFFBOARDING', storeKey: 'offboarding',
    listAction: 'LIST_OFFBOARDING', saveAction: 'SAVE_OFFBOARDING', deleteAction: 'DELETE_OFFBOARDING', exportType: 'OFFBOARDING',
    idKey: 'OffboardingID',
    columns: [
      { key: 'OffboardingID', label: 'Mã' }, { key: 'EmployeeName', label: 'Nhân viên' },
      { key: 'LocationID', label: 'Cơ sở', fmt: getLocationName }, { key: 'ResignationType', label: 'Loại nghỉ việc' },
      { key: 'LastWorkingDate', label: 'Ngày làm cuối' }, { key: 'FinalSalaryStatus', label: 'Quyết toán', fmt: getStatusBadge },
      { key: 'OffboardingStatus', label: 'Trạng thái', fmt: getStatusBadge }
    ],
    fields: [
      { key: 'EmployeeID', label: 'Nhân viên', type: 'employee', required: true },
      { key: 'ResignationDate', label: 'Ngày nộp đơn', type: 'date' },
      { key: 'ApprovalDate', label: 'Ngày phê duyệt', type: 'date' },
      { key: 'LastWorkingDate', label: 'Ngày làm việc cuối cùng', type: 'date', required: true },
      { key: 'ResignationType', label: 'Loại nghỉ việc', type: 'select', options: ['Voluntary Resignation', 'Mutual Agreement', 'Contract Expiration', 'Probation Failure', 'Termination', 'Retirement'] },
      { key: 'ResignationReason', label: 'Lý do nghỉ việc', type: 'text' },
      { key: 'HandoverStatus', label: 'Bàn giao', type: 'select', options: ['Not Started', 'In Progress', 'Completed'] },
      { key: 'AssetReturnStatus', label: 'Hoàn trả tài sản', type: 'select', options: ['Not Started', 'In Progress', 'Completed', 'Not Applicable'] },
      { key: 'AccountRevocationStatus', label: 'Thu hồi tài khoản', type: 'select', options: ['Not Started', 'In Progress', 'Completed'] },
      { key: 'FinalSalaryStatus', label: 'Quyết toán lương', type: 'select', options: ['Pending', 'Calculated', 'Paid'] },
      { key: 'InsuranceStatus', label: 'Bảo hiểm', type: 'select', options: ['Pending', 'Closed', 'Completed'] },
      { key: 'ContractClosureStatus', label: 'Thanh lý HĐ', type: 'select', options: ['Pending', 'Signed', 'Completed'] },
      { key: 'OffboardingStatus', label: 'Trạng thái Offboarding', type: 'select', options: ['Planned', 'In Progress', 'Completed', 'Cancelled'] },
      { key: 'ResponsiblePerson', label: 'Người phụ trách', type: 'text' },
      { key: 'Notes', label: 'Ghi chú', type: 'text', span: 2 }
    ]
  },
  tasks: {
    title: 'Theo dõi Công việc HR', module: 'TASKS', storeKey: 'tasks',
    listAction: 'LIST_TASKS', saveAction: 'SAVE_TASK', deleteAction: 'DELETE_TASK',
    idKey: 'TaskID',
    columns: [
      { key: 'TaskID', label: 'Mã' }, { key: 'TaskType', label: 'Loại việc' },
      { key: 'TaskTitle', label: 'Tên công việc' }, { key: 'AssignedTo', label: 'Phụ trách' },
      { key: 'DueDate', label: 'Hạn chót' }, { key: 'Priority', label: 'Ưu tiên', fmt: getStatusBadge },
      { key: 'TaskStatus', label: 'Trạng thái', fmt: getStatusBadge }
    ],
    fields: [
      { key: 'LocationID', label: 'Cơ sở', type: 'location', required: true },
      { key: 'TaskType', label: 'Loại công việc', type: 'text', required: true },
      { key: 'TaskTitle', label: 'Tên công việc', type: 'text', required: true, span: 2 },
      { key: 'Description', label: 'Mô tả', type: 'text', span: 2 },
      { key: 'AssignedTo', label: 'Người được giao', type: 'text' },
      { key: 'DueDate', label: 'Hạn hoàn thành', type: 'date' },
      { key: 'Priority', label: 'Mức ưu tiên', type: 'select', options: ['Low', 'Medium', 'High', 'Critical'] },
      { key: 'TaskStatus', label: 'Trạng thái', type: 'select', options: ['Open', 'In Progress', 'Completed', 'Overdue', 'Cancelled'] }
    ]
  },
  payrollMaster: {
    title: 'Hồ sơ Lương nền (Payroll Master)', module: 'PAYROLL', storeKey: 'payrollMaster',
    listAction: 'LIST_PAYROLL_MASTER', saveAction: 'SAVE_PAYROLL_MASTER', deleteAction: 'DELETE_PAYROLL_MASTER', exportType: 'PAYROLL_MASTER',
    idKey: 'PayrollMasterID',
    columns: [
      { key: 'PayrollMasterID', label: 'Mã' }, { key: 'EmployeeName', label: 'Nhân viên' },
      { key: 'LocationID', label: 'Cơ sở', fmt: getLocationName }, { key: 'GrossNetType', label: 'Gross/Net' },
      { key: 'BasicSalary', label: 'Lương CB', fmt: formatMoney }, { key: 'PositionSalary', label: 'Lương CD', fmt: formatMoney },
      { key: 'SocialInsuranceSalary', label: 'Lương BHXH', fmt: formatMoney }
    ],
    fields: [
      { key: 'EmployeeID', label: 'Nhân viên', type: 'employee', required: true },
      { key: 'SalaryType', label: 'Loại lương', type: 'select', options: ['Monthly', 'Hourly', 'Project', 'Commission'] },
      { key: 'GrossNetType', label: 'Hình thức', type: 'select', options: ['Gross', 'Net'] },
      { key: 'BasicSalary', label: 'Lương cơ bản', type: 'number' },
      { key: 'PositionSalary', label: 'Lương chức danh', type: 'number' },
      { key: 'ResponsibilityAllowance', label: 'PC Trách nhiệm', type: 'number' },
      { key: 'MealAllowance', label: 'PC Ăn trưa', type: 'number' },
      { key: 'PhoneAllowance', label: 'PC Điện thoại', type: 'number' },
      { key: 'TransportAllowance', label: 'PC Đi lại', type: 'number' },
      { key: 'OtherAllowance', label: 'PC Khác', type: 'number' },
      { key: 'SocialInsuranceSalary', label: 'Lương đóng BHXH', type: 'number' },
      { key: 'PersonalTaxCode', label: 'MST Cá nhân', type: 'text' },
      { key: 'BankName', label: 'Ngân hàng', type: 'text' },
      { key: 'BankAccount', label: 'Số tài khoản', type: 'text' },
      { key: 'AccountHolder', label: 'Chủ tài khoản', type: 'text' },
      { key: 'EffectiveDate', label: 'Ngày hiệu lực', type: 'date' }
    ]
  },
  salaryHistory: {
    title: 'Lịch sử Điều chỉnh Lương', module: 'PAYROLL', storeKey: 'salaryHistory',
    listAction: 'LIST_SALARY_HISTORY', saveAction: 'SAVE_SALARY_HISTORY', deleteAction: 'DELETE_SALARY_HISTORY', exportType: 'SALARY_HISTORY',
    idKey: 'SalaryHistoryID',
    columns: [
      { key: 'SalaryHistoryID', label: 'Mã' }, { key: 'EmployeeName', label: 'Nhân viên' },
      { key: 'EffectiveDate', label: 'Hiệu lực' }, { key: 'PreviousSalary', label: 'Lương cũ', fmt: formatMoney },
      { key: 'NewSalary', label: 'Lương mới', fmt: formatMoney }, { key: 'AdjustmentReason', label: 'Lý do' },
      { key: 'ApprovalStatus', label: 'Phê duyệt', fmt: getStatusBadge }
    ],
    fields: [
      { key: 'EmployeeID', label: 'Nhân viên', type: 'employee', required: true },
      { key: 'EffectiveDate', label: 'Ngày hiệu lực', type: 'date', required: true },
      { key: 'PreviousSalary', label: 'Mức lương trước', type: 'number' },
      { key: 'NewSalary', label: 'Mức lương mới', type: 'number', required: true },
      { key: 'PreviousAllowance', label: 'Phụ cấp trước', type: 'number' },
      { key: 'NewAllowance', label: 'Phụ cấp mới', type: 'number' },
      { key: 'AdjustmentReason', label: 'Lý do điều chỉnh', type: 'text', span: 2 },
      { key: 'DecisionNumber', label: 'Số quyết định', type: 'text' },
      { key: 'ApprovalStatus', label: 'Trạng thái phê duyệt', type: 'select', options: ['Pending', 'Approved', 'Rejected'] }
    ]
  },
  payrollNotes: {
    title: 'Lưu ý Tính lương hàng tháng (Monthly Payroll Notes)', module: 'PAYROLL', storeKey: 'payrollNotes',
    listAction: 'LIST_PAYROLL_NOTES', saveAction: 'SAVE_PAYROLL_NOTE', deleteAction: 'DELETE_PAYROLL_NOTE', exportType: 'PAYROLL_NOTES',
    idKey: 'PayrollNoteID',
    columns: [
      { key: 'PayrollNoteID', label: 'Mã' }, { key: 'EmployeeName', label: 'Nhân viên' },
      { key: 'PayrollMonth', label: 'Tháng' }, { key: 'PayrollYear', label: 'Năm' },
      { key: 'NoteType', label: 'Loại lưu ý' }, { key: 'AmountAddition', label: 'Cộng', fmt: formatMoney },
      { key: 'AmountDeduction', label: 'Trừ', fmt: formatMoney }, { key: 'ApprovalStatus', label: 'Duyệt', fmt: getStatusBadge },
      { key: 'ProcessingStatus', label: 'Xử lý', fmt: getStatusBadge }
    ],
    fields: [
      { key: 'EmployeeID', label: 'Nhân viên', type: 'employee', required: true },
      { key: 'PayrollMonth', label: 'Tháng lương', type: 'number', required: true },
      { key: 'PayrollYear', label: 'Năm lương', type: 'number', required: true },
      { key: 'NoteType', label: 'Loại ghi chú', type: 'select', required: true, options: ['New Hire', 'Resignation', 'Official', 'Salary Adjustment', 'Allowance Adjustment', 'Unpaid Leave', 'Maternity Leave', 'Return From Maternity', 'Social Insurance Adjustment', 'PIT Adjustment', 'Back Pay', 'Deduction', 'Bonus', 'Other'] },
      { key: 'PayrollImpact', label: 'Ảnh hưởng đến lương', type: 'select', options: ['Addition', 'Deduction', 'Info Only', 'Both'] },
      { key: 'AmountAddition', label: 'Số tiền cộng', type: 'number' },
      { key: 'AmountDeduction', label: 'Số tiền trừ', type: 'number' },
      { key: 'Description', label: 'Mô tả', type: 'text', span: 2 },
      { key: 'Reason', label: 'Lý do', type: 'text', span: 2 },
      { key: 'ProcessingInstruction', label: 'Hướng dẫn xử lý', type: 'text', span: 2 }
    ]
  },
  relations: {
    title: 'Quan hệ Lao động & Kỷ luật / Khen thưởng', module: 'EMPLOYEE_RELATIONS', storeKey: 'employeeRelations',
    listAction: 'LIST_EMPLOYEE_RELATIONS', saveAction: 'SAVE_EMPLOYEE_RELATION', deleteAction: 'DELETE_EMPLOYEE_RELATION', exportType: 'EMPLOYEE_RELATIONS',
    idKey: 'CaseID',
    columns: [
      { key: 'CaseID', label: 'Mã vụ việc' }, { key: 'EmployeeName', label: 'Nhân viên' },
      { key: 'LocationID', label: 'Cơ sở', fmt: getLocationName }, { key: 'CaseDate', label: 'Ngày phát sinh' },
      { key: 'CaseType', label: 'Loại vụ việc' }, { key: 'Severity', label: 'Mức độ', fmt: getStatusBadge },
      { key: 'CaseStatus', label: 'Trạng thái', fmt: getStatusBadge }
    ],
    fields: [
      { key: 'EmployeeID', label: 'Nhân viên', type: 'employee', required: true },
      { key: 'CaseDate', label: 'Ngày phát sinh', type: 'date', required: true },
      { key: 'CaseType', label: 'Loại vụ việc', type: 'select', required: true, options: ['Grievance', 'Feedback', 'Dispute', 'Policy Violation', 'Disciplinary Action', 'Internal Conflict', 'Policy Consultation', 'Recognition & Reward'] },
      { key: 'Severity', label: 'Mức độ nghiêm trọng', type: 'select', options: ['Low', 'Medium', 'High', 'Critical'] },
      { key: 'CaseDescription', label: 'Mô tả chi tiết', type: 'text', span: 2, required: true },
      { key: 'ResponsiblePerson', label: 'Người phụ trách', type: 'text' },
      { key: 'CaseStatus', label: 'Trạng thái vụ việc', type: 'select', options: ['Open', 'Investigating', 'Resolved', 'Closed', 'Escalated'] },
      { key: 'Resolution', label: 'Biện pháp / Kết quả xử lý', type: 'text', span: 2 },
      { key: 'ResolutionDate', label: 'Ngày xử lý', type: 'date' },
      { key: 'Notes', label: 'Ghi chú', type: 'text' }
    ]
  }
};

/* ============================================================================
 * 9. MODULE 03 - HR OPERATIONS, 10. C&B, 11. EMPLOYEE RELATIONS
 * ============================================================================ */
function renderOperationsView(params) {
  const subTabs = [
    { id: 'movements', label: 'Biến động (Movements)', mod: 'MOVEMENTS' },
    { id: 'onboarding', label: 'Onboarding', mod: 'ONBOARDING' },
    { id: 'contracts', label: 'Hợp đồng', mod: 'CONTRACTS' },
    { id: 'leave', label: 'Nghỉ chế độ', mod: 'LEAVE' },
    { id: 'documents', label: 'Tài liệu', mod: 'DOCUMENTS' },
    { id: 'offboarding', label: 'Offboarding', mod: 'OFFBOARDING' },
    { id: 'tasks', label: 'Công việc HR', mod: 'TASKS' }
  ].filter(function (t) { return canPerm(t.mod, 'CanView'); });

  if (params && params.subTab && subTabs.some(function (t) { return t.id === params.subTab; })) {
    APP_STATE.opsSubTab = params.subTab;
  } else if (!subTabs.some(function (t) { return t.id === APP_STATE.opsSubTab; }) && subTabs.length > 0) {
    APP_STATE.opsSubTab = subTabs[0].id;
  }

  document.getElementById('page-title').textContent = 'Vận hành Nhân sự (HR Operations)';
  document.getElementById('page-subtitle').textContent = 'Quản lý vòng đời nhân sự, hợp đồng, onboarding, nghỉ chế độ và offboarding theo cơ sở';

  const container = document.getElementById('view-container');
  if (subTabs.length === 0) {
    container.innerHTML = '<div class="card">' + renderEmptyState('Không có quyền truy cập phân hệ Vận hành HR.') + '</div>';
    return;
  }

  container.innerHTML = '<div class="subnav-tabs">' +
    subTabs.map(function (t) {
      return '<button class="subnav-tab' + (APP_STATE.opsSubTab === t.id ? ' active' : '') + '" onclick="APP_STATE.opsSubTab=\'' + t.id + '\';renderOperationsView()">' + t.label + '</button>';
    }).join('') +
    '</div><div id="ops-entity-container"></div>';

  renderScopedEntityView(APP_STATE.opsSubTab, 'ops-entity-container');
}

function renderPayrollView(params) {
  if (params && params.subTab) APP_STATE.cbSubTab = params.subTab;
  document.getElementById('page-title').textContent = 'C&B & Lưu ý Tính lương';
  document.getElementById('page-subtitle').textContent = 'Quản lý dữ liệu nền lương, lịch sử điều chỉnh và Monthly Payroll Notes (không tính lương tự động)';

  const tabs = [
    { id: 'payrollNotes', label: 'Monthly Payroll Notes' },
    { id: 'payrollMaster', label: 'Hồ sơ Lương nền (Payroll Master)' },
    { id: 'salaryHistory', label: 'Lịch sử Điều chỉnh Lương' }
  ];
  if (!tabs.some(function (t) { return t.id === APP_STATE.cbSubTab; })) APP_STATE.cbSubTab = 'payrollNotes';

  document.getElementById('view-container').innerHTML = '<div class="subnav-tabs">' +
    tabs.map(function (t) {
      return '<button class="subnav-tab' + (APP_STATE.cbSubTab === t.id ? ' active' : '') + '" onclick="APP_STATE.cbSubTab=\'' + t.id + '\';renderPayrollView()">' + t.label + '</button>';
    }).join('') +
    '</div><div id="cb-summary-strip"></div><div id="cb-entity-container"></div>';

  renderScopedEntityView(APP_STATE.cbSubTab, 'cb-entity-container');
}

function renderEmployeeRelationsView() {
  document.getElementById('page-title').textContent = 'Quan hệ Lao động (Employee Relations)';
  document.getElementById('page-subtitle').textContent = 'Quản lý phản ánh, khiếu nại, kỷ luật, tranh chấp và ghi nhận khen thưởng (dữ liệu bảo mật)';
  document.getElementById('view-container').innerHTML = '<div id="er-entity-container"></div>';
  renderScopedEntityView('relations', 'er-entity-container');
}

function renderScopedEntityView(entityKey, targetId) {
  const def = ENTITY_DEFS[entityKey];
  if (!def) return;
  const targetEl = document.getElementById(targetId);

  const actions = [];
  if (canPerm(def.module, 'CanCreate')) {
    if (entityKey === 'contracts' || entityKey === 'payrollNotes') {
      actions.push('<button class="btn btn-secondary" onclick="openImportModal(\'' + (entityKey === 'contracts' ? 'LABOR_CONTRACT' : 'MONTHLY_PAYROLL_NOTES') + '\')"><i data-lucide="upload" width="15" height="15"></i> Import</button>');
    }
    actions.push('<button class="btn btn-primary" onclick="openEntityFormModal(\'' + entityKey + '\')"><i data-lucide="plus" width="15" height="15"></i> Thêm mới</button>');
  }
  if (def.exportType && canPerm(def.module, 'CanExport')) {
    actions.push('<button class="btn btn-secondary" onclick="exportScopedEntity(\'' + def.exportType + '\')"><i data-lucide="download" width="15" height="15"></i> Xuất Excel</button>');
  }
  document.getElementById('page-primary-actions').innerHTML = actions.join('');

  targetEl.innerHTML = '<div class="card">' +
    '<div class="toolbar">' +
      '<div class="toolbar-filters">' +
        '<input type="text" id="ent-search" class="filter-input" style="min-width:240px;" placeholder="Tìm kiếm theo mã, nhân viên...">' +
        (entityKey === 'payrollNotes' ? '<input type="number" id="ent-month" class="filter-input" style="width:110px;" placeholder="Tháng (1-12)"><input type="number" id="ent-year" class="filter-input" style="width:110px;" placeholder="Năm">' : '') +
      '</div>' +
      '<button class="btn btn-secondary btn-sm" onclick="forceSyncBundle()"><i data-lucide="refresh-cw" width="14" height="14"></i> Đồng bộ</button>' +
    '</div>' +
    '<div id="ent-table-body"></div>' +
  '</div>';

  document.getElementById('ent-search').addEventListener('input', function () {
    fetchScopedEntityList(entityKey, 1);
  });
  if (entityKey === 'payrollNotes') {
    ['ent-month', 'ent-year'].forEach(function (id) {
      document.getElementById(id).addEventListener('change', function () { fetchScopedEntityList(entityKey, 1); });
    });
  }
  refreshIcons();
  fetchScopedEntityList(entityKey, 1);
}

function queryLocalScopedEntities(entityKey, opts) {
  const def = ENTITY_DEFS[entityKey];
  const empMap = {};
  (APP_STORE.employees || []).forEach(function (e) { empMap[e.EmployeeID] = e; });

  let rows = (APP_STORE[def.storeKey] || []).filter(function (r) { return !r.IsDeleted; });
  if (opts.locationId && opts.locationId !== 'ALL') {
    rows = rows.filter(function (r) { return r.LocationID === opts.locationId; });
  }
  if (entityKey === 'payrollNotes') {
    if (opts.month) rows = rows.filter(function (r) { return Number(r.PayrollMonth) === Number(opts.month); });
    if (opts.year) rows = rows.filter(function (r) { return Number(r.PayrollYear) === Number(opts.year); });
  }

  let enriched = rows.map(function (r) {
    const copy = Object.assign({}, r);
    const emp = empMap[r.EmployeeID];
    if (emp) {
      copy.EmployeeCode = emp.EmployeeCode;
      copy.EmployeeName = emp.FullName;
    }
    return copy;
  });

  if (opts.search) {
    const q = opts.search.toLowerCase();
    enriched = enriched.filter(function (r) {
      return Object.keys(r).some(function (k) { return String(r[k] || '').toLowerCase().indexOf(q) !== -1; });
    });
  }

  let summary = null;
  if (entityKey === 'payrollNotes') {
    const empSet = {};
    let unprocessed = 0, processed = 0, pendingApproval = 0, totalAddition = 0, totalDeduction = 0;
    enriched.forEach(function (n) {
      if (n.EmployeeID) empSet[n.EmployeeID] = true;
      if (n.ProcessedInPayroll || n.ProcessingStatus === 'Processed') processed++;
      else if (n.ProcessingStatus !== 'Cancelled') unprocessed++;
      if (n.ApprovalStatus === 'Pending') pendingApproval++;
      totalAddition += Number(n.AmountAddition) || 0;
      totalDeduction += Number(n.AmountDeduction) || 0;
    });
    summary = {
      totalEmployeesWithNotes: Object.keys(empSet).length,
      unprocessedCount: unprocessed,
      processedCount: processed,
      pendingApprovalCount: pendingApproval,
      totalAddition: totalAddition,
      totalDeduction: totalDeduction
    };
  }

  const total = enriched.length;
  const pageSize = 20;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const safePage = Math.min(Math.max(1, opts.page || 1), totalPages);
  const start = (safePage - 1) * pageSize;

  return {
    items: enriched.slice(start, start + pageSize),
    total: total, page: safePage, pageSize: pageSize, totalPages: totalPages,
    summary: summary
  };
}

function fetchScopedEntityList(entityKey, page) {
  const def = ENTITY_DEFS[entityKey];
  const search = (document.getElementById('ent-search') && document.getElementById('ent-search').value.trim()) || '';
  const monthEl = document.getElementById('ent-month');
  const yearEl = document.getElementById('ent-year');

  const data = queryLocalScopedEntities(entityKey, {
    search: search,
    locationId: getActiveLocationParam(),
    month: monthEl && monthEl.value ? monthEl.value : undefined,
    year: yearEl && yearEl.value ? yearEl.value : undefined,
    page: page || 1
  });

  window._lastEntityItems = {};
  (data.items || []).forEach(function (item) { window._lastEntityItems[item[def.idKey]] = item; });

  const summaryEl = document.getElementById('cb-summary-strip');
  if (summaryEl) {
    if (entityKey === 'payrollNotes' && data.summary) {
      const s = data.summary;
      summaryEl.innerHTML = '<div class="mini-kpi-strip" style="margin-top:0;margin-bottom:16px;grid-template-columns:repeat(6,minmax(0,1fr));">' +
        '<div class="mini-kpi-box"><div class="mini-kpi-label">NV có lưu ý</div><div class="mini-kpi-val">' + s.totalEmployeesWithNotes + '</div></div>' +
        '<div class="mini-kpi-box"><div class="mini-kpi-label">Chưa xử lý</div><div class="mini-kpi-val" style="color:var(--warning-text);">' + s.unprocessedCount + '</div></div>' +
        '<div class="mini-kpi-box"><div class="mini-kpi-label">Đã xử lý</div><div class="mini-kpi-val" style="color:var(--success-text);">' + s.processedCount + '</div></div>' +
        '<div class="mini-kpi-box"><div class="mini-kpi-label">Chờ phê duyệt</div><div class="mini-kpi-val">' + s.pendingApprovalCount + '</div></div>' +
        '<div class="mini-kpi-box"><div class="mini-kpi-label">Tổng cộng</div><div class="mini-kpi-val" style="font-size:15px;">' + formatMoney(s.totalAddition) + '</div></div>' +
        '<div class="mini-kpi-box"><div class="mini-kpi-label">Tổng trừ</div><div class="mini-kpi-val" style="font-size:15px;color:var(--danger-text);">' + formatMoney(s.totalDeduction) + '</div></div>' +
      '</div>';
    } else {
      summaryEl.innerHTML = '';
    }
  }

  const bodyEl = document.getElementById('ent-table-body');
  if (!bodyEl) return;
  if (!data.items || data.items.length === 0) {
    bodyEl.innerHTML = renderEmptyState('Chưa có bản ghi nào.');
    refreshIcons();
    return;
  }

  let html = '<div class="table-wrap"><table class="data-table"><thead><tr>' +
    def.columns.map(function (c) { return '<th>' + escapeHtml(c.label) + '</th>'; }).join('') +
    '<th style="text-align:right;">Thao tác</th></tr></thead><tbody>';

  data.items.forEach(function (item) {
    const recId = item[def.idKey];
    html += '<tr>' + def.columns.map(function (c) {
      const val = c.fmt ? c.fmt(item[c.key]) : escapeHtml(item[c.key] || '—');
      return '<td>' + val + '</td>';
    }).join('') + '<td style="text-align:right;white-space:nowrap;">';

    if (entityKey === 'movements' && item.ApprovalStatus === 'Pending' && canPerm('MOVEMENTS', 'CanEdit')) {
      html += '<button class="btn btn-sage btn-sm" onclick="approveMovement(\'' + recId + '\',\'Approved\')">Duyệt</button> ';
    }
    if (entityKey === 'leave' && item.ApprovalStatus === 'Pending' && canPerm('LEAVE', 'CanEdit')) {
      html += '<button class="btn btn-sage btn-sm" onclick="approveLeave(\'' + recId + '\',\'Approved\')">Duyệt</button> ';
    }
    if (entityKey === 'payrollNotes' && canPerm('PAYROLL', 'CanEdit')) {
      if (item.ApprovalStatus === 'Pending') html += '<button class="btn btn-secondary btn-sm" onclick="actionPayrollNote(\'' + recId + '\',\'APPROVE\')">Duyệt</button> ';
      if (!item.ProcessedInPayroll && item.ProcessingStatus !== 'Processed') html += '<button class="btn btn-sage btn-sm" onclick="actionPayrollNote(\'' + recId + '\',\'MARK_PROCESSED\')">Đã xử lý</button> ';
    }
    if (canPerm(def.module, 'CanEdit')) {
      html += '<button class="btn btn-ghost btn-sm" onclick="openEntityFormModal(\'' + entityKey + '\',\'' + recId + '\')"><i data-lucide="pencil" width="14" height="14"></i></button>';
    }
    if (canPerm(def.module, 'CanDelete')) {
      html += '<button class="btn btn-ghost btn-sm" style="color:var(--danger-text);" onclick="deleteScopedEntity(\'' + entityKey + '\',\'' + recId + '\')"><i data-lucide="trash-2" width="14" height="14"></i></button>';
    }
    html += '</td></tr>';
  });
  html += '</tbody></table></div>';
  html += '<div class="pagination"><span>Tổng: ' + data.total + ' (Trang ' + data.page + '/' + data.totalPages + ')</span>' +
    '<div class="pagination-btns">' +
    '<button class="btn btn-secondary btn-sm" ' + (data.page <= 1 ? 'disabled' : '') + ' onclick="fetchScopedEntityList(\'' + entityKey + '\',' + (data.page - 1) + ')">Trước</button>' +
    '<button class="btn btn-secondary btn-sm" ' + (data.page >= data.totalPages ? 'disabled' : '') + ' onclick="fetchScopedEntityList(\'' + entityKey + '\',' + (data.page + 1) + ')">Sau</button>' +
    '</div></div>';

  bodyEl.innerHTML = html;
  refreshIcons();
}

function openEntityFormModal(entityKey, recId) {
  const def = ENTITY_DEFS[entityKey];
  const existing = recId ? (window._lastEntityItems && window._lastEntityItems[recId]) || {} : {};

  const locFilter = getActiveLocationParam();
  const empList = (APP_STORE.employees || []).filter(function (e) {
    return !e.IsDeleted && (!locFilter || locFilter === 'ALL' || e.LocationID === locFilter);
  });
  const allowedLocs = APP_STATE.session.scope.allowedLocations || [];

  let formHtml = '<div class="form-grid">';
  def.fields.forEach(function (f) {
    const val = existing[f.key] !== undefined ? existing[f.key] : '';
    const spanCls = f.span === 2 ? ' col-span-2' : '';
    const reqStar = f.required ? ' <span class="req">*</span>' : '';
    formHtml += '<div class="form-group' + spanCls + '"><label class="form-label">' + escapeHtml(f.label) + reqStar + '</label>';

    if (f.type === 'employee') {
      formHtml += '<select id="entf-' + f.key + '" class="form-control"' + (recId ? ' disabled' : '') + '>' +
        buildSelectOptions(empList, 'EmployeeID', function (e) { return e.EmployeeCode + ' - ' + e.FullName + ' (' + getLocationName(e.LocationID) + ')'; }, val, '-- Chọn nhân viên --') +
        '</select>';
    } else if (f.type === 'location') {
      formHtml += '<select id="entf-' + f.key + '" class="form-control">' + buildSelectOptions(allowedLocs, 'LocationID', 'LocationName', val || (allowedLocs[0] && allowedLocs[0].LocationID)) + '</select>';
    } else if (f.type === 'select') {
      formHtml += '<select id="entf-' + f.key + '" class="form-control">' +
        f.options.map(function (o) { return '<option value="' + escapeHtml(o) + '"' + (val === o ? ' selected' : '') + '>' + escapeHtml(o) + '</option>'; }).join('') +
        '</select>';
    } else if (f.type === 'checkbox') {
      formHtml += '<label style="display:flex;align-items:center;gap:8px;"><input type="checkbox" id="entf-' + f.key + '"' + (val ? ' checked' : '') + '> Có</label>';
    } else {
      formHtml += '<input type="' + (f.type || 'text') + '" id="entf-' + f.key + '" class="form-control" value="' + escapeHtml(val) + '">';
    }
    formHtml += '</div>';
  });
  formHtml += '</div>';

  openModal((recId ? 'Cập nhật: ' : 'Thêm mới: ') + def.title, formHtml,
    '<button class="btn btn-secondary" onclick="closeModal()">Hủy</button>' +
    '<button class="btn btn-primary" onclick="submitEntityForm(\'' + entityKey + '\',\'' + (recId || '') + '\')">Lưu dữ liệu</button>', 'lg');
}

function submitEntityForm(entityKey, recId) {
  const def = ENTITY_DEFS[entityKey];
  const data = {};
  if (recId) data[def.idKey] = recId;

  for (let i = 0; i < def.fields.length; i++) {
    const f = def.fields[i];
    const el = document.getElementById('entf-' + f.key);
    if (!el) continue;
    const val = f.type === 'checkbox' ? el.checked : el.value.trim();
    if (f.required && !val) return showToast('Vui lòng nhập: ' + f.label, 'error');
    data[f.key] = val;
  }

  const emp = data.EmployeeID ? APP_STORE.employees.find(function (e) { return e.EmployeeID === data.EmployeeID; }) : null;
  if (emp) {
    data.LocationID = data.LocationID || emp.LocationID;
    data.CompanyID = data.CompanyID || emp.CompanyID;
  }

  const tempId = recId || ('TMP-' + Date.now());
  const list = APP_STORE[def.storeKey];
  if (recId) {
    const idx = list.findIndex(function (r) { return r[def.idKey] === recId; });
    if (idx !== -1) list[idx] = Object.assign({}, list[idx], data);
  } else {
    const optimistic = Object.assign({ IsDeleted: false }, data);
    optimistic[def.idKey] = tempId;
    if (entityKey === 'movements') { optimistic.ApprovalStatus = 'Pending'; optimistic.ProcessingStatus = 'Open'; }
    if (entityKey === 'leave') optimistic.ApprovalStatus = 'Pending';
    if (entityKey === 'payrollNotes') { optimistic.ApprovalStatus = 'Pending'; optimistic.ProcessingStatus = 'Unprocessed'; }
    list.unshift(optimistic);
  }

  closeModal();
  showToast('Đã lưu nhanh! Đang đồng bộ ngầm về Google Sheets...', 'success');
  fetchScopedEntityList(entityKey, 1);

  enqueueBackgroundSave({
    action: def.saveAction,
    payload: { data: data },
    onSuccess: function (saved) {
      if (!saved) return;
      const idx = list.findIndex(function (r) { return r[def.idKey] === tempId || r[def.idKey] === saved[def.idKey]; });
      if (idx !== -1) list[idx] = saved;
      else list.unshift(saved);
      refreshActiveViewOnly();
    }
  });
}

async function deleteScopedEntity(entityKey, recId) {
  const def = ENTITY_DEFS[entityKey];
  const ok = await showConfirmDialog('Xóa mềm bản ghi', 'Bạn có chắc chắn muốn xóa bản ghi "' + recId + '"?', 'Xóa mềm', true);
  if (!ok) return;
  const item = APP_STORE[def.storeKey].find(function (r) { return r[def.idKey] === recId; });
  if (item) item.IsDeleted = true;
  fetchScopedEntityList(entityKey, 1);
  showToast('Đã xóa mềm (đang lưu ngầm).', 'success');
  enqueueBackgroundSave({ action: def.deleteAction, payload: { id: recId } });
}

function approveMovement(movementId, status) {
  const item = APP_STORE.movements.find(function (m) { return m.MovementID === movementId; });
  if (item) {
    item.ApprovalStatus = status;
    item.ProcessingStatus = status === 'Approved' ? 'Completed' : 'Cancelled';
  }
  fetchScopedEntityList('movements', 1);
  showToast('Đã phê duyệt (đang đồng bộ ngầm).', 'success');
  enqueueBackgroundSave({ action: 'APPROVE_MOVEMENT', payload: { movementId: movementId, approvalStatus: status } });
}
function approveLeave(leaveId, status) {
  const item = APP_STORE.leaves.find(function (l) { return l.LeaveID === leaveId; });
  if (item) item.ApprovalStatus = status;
  fetchScopedEntityList('leave', 1);
  showToast('Đã phê duyệt (đang đồng bộ ngầm).', 'success');
  enqueueBackgroundSave({ action: 'APPROVE_LEAVE', payload: { leaveId: leaveId, approvalStatus: status } });
}
function actionPayrollNote(noteId, op) {
  const item = APP_STORE.payrollNotes.find(function (n) { return n.PayrollNoteID === noteId; });
  if (item) {
    if (op === 'APPROVE') item.ApprovalStatus = 'Approved';
    else if (op === 'MARK_PROCESSED') { item.ProcessedInPayroll = true; item.ProcessingStatus = 'Processed'; }
  }
  fetchScopedEntityList('payrollNotes', 1);
  showToast('Đã cập nhật trạng thái (đang đồng bộ ngầm).', 'success');
  enqueueBackgroundSave({ action: 'ACTION_PAYROLL_NOTE', payload: { payrollNoteId: noteId, operation: op } });
}

async function exportScopedEntity(exportType) {
  try {
    const res = await callApi('EXPORT_DATA', { exportType: exportType, locationId: getActiveLocationParam() });
    exportRowsToFile(res, 'xlsx');
    showToast('Đã xuất tệp Excel.', 'success');
  } catch (e) { showToast(e.message, 'error'); }
}

/* ============================================================================
 * 12. MODULE 05 - REPORTS & ANALYTICS CENTER (39 REPORTS, 0ms LOCAL COMPUTATION)
 * ============================================================================ */
const REPORT_CATALOG = [
  { group: 'A. HEADCOUNT', items: [
    ['RPT_01', '1. Tổng quan nhân sự'], ['RPT_02', '2. Nhân sự theo công ty'], ['RPT_03', '3. Nhân sự theo cơ sở'],
    ['RPT_04', '4. Nhân sự theo phòng ban'], ['RPT_05', '5. Nhân sự theo chức danh'], ['RPT_06', '6. Nhân sự theo giới tính'],
    ['RPT_07', '7. Nhân sự theo độ tuổi'], ['RPT_08', '8. Nhân sự theo thâm niên'], ['RPT_09', '9. Nhân sự theo trạng thái'], ['RPT_10', '10. Biến động Headcount']
  ]},
  { group: 'B. RECRUITMENT & MOVEMENT', items: [
    ['RPT_11', '11. Nhân sự tăng mới'], ['RPT_12', '12. Nhân sự nghỉ việc'], ['RPT_13', '13. Nhân sự điều chuyển'],
    ['RPT_14', '14. Chuyển chính thức'], ['RPT_15', '15. Hết thử việc'], ['RPT_16', '16. Biến động lương'],
    ['RPT_17', '17. Onboarding theo tháng'], ['RPT_18', '18. Điều chuyển giữa cơ sở']
  ]},
  { group: 'C. RETENTION & TURNOVER', items: [
    ['RPT_19', '19. Turnover Rate'], ['RPT_20', '20. Retention Rate'], ['RPT_21', '21. Turnover theo cơ sở'],
    ['RPT_22', '22. Turnover theo phòng ban'], ['RPT_23', '23. Turnover theo thâm niên'], ['RPT_24', '24. Turnover thử việc'],
    ['RPT_25', '25. Lý do nghỉ việc'], ['RPT_26', '26. Xu hướng nghỉ việc']
  ]},
  { group: 'D. CONTRACT & COMPLIANCE', items: [
    ['RPT_27', '27. HĐ sắp hết hạn'], ['RPT_28', '28. HĐ đã hết hạn'], ['RPT_29', '29. Sắp hết thử việc'],
    ['RPT_30', '30. Hồ sơ còn thiếu'], ['RPT_31', '31. Onboarding chưa xong'], ['RPT_32', '32. Đang nghỉ thai sản'],
    ['RPT_33', '33. Sắp quay lại sau thai sản'], ['RPT_34', '34. Công việc HR quá hạn']
  ]},
  { group: 'E. C&B AND PAYROLL', requirePayroll: true, items: [
    ['RPT_35', '35. NV có lưu ý lương'], ['RPT_36', '36. Lưu ý lương chưa xử lý'], ['RPT_37', '37. Điều chỉnh lương'],
    ['RPT_38', '38. Báo cáo phụ cấp'], ['RPT_39', '39. Khoản cộng/trừ ghi nhận']
  ]}
];

function renderReportsView(params) {
  document.getElementById('page-title').textContent = 'Trung tâm Báo cáo & Phân tích (39 Báo cáo)';
  document.getElementById('page-subtitle').textContent = 'Báo cáo quản trị nhân sự chính xác theo thời gian, tính toán tức thời';

  const defaultId = (params && params.reportId) || 'RPT_01';
  const allowedGroups = REPORT_CATALOG.filter(function (g) { return !g.requirePayroll || canPerm('PAYROLL', 'CanView'); });
  let optHtml = '';
  allowedGroups.forEach(function (g) {
    optHtml += '<optgroup label="' + escapeHtml(g.group) + '">';
    g.items.forEach(function (it) {
      optHtml += '<option value="' + it[0] + '"' + (it[0] === defaultId ? ' selected' : '') + '>' + escapeHtml(it[1]) + '</option>';
    });
    optHtml += '</optgroup>';
  });

  const curYear = new Date().getFullYear();
  const canExp = canPerm('REPORTS', 'CanExport');
  document.getElementById('page-primary-actions').innerHTML =
    '<button class="btn btn-secondary no-print" onclick="window.print()"><i data-lucide="printer" width="15" height="15"></i> In / PDF</button>' +
    (canExp ? '<button class="btn btn-secondary no-print" onclick="exportActiveReport(\'csv\')"><i data-lucide="file-text" width="15" height="15"></i> CSV</button>' +
              '<button class="btn btn-primary no-print" onclick="exportActiveReport(\'xlsx\')"><i data-lucide="download" width="15" height="15"></i> Xuất Excel</button>' : '');

  document.getElementById('view-container').innerHTML =
    '<div class="card" style="margin-bottom:18px;">' +
      '<div class="toolbar">' +
        '<div class="toolbar-filters">' +
          '<select id="rpt-select" class="filter-input" style="min-width:260px;font-weight:600;" onchange="runSelectedReport()">' + optHtml + '</select>' +
          '<select id="rpt-comp" class="filter-input" onchange="runSelectedReport()">' + buildSelectOptions(APP_STATE.config.companies, 'CompanyID', 'CompanyName', '', 'Tất cả công ty') + '</select>' +
          '<select id="rpt-dept" class="filter-input" onchange="runSelectedReport()">' + buildSelectOptions(APP_STATE.config.departments, 'DepartmentID', 'DepartmentName', '', 'Tất cả phòng ban') + '</select>' +
          '<select id="rpt-month" class="filter-input" onchange="runSelectedReport()"><option value="">Cả năm / Theo quý</option>' + Array.from({ length: 12 }, function (_, i) { return '<option value="' + (i + 1) + '">Tháng ' + (i + 1) + '</option>'; }).join('') + '</select>' +
          '<select id="rpt-quarter" class="filter-input" onchange="runSelectedReport()"><option value="">Theo quý...</option><option value="1">Quý 1</option><option value="2">Quý 2</option><option value="3">Quý 3</option><option value="4">Quý 4</option></select>' +
          '<input type="number" id="rpt-year" class="filter-input" style="width:95px;" value="' + curYear + '" onchange="runSelectedReport()">' +
          '<input type="date" id="rpt-from" class="filter-input" title="Từ ngày" onchange="runSelectedReport()"><input type="date" id="rpt-to" class="filter-input" title="Đến ngày" onchange="runSelectedReport()">' +
        '</div>' +
        '<button class="btn btn-sage" onclick="runSelectedReport()"><i data-lucide="play" width="15" height="15"></i> Xem báo cáo</button>' +
      '</div>' +
    '</div>' +
    '<div id="report-output-area"></div>';

  refreshIcons();
  runSelectedReport();
}

function getReportFilterPayload() {
  return {
    reportId: document.getElementById('rpt-select').value,
    filters: {
      locationId: getActiveLocationParam() === 'ALL' ? '' : getActiveLocationParam(),
      companyId: document.getElementById('rpt-comp').value,
      departmentId: document.getElementById('rpt-dept').value,
      month: document.getElementById('rpt-month').value,
      quarter: document.getElementById('rpt-quarter').value,
      year: document.getElementById('rpt-year').value,
      dateFrom: document.getElementById('rpt-from').value,
      dateTo: document.getElementById('rpt-to').value
    }
  };
}

function resolveReportDateRangeLocal(filters, now) {
  const year = parseInt(filters.year, 10) || now.getFullYear();
  const month = parseInt(filters.month, 10);
  const quarter = parseInt(filters.quarter, 10);
  if (filters.dateFrom && filters.dateTo) return { startDate: filters.dateFrom, endDate: filters.dateTo };
  if (month >= 1 && month <= 12) {
    const lastD = new Date(year, month, 0).getDate();
    return { startDate: year + '-' + String(month).padStart(2, '0') + '-01', endDate: year + '-' + String(month).padStart(2, '0') + '-' + String(lastD).padStart(2, '0') };
  }
  if (quarter >= 1 && quarter <= 4) {
    const sM = (quarter - 1) * 3 + 1; const eM = quarter * 3;
    const lastD = new Date(year, eM, 0).getDate();
    return { startDate: year + '-' + String(sM).padStart(2, '0') + '-01', endDate: year + '-' + String(eM).padStart(2, '0') + '-' + String(lastD).padStart(2, '0') };
  }
  const todayStr = formatDateLocal(now);
  return { startDate: year + '-01-01', endDate: year === now.getFullYear() ? todayStr : (year + '-12-31') };
}

function computeLocalReport(reportId, filters) {
  const now = new Date();
  const dateRange = resolveReportDateRangeLocal(filters, now);
  const allEmployees = (APP_STORE.employees || []).filter(function (e) { return !e.IsDeleted; });
  const historyRows = (APP_STORE.employmentHistory || []).filter(function (h) { return !h.IsDeleted; });
  const empMap = {}; allEmployees.forEach(function (e) { empMap[e.EmployeeID] = e; });

  function scopeFilter(list) {
    let out = list;
    if (filters.locationId) out = out.filter(function (r) { return r.LocationID === filters.locationId; });
    if (filters.companyId) out = out.filter(function (r) { return r.CompanyID === filters.companyId; });
    if (filters.departmentId) out = out.filter(function (r) { return r.DepartmentID === filters.departmentId; });
    return out;
  }
  function scopeOps(list) {
    let out = list;
    if (filters.locationId) out = out.filter(function (r) { return r.LocationID === filters.locationId; });
    if (filters.companyId) out = out.filter(function (r) { return r.CompanyID === filters.companyId; });
    return out;
  }

  const refSnapshot = scopeFilter(reconstructWorkforceAtDateLocal(allEmployees, historyRows, dateRange.endDate));
  const startSnapshot = scopeFilter(reconstructWorkforceAtDateLocal(allEmployees, historyRows, dateRange.startDate));
  const scopedAllEmps = scopeFilter(allEmployees);
  const titleObj = REPORT_CATALOG.reduce(function (acc, g) { g.items.forEach(function (it) { acc[it[0]] = it[1]; }); return acc; }, {});
  const title = titleObj[reportId] || reportId;

  // A. HEADCOUNT (RPT_01..RPT_10)
  if (reportId >= 'RPT_01' && reportId <= 'RPT_10') {
    if (reportId === 'RPT_10') {
      const months = getMonthRangesLocal('12M', new Date(dateRange.endDate + 'T00:00:00'));
      const rows = months.map(function (m) {
        const sSnap = scopeFilter(reconstructWorkforceAtDateLocal(allEmployees, historyRows, m.startDate));
        const eSnap = scopeFilter(reconstructWorkforceAtDateLocal(allEmployees, historyRows, m.endDate));
        const hires = scopedAllEmps.filter(function (e) { return e.HireDate >= m.startDate && e.HireDate <= m.endDate; }).length;
        const leaves = scopedAllEmps.filter(function (e) { return e.LastWorkingDate && e.LastWorkingDate >= m.startDate && e.LastWorkingDate <= m.endDate; }).length;
        return { Period: m.label, StartHeadcount: sSnap.length, NewHires: hires, Separations: leaves, EndHeadcount: eSnap.length, NetChange: eSnap.length - sSnap.length };
      });
      return {
        reportId: reportId, title: title, category: 'HEADCOUNT',
        formulaDescription: 'Headcount cuối kỳ tái hiện chính xác theo HireDate, LastWorkingDate & Employment History.',
        kpis: [{ label: 'Đầu kỳ', value: startSnapshot.length }, { label: 'Cuối kỳ', value: refSnapshot.length }, { label: 'Thay đổi ròng', value: refSnapshot.length - startSnapshot.length }],
        chartData: rows.map(function (r) { return { label: r.Period, count: r.EndHeadcount }; }),
        columns: [{ key: 'Period', label: 'Kỳ' }, { key: 'StartHeadcount', label: 'Đầu kỳ' }, { key: 'NewHires', label: 'Tăng mới' }, { key: 'Separations', label: 'Nghỉ việc' }, { key: 'EndHeadcount', label: 'Cuối kỳ' }, { key: 'NetChange', label: 'Biến động ròng' }],
        rows: rows
      };
    }
    let groupFn = function (e) { return getLocationName(e.LocationID); };
    if (reportId === 'RPT_02') groupFn = function (e) { return getCompanyName(e.CompanyID); };
    else if (reportId === 'RPT_04') groupFn = function (e) { return getDeptName(e.DepartmentID); };
    else if (reportId === 'RPT_05') groupFn = function (e) { return e.JobTitle || 'Chưa cập nhật'; };
    else if (reportId === 'RPT_06') groupFn = function (e) { return e.Gender || 'Chưa cập nhật'; };
    else if (reportId === 'RPT_07') groupFn = function (e) {
      const age = calcAgeYearsLocal(e.DateOfBirth, now);
      if (age === null) return 'Chưa cập nhật';
      return age < 25 ? 'Dưới 25' : (age <= 34 ? '25 - 34' : (age <= 44 ? '35 - 44' : '45+'));
    };
    else if (reportId === 'RPT_08') groupFn = function (e) {
      const m = calcSeniorityMonthsLocal(e.HireDate, now);
      if (m === null) return 'Chưa cập nhật';
      return m < 6 ? '< 6 tháng' : (m < 12 ? '6 - 12 tháng' : (m < 36 ? '1 - 3 năm' : '> 3 năm'));
    };
    else if (reportId === 'RPT_09') groupFn = function (e) { return e.CurrentStatus || 'N/A'; };

    const grouped = groupCountLocal(refSnapshot, groupFn);
    const rows = refSnapshot.map(function (e) {
      return { EmployeeCode: e.EmployeeCode, FullName: e.FullName, CompanyName: getCompanyName(e.CompanyID), LocationName: getLocationName(e.LocationID), DepartmentName: getDeptName(e.DepartmentID), JobTitle: e.JobTitle, Gender: e.Gender, HireDate: e.HireDate, CurrentStatus: e.CurrentStatus };
    });
    return {
      reportId: reportId, title: title, category: 'HEADCOUNT',
      formulaDescription: 'Thống kê nhân sự đang làm việc tại thời điểm cuối kỳ (' + dateRange.endDate + ').',
      kpis: [{ label: 'Tổng nhân sự cuối kỳ', value: refSnapshot.length }, { label: 'Số nhóm phân loại', value: grouped.length }],
      chartData: grouped,
      columns: [{ key: 'EmployeeCode', label: 'Mã NS' }, { key: 'FullName', label: 'Họ và tên' }, { key: 'CompanyName', label: 'Công ty' }, { key: 'LocationName', label: 'Cơ sở' }, { key: 'DepartmentName', label: 'Phòng ban' }, { key: 'JobTitle', label: 'Chức danh' }, { key: 'Gender', label: 'Giới tính' }, { key: 'HireDate', label: 'Ngày nhận việc' }, { key: 'CurrentStatus', label: 'Trạng thái' }],
      rows: rows
    };
  }

  // B. RECRUITMENT & MOVEMENT (RPT_11..RPT_18)
  if (reportId >= 'RPT_11' && reportId <= 'RPT_18') {
    let rows = [], columns = [];
    if (reportId === 'RPT_11') {
      rows = scopedAllEmps.filter(function (e) { return e.HireDate >= dateRange.startDate && e.HireDate <= dateRange.endDate; }).map(function (e) {
        return { EmployeeCode: e.EmployeeCode, FullName: e.FullName, LocationName: getLocationName(e.LocationID), DepartmentName: getDeptName(e.DepartmentID), JobTitle: e.JobTitle, HireDate: e.HireDate, RecruitmentSource: e.RecruitmentSource, CurrentStatus: e.CurrentStatus };
      });
      columns = [{ key: 'EmployeeCode', label: 'Mã NS' }, { key: 'FullName', label: 'Họ tên' }, { key: 'LocationName', label: 'Cơ sở' }, { key: 'DepartmentName', label: 'Phòng ban' }, { key: 'JobTitle', label: 'Chức danh' }, { key: 'HireDate', label: 'Ngày nhận việc' }, { key: 'RecruitmentSource', label: 'Nguồn' }, { key: 'CurrentStatus', label: 'Trạng thái' }];
    } else if (reportId === 'RPT_12') {
      rows = scopedAllEmps.filter(function (e) { return (e.CurrentStatus === 'Resigned' || e.CurrentStatus === 'Terminated') && e.LastWorkingDate >= dateRange.startDate && e.LastWorkingDate <= dateRange.endDate; }).map(function (e) {
        return { EmployeeCode: e.EmployeeCode, FullName: e.FullName, LocationName: getLocationName(e.LocationID), DepartmentName: getDeptName(e.DepartmentID), HireDate: e.HireDate, LastWorkingDate: e.LastWorkingDate, CurrentStatus: e.CurrentStatus };
      });
      columns = [{ key: 'EmployeeCode', label: 'Mã NS' }, { key: 'FullName', label: 'Họ tên' }, { key: 'LocationName', label: 'Cơ sở' }, { key: 'DepartmentName', label: 'Phòng ban' }, { key: 'HireDate', label: 'Ngày nhận việc' }, { key: 'LastWorkingDate', label: 'Ngày nghỉ cuối' }, { key: 'CurrentStatus', label: 'Trạng thái' }];
    } else if (reportId === 'RPT_14') {
      rows = scopedAllEmps.filter(function (e) { return e.OfficialDate >= dateRange.startDate && e.OfficialDate <= dateRange.endDate; }).map(function (e) {
        return { EmployeeCode: e.EmployeeCode, FullName: e.FullName, LocationName: getLocationName(e.LocationID), HireDate: e.HireDate, OfficialDate: e.OfficialDate, JobTitle: e.JobTitle };
      });
      columns = [{ key: 'EmployeeCode', label: 'Mã NS' }, { key: 'FullName', label: 'Họ tên' }, { key: 'LocationName', label: 'Cơ sở' }, { key: 'HireDate', label: 'Ngày nhận việc' }, { key: 'OfficialDate', label: 'Ngày chính thức' }, { key: 'JobTitle', label: 'Chức danh' }];
    } else if (reportId === 'RPT_15') {
      rows = scopedAllEmps.filter(function (e) { return e.ProbationEndDate >= dateRange.startDate && e.ProbationEndDate <= dateRange.endDate; }).map(function (e) {
        return { EmployeeCode: e.EmployeeCode, FullName: e.FullName, LocationName: getLocationName(e.LocationID), ProbationStartDate: e.ProbationStartDate, ProbationEndDate: e.ProbationEndDate, CurrentStatus: e.CurrentStatus };
      });
      columns = [{ key: 'EmployeeCode', label: 'Mã NS' }, { key: 'FullName', label: 'Họ tên' }, { key: 'LocationName', label: 'Cơ sở' }, { key: 'ProbationStartDate', label: 'Bắt đầu TV' }, { key: 'ProbationEndDate', label: 'Kết thúc TV' }, { key: 'CurrentStatus', label: 'Trạng thái' }];
    } else if (reportId === 'RPT_17') {
      rows = scopeOps(APP_STORE.onboarding || []).filter(function (o) { const d = o.ActualStartDate || o.ExpectedStartDate; return d >= dateRange.startDate && d <= dateRange.endDate; }).map(function (o) {
        const e = empMap[o.EmployeeID] || {};
        return { OnboardingID: o.OnboardingID, EmployeeCode: e.EmployeeCode || '', FullName: e.FullName || o.EmployeeID, LocationName: getLocationName(o.LocationID), ExpectedStartDate: o.ExpectedStartDate, ActualStartDate: o.ActualStartDate, CompletionRate: (o.CompletionRate || 0) + '%', OnboardingStatus: o.OnboardingStatus };
      });
      columns = [{ key: 'OnboardingID', label: 'Mã' }, { key: 'EmployeeCode', label: 'Mã NS' }, { key: 'FullName', label: 'Họ tên' }, { key: 'LocationName', label: 'Cơ sở' }, { key: 'ExpectedStartDate', label: 'Dự kiến' }, { key: 'ActualStartDate', label: 'Thực tế' }, { key: 'CompletionRate', label: 'Hoàn thành' }, { key: 'OnboardingStatus', label: 'Trạng thái' }];
    } else {
      const targetTypes = reportId === 'RPT_13' ? ['Transfer', 'Department Change', 'Position Change', 'Location Transfer'] : (reportId === 'RPT_16' ? ['Salary Adjustment'] : ['Location Transfer']);
      rows = scopeOps(APP_STORE.movements || []).filter(function (m) { const d = m.EffectiveDate || m.MovementDate; return targetTypes.indexOf(m.MovementType) !== -1 && d >= dateRange.startDate && d <= dateRange.endDate; }).map(function (m) {
        const e = empMap[m.EmployeeID] || {};
        return { MovementID: m.MovementID, EmployeeCode: e.EmployeeCode || '', FullName: e.FullName || m.EmployeeID, LocationName: getLocationName(m.LocationID), MovementType: m.MovementType, PreviousValue: m.PreviousValue, NewValue: m.NewValue, EffectiveDate: m.EffectiveDate, ApprovalStatus: m.ApprovalStatus };
      });
      columns = [{ key: 'MovementID', label: 'Mã' }, { key: 'EmployeeCode', label: 'Mã NS' }, { key: 'FullName', label: 'Họ tên' }, { key: 'LocationName', label: 'Cơ sở' }, { key: 'MovementType', label: 'Loại' }, { key: 'PreviousValue', label: 'Trước' }, { key: 'NewValue', label: 'Sau' }, { key: 'EffectiveDate', label: 'Hiệu lực' }, { key: 'ApprovalStatus', label: 'Duyệt' }];
    }
    return { reportId: reportId, title: title, category: 'RECRUITMENT & MOVEMENT', formulaDescription: 'Tổng hợp biến động phát sinh trong kỳ ' + dateRange.startDate + ' đến ' + dateRange.endDate + '.', kpis: [{ label: 'Tổng bản ghi', value: rows.length }], chartData: groupCountLocal(rows, function (r) { return r.LocationName || 'N/A'; }), columns: columns, rows: rows };
  }

  // C. TURNOVER & RETENTION (RPT_19..RPT_26)
  if (reportId >= 'RPT_19' && reportId <= 'RPT_26') {
    const resignedInPeriod = scopedAllEmps.filter(function (e) { return (e.CurrentStatus === 'Resigned' || e.CurrentStatus === 'Terminated') && e.LastWorkingDate && e.LastWorkingDate >= dateRange.startDate && e.LastWorkingDate <= dateRange.endDate; });
    const avgHC = (startSnapshot.length + refSnapshot.length) / 2;
    const overallTurnover = avgHC > 0 ? Number(((resignedInPeriod.length / avgHC) * 100).toFixed(2)) : 0;
    const endIds = {}; refSnapshot.forEach(function (e) { endIds[e.EmployeeID] = true; });
    const retainedFromStart = startSnapshot.filter(function (e) { return endIds[e.EmployeeID]; }).length;
    const overallRetention = startSnapshot.length > 0 ? Number(((retainedFromStart / startSnapshot.length) * 100).toFixed(2)) : 100;

    let rows = [], columns = [], chartData = [];
    if (reportId === 'RPT_21' || reportId === 'RPT_22') {
      const keyFn = reportId === 'RPT_21' ? function (e) { return getLocationName(e.LocationID); } : function (e) { return getDeptName(e.DepartmentID); };
      const groups = {};
      startSnapshot.forEach(function (e) { const k = keyFn(e); if (!groups[k]) groups[k] = { s: 0, e: 0, r: 0 }; groups[k].s++; });
      refSnapshot.forEach(function (e) { const k = keyFn(e); if (!groups[k]) groups[k] = { s: 0, e: 0, r: 0 }; groups[k].e++; });
      resignedInPeriod.forEach(function (e) { const k = keyFn(e); if (!groups[k]) groups[k] = { s: 0, e: 0, r: 0 }; groups[k].r++; });
      rows = Object.keys(groups).map(function (k) {
        const g = groups[k]; const avg = (g.s + g.e) / 2;
        return { GroupName: k, StartHC: g.s, EndHC: g.e, AvgHC: avg, Resignations: g.r, TurnoverRate: (avg > 0 ? Number(((g.r / avg) * 100).toFixed(2)) : 0) + '%' };
      });
      chartData = rows.map(function (r) { return { label: r.GroupName, count: parseFloat(r.TurnoverRate) }; });
      columns = [{ key: 'GroupName', label: 'Nhóm' }, { key: 'StartHC', label: 'Đầu kỳ' }, { key: 'EndHC', label: 'Cuối kỳ' }, { key: 'AvgHC', label: 'Bình quân' }, { key: 'Resignations', label: 'Nghỉ việc' }, { key: 'TurnoverRate', label: 'Turnover (%)' }];
    } else if (reportId === 'RPT_25') {
      const offByEmp = {}; (APP_STORE.offboarding || []).forEach(function (o) { offByEmp[o.EmployeeID] = o; });
      rows = resignedInPeriod.map(function (e) {
        const o = offByEmp[e.EmployeeID] || {};
        return { EmployeeCode: e.EmployeeCode, FullName: e.FullName, LocationName: getLocationName(e.LocationID), LastWorkingDate: e.LastWorkingDate, ResignationType: o.ResignationType || e.CurrentStatus, ResignationReason: o.ResignationReason || 'Chưa ghi nhận' };
      });
      chartData = groupCountLocal(rows, function (r) { return r.ResignationReason; });
      columns = [{ key: 'EmployeeCode', label: 'Mã NS' }, { key: 'FullName', label: 'Họ tên' }, { key: 'LocationName', label: 'Cơ sở' }, { key: 'LastWorkingDate', label: 'Ngày nghỉ cuối' }, { key: 'ResignationType', label: 'Loại nghỉ' }, { key: 'ResignationReason', label: 'Lý do' }];
    } else if (reportId === 'RPT_26') {
      const periods = getMonthRangesLocal('12M', new Date(dateRange.endDate + 'T00:00:00'));
      rows = periods.map(function (p) {
        const s = scopeFilter(reconstructWorkforceAtDateLocal(allEmployees, historyRows, p.startDate));
        const e = scopeFilter(reconstructWorkforceAtDateLocal(allEmployees, historyRows, p.endDate));
        const res = scopedAllEmps.filter(function (emp) { return (emp.CurrentStatus === 'Resigned' || emp.CurrentStatus === 'Terminated') && emp.LastWorkingDate >= p.startDate && emp.LastWorkingDate <= p.endDate; }).length;
        const avg = (s.length + e.length) / 2;
        return { Period: p.label, AvgHeadcount: avg, Resignations: res, TurnoverRate: avg > 0 ? Number(((res / avg) * 100).toFixed(2)) : 0 };
      });
      chartData = rows.map(function (r) { return { label: r.Period, count: r.TurnoverRate }; });
      columns = [{ key: 'Period', label: 'Tháng' }, { key: 'AvgHeadcount', label: 'HC bình quân' }, { key: 'Resignations', label: 'Nghỉ việc' }, { key: 'TurnoverRate', label: 'Turnover (%)' }];
    } else {
      const targetList = reportId === 'RPT_24'
        ? resignedInPeriod.filter(function (e) { const m = calcSeniorityMonthsLocal(e.HireDate, new Date(e.LastWorkingDate + 'T00:00:00')); return m !== null && m <= 2; })
        : resignedInPeriod;
      rows = targetList.map(function (e) {
        const m = calcSeniorityMonthsLocal(e.HireDate, new Date(e.LastWorkingDate + 'T00:00:00'));
        return { EmployeeCode: e.EmployeeCode, FullName: e.FullName, LocationName: getLocationName(e.LocationID), DepartmentName: getDeptName(e.DepartmentID), HireDate: e.HireDate, LastWorkingDate: e.LastWorkingDate, SeniorityMonths: m !== null ? m : 0 };
      });
      chartData = reportId === 'RPT_23'
        ? groupCountLocal(rows, function (r) { return r.SeniorityMonths < 6 ? '< 6 tháng' : (r.SeniorityMonths < 12 ? '6 - 12 tháng' : '> 12 tháng'); })
        : groupCountLocal(rows, function (r) { return r.LocationName; });
      columns = [{ key: 'EmployeeCode', label: 'Mã NS' }, { key: 'FullName', label: 'Họ tên' }, { key: 'LocationName', label: 'Cơ sở' }, { key: 'DepartmentName', label: 'Phòng ban' }, { key: 'HireDate', label: 'Ngày nhận việc' }, { key: 'LastWorkingDate', label: 'Ngày nghỉ cuối' }, { key: 'SeniorityMonths', label: 'Thâm niên (tháng)' }];
    }
    return {
      reportId: reportId, title: title, category: 'RETENTION & TURNOVER',
      formulaDescription: 'Turnover = (Nghỉ việc / HC bình quân) × 100%. Retention = (Giữ chân từ đầu kỳ / HC đầu kỳ) × 100%.',
      kpis: [{ label: 'Turnover Rate', value: overallTurnover + '%' }, { label: 'Retention Rate', value: overallRetention + '%' }, { label: 'Nghỉ việc trong kỳ', value: resignedInPeriod.length }, { label: 'HC bình quân', value: avgHC }],
      chartData: chartData, columns: columns, rows: rows
    };
  }

  // D. COMPLIANCE (RPT_27..RPT_34)
  if (reportId >= 'RPT_27' && reportId <= 'RPT_34') {
    const todayStr = formatDateLocal(now);
    let rows = [], columns = [];
    if (reportId === 'RPT_27' || reportId === 'RPT_28') {
      const cutoff = formatDateLocal(new Date(now.getTime() + 30 * 86400000));
      const contracts = scopeOps(APP_STORE.contracts || []);
      const filtered = reportId === 'RPT_27'
        ? contracts.filter(function (c) { return c.ContractStatus === 'Active' && c.EndDate && c.EndDate >= todayStr && c.EndDate <= cutoff; })
        : contracts.filter(function (c) { return c.EndDate && c.EndDate < todayStr && c.ContractStatus !== 'Renewed' && c.ContractStatus !== 'Terminated'; });
      rows = filtered.map(function (c) { const e = empMap[c.EmployeeID] || {}; return { ContractNumber: c.ContractNumber, EmployeeCode: e.EmployeeCode || '', FullName: e.FullName || c.EmployeeID, LocationName: getLocationName(c.LocationID), ContractType: c.ContractType, StartDate: c.StartDate, EndDate: c.EndDate, RenewalStatus: c.RenewalStatus }; });
      columns = [{ key: 'ContractNumber', label: 'Số HĐ' }, { key: 'EmployeeCode', label: 'Mã NS' }, { key: 'FullName', label: 'Họ tên' }, { key: 'LocationName', label: 'Cơ sở' }, { key: 'ContractType', label: 'Loại HĐ' }, { key: 'StartDate', label: 'Bắt đầu' }, { key: 'EndDate', label: 'Kết thúc' }, { key: 'RenewalStatus', label: 'Gia hạn' }];
    } else if (reportId === 'RPT_29') {
      const cutoff = formatDateLocal(new Date(now.getTime() + 14 * 86400000));
      rows = scopedAllEmps.filter(function (e) { return e.CurrentStatus === 'Probation' && e.ProbationEndDate && e.ProbationEndDate <= cutoff; }).map(function (e) {
        return { EmployeeCode: e.EmployeeCode, FullName: e.FullName, LocationName: getLocationName(e.LocationID), DepartmentName: getDeptName(e.DepartmentID), ProbationStartDate: e.ProbationStartDate, ProbationEndDate: e.ProbationEndDate };
      });
      columns = [{ key: 'EmployeeCode', label: 'Mã NS' }, { key: 'FullName', label: 'Họ tên' }, { key: 'LocationName', label: 'Cơ sở' }, { key: 'DepartmentName', label: 'Phòng ban' }, { key: 'ProbationStartDate', label: 'Bắt đầu TV' }, { key: 'ProbationEndDate', label: 'Kết thúc TV' }];
    } else if (reportId === 'RPT_30') {
      rows = scopeOps(APP_STORE.documents || []).filter(function (d) { return d.IsRequired && d.DocumentStatus === 'Missing'; }).map(function (d) {
        const e = empMap[d.EmployeeID] || {};
        return { DocumentID: d.DocumentID, EmployeeCode: e.EmployeeCode || '', FullName: e.FullName || d.EmployeeID, LocationName: getLocationName(d.LocationID), DocumentType: d.DocumentType, DocumentName: d.DocumentName, DocumentStatus: d.DocumentStatus };
      });
      columns = [{ key: 'DocumentID', label: 'Mã' }, { key: 'EmployeeCode', label: 'Mã NS' }, { key: 'FullName', label: 'Họ tên' }, { key: 'LocationName', label: 'Cơ sở' }, { key: 'DocumentType', label: 'Loại TL' }, { key: 'DocumentName', label: 'Tên tài liệu' }, { key: 'DocumentStatus', label: 'Trạng thái' }];
    } else if (reportId === 'RPT_31') {
      rows = scopeOps(APP_STORE.onboarding || []).filter(function (o) { return o.OnboardingStatus !== 'Completed' && o.OnboardingStatus !== 'Cancelled'; }).map(function (o) {
        const e = empMap[o.EmployeeID] || {};
        return { OnboardingID: o.OnboardingID, EmployeeCode: e.EmployeeCode || '', FullName: e.FullName || o.EmployeeID, LocationName: getLocationName(o.LocationID), ActualStartDate: o.ActualStartDate || o.ExpectedStartDate, CompletionRate: (o.CompletionRate || 0) + '%', PendingItems: o.PendingItems };
      });
      columns = [{ key: 'OnboardingID', label: 'Mã' }, { key: 'EmployeeCode', label: 'Mã NS' }, { key: 'FullName', label: 'Họ tên' }, { key: 'LocationName', label: 'Cơ sở' }, { key: 'ActualStartDate', label: 'Bắt đầu' }, { key: 'CompletionRate', label: 'Tiến độ' }, { key: 'PendingItems', label: 'Tồn đọng' }];
    } else if (reportId === 'RPT_32' || reportId === 'RPT_33') {
      const cutoff = formatDateLocal(new Date(now.getTime() + 14 * 86400000));
      const leaves = scopeOps(APP_STORE.leaves || []).filter(function (l) { return l.LeaveType === 'Maternity Leave' && l.ApprovalStatus === 'Approved' && !l.ActualReturnDate; });
      const filtered = reportId === 'RPT_33' ? leaves.filter(function (l) { return l.ExpectedReturnDate && l.ExpectedReturnDate <= cutoff; }) : leaves;
      rows = filtered.map(function (l) { const e = empMap[l.EmployeeID] || {}; return { LeaveID: l.LeaveID, EmployeeCode: e.EmployeeCode || '', FullName: e.FullName || l.EmployeeID, LocationName: getLocationName(l.LocationID), MaternityStartDate: l.MaternityStartDate || l.StartDate, ExpectedReturnDate: l.ExpectedReturnDate, SocialInsuranceStatus: l.SocialInsuranceStatus }; });
      columns = [{ key: 'LeaveID', label: 'Mã' }, { key: 'EmployeeCode', label: 'Mã NS' }, { key: 'FullName', label: 'Họ tên' }, { key: 'LocationName', label: 'Cơ sở' }, { key: 'MaternityStartDate', label: 'Bắt đầu TS' }, { key: 'ExpectedReturnDate', label: 'Dự kiến đi làm' }, { key: 'SocialInsuranceStatus', label: 'BHXH' }];
    } else {
      rows = (APP_STORE.tasks || []).filter(function (t) { return (!filters.locationId || t.LocationID === filters.locationId) && t.TaskStatus !== 'Completed' && t.TaskStatus !== 'Cancelled' && t.DueDate && t.DueDate < todayStr; }).map(function (t) {
        return { TaskID: t.TaskID, LocationName: getLocationName(t.LocationID), TaskType: t.TaskType, TaskTitle: t.TaskTitle, AssignedTo: t.AssignedTo, DueDate: t.DueDate, Priority: t.Priority };
      });
      columns = [{ key: 'TaskID', label: 'Mã' }, { key: 'LocationName', label: 'Cơ sở' }, { key: 'TaskType', label: 'Loại việc' }, { key: 'TaskTitle', label: 'Tên công việc' }, { key: 'AssignedTo', label: 'Phụ trách' }, { key: 'DueDate', label: 'Hạn chót' }, { key: 'Priority', label: 'Ưu tiên' }];
    }
    return { reportId: reportId, title: title, category: 'CONTRACT & COMPLIANCE', formulaDescription: 'Cảnh báo tuân thủ và theo dõi hạn xử lý nghiệp vụ nhân sự.', kpis: [{ label: 'Tổng cần xử lý', value: rows.length }], chartData: groupCountLocal(rows, function (r) { return r.LocationName || 'N/A'; }), columns: columns, rows: rows };
  }

  // E. C&B AND PAYROLL (RPT_35..RPT_39)
  let rows = [], columns = [], kpis = [];
  if (reportId === 'RPT_37') {
    const sal = scopeOps(APP_STORE.salaryHistory || []).filter(function (s) { return s.EffectiveDate >= dateRange.startDate && s.EffectiveDate <= dateRange.endDate; });
    rows = sal.map(function (s) { const e = empMap[s.EmployeeID] || {}; return { SalaryHistoryID: s.SalaryHistoryID, EmployeeCode: e.EmployeeCode || '', FullName: e.FullName || s.EmployeeID, LocationName: getLocationName(s.LocationID), EffectiveDate: s.EffectiveDate, PreviousSalary: s.PreviousSalary, NewSalary: s.NewSalary, AdjustmentReason: s.AdjustmentReason, ApprovalStatus: s.ApprovalStatus }; });
    columns = [{ key: 'SalaryHistoryID', label: 'Mã' }, { key: 'EmployeeCode', label: 'Mã NS' }, { key: 'FullName', label: 'Họ tên' }, { key: 'LocationName', label: 'Cơ sở' }, { key: 'EffectiveDate', label: 'Hiệu lực' }, { key: 'PreviousSalary', label: 'Lương cũ' }, { key: 'NewSalary', label: 'Lương mới' }, { key: 'AdjustmentReason', label: 'Lý do' }, { key: 'ApprovalStatus', label: 'Duyệt' }];
    kpis = [{ label: 'Số lượt điều chỉnh', value: rows.length }];
  } else if (reportId === 'RPT_38') {
    const pm = scopeOps(APP_STORE.payrollMaster || []);
    rows = pm.map(function (p) {
      const e = empMap[p.EmployeeID] || {};
      const totalAllow = (Number(p.ResponsibilityAllowance) || 0) + (Number(p.MealAllowance) || 0) + (Number(p.PhoneAllowance) || 0) + (Number(p.TransportAllowance) || 0) + (Number(p.OtherAllowance) || 0);
      return { EmployeeCode: e.EmployeeCode || '', FullName: e.FullName || p.EmployeeID, LocationName: getLocationName(p.LocationID), BasicSalary: p.BasicSalary, ResponsibilityAllowance: p.ResponsibilityAllowance, MealAllowance: p.MealAllowance, PhoneAllowance: p.PhoneAllowance, TransportAllowance: p.TransportAllowance, TotalAllowances: totalAllow };
    });
    columns = [{ key: 'EmployeeCode', label: 'Mã NS' }, { key: 'FullName', label: 'Họ tên' }, { key: 'LocationName', label: 'Cơ sở' }, { key: 'BasicSalary', label: 'Lương CB' }, { key: 'ResponsibilityAllowance', label: 'PC Trách nhiệm' }, { key: 'MealAllowance', label: 'PC Ăn trưa' }, { key: 'PhoneAllowance', label: 'PC Điện thoại' }, { key: 'TransportAllowance', label: 'PC Đi lại' }, { key: 'TotalAllowances', label: 'Tổng phụ cấp' }];
    kpis = [{ label: 'Tổng hồ sơ lương', value: rows.length }];
  } else {
    let notes = scopeOps(APP_STORE.payrollNotes || []);
    if (filters.month) notes = notes.filter(function (n) { return Number(n.PayrollMonth) === Number(filters.month); });
    if (filters.year) notes = notes.filter(function (n) { return Number(n.PayrollYear) === Number(filters.year); });
    if (reportId === 'RPT_36') notes = notes.filter(function (n) { return !n.ProcessedInPayroll && n.ProcessingStatus !== 'Processed' && n.ProcessingStatus !== 'Cancelled'; });
    if (reportId === 'RPT_39') notes = notes.filter(function (n) { return (Number(n.AmountAddition) || 0) > 0 || (Number(n.AmountDeduction) || 0) > 0; });

    let sumAdd = 0, sumDed = 0;
    rows = notes.map(function (n) {
      const e = empMap[n.EmployeeID] || {};
      sumAdd += Number(n.AmountAddition) || 0; sumDed += Number(n.AmountDeduction) || 0;
      return { PayrollNoteID: n.PayrollNoteID, EmployeeCode: e.EmployeeCode || '', FullName: e.FullName || n.EmployeeID, LocationName: getLocationName(n.LocationID), Period: n.PayrollMonth + '/' + n.PayrollYear, NoteType: n.NoteType, AmountAddition: n.AmountAddition, AmountDeduction: n.AmountDeduction, ApprovalStatus: n.ApprovalStatus, ProcessingStatus: n.ProcessingStatus };
    });
    columns = [{ key: 'PayrollNoteID', label: 'Mã' }, { key: 'EmployeeCode', label: 'Mã NS' }, { key: 'FullName', label: 'Họ tên' }, { key: 'LocationName', label: 'Cơ sở' }, { key: 'Period', label: 'Kỳ lương' }, { key: 'NoteType', label: 'Loại lưu ý' }, { key: 'AmountAddition', label: 'Khoản cộng' }, { key: 'AmountDeduction', label: 'Khoản trừ' }, { key: 'ApprovalStatus', label: 'Duyệt' }, { key: 'ProcessingStatus', label: 'Xử lý' }];
    kpis = [{ label: 'Tổng ghi chú', value: rows.length }, { label: 'Tổng cộng', value: sumAdd }, { label: 'Tổng trừ', value: sumDed }];
  }
  return { reportId: reportId, title: title, category: 'C&B AND PAYROLL', formulaDescription: 'Báo cáo dữ liệu nền C&B và ghi chú tính lương thuộc phạm vi cơ sở.', kpis: kpis, chartData: groupCountLocal(rows, function (r) { return r.LocationName || 'N/A'; }), columns: columns, rows: rows };
}

function runSelectedReport() {
  const payload = getReportFilterPayload();
  const out = document.getElementById('report-output-area');
  if (!out) return;

  const rpt = computeLocalReport(payload.reportId, payload.filters);
  window._lastComputedReport = rpt;

  const kpiHtml = (rpt.kpis || []).map(function (k) {
    return '<div class="mini-kpi-box"><div class="mini-kpi-label">' + escapeHtml(k.label) + '</div><div class="mini-kpi-val">' + escapeHtml(typeof k.value === 'number' ? formatNumber(k.value) : k.value) + '</div></div>';
  }).join('');

  let tblHtml = '';
  if (!rpt.rows || rpt.rows.length === 0) tblHtml = renderEmptyState('Không có dữ liệu trong kỳ báo cáo đã chọn.');
  else {
    tblHtml = '<div class="table-wrap"><table class="data-table"><thead><tr>' +
      rpt.columns.map(function (c) { return '<th>' + escapeHtml(c.label) + '</th>'; }).join('') +
      '</tr></thead><tbody>' +
      rpt.rows.map(function (r) {
        return '<tr>' + rpt.columns.map(function (c) {
          const v = r[c.key];
          return '<td>' + escapeHtml(v !== undefined && v !== null && v !== '' ? v : '—') + '</td>';
        }).join('') + '</tr>';
      }).join('') +
      '</tbody></table></div>';
  }

  out.innerHTML =
    '<div class="card" style="margin-bottom:18px;">' +
      '<div class="card-header"><div><h3 class="card-title">' + escapeHtml(rpt.title) + '</h3><div class="card-subtitle">' + escapeHtml(rpt.formulaDescription || '') + '</div></div><span class="badge badge-info">' + escapeHtml(rpt.category) + '</span></div>' +
      '<div class="mini-kpi-strip" style="margin-top:0;margin-bottom:16px;">' + kpiHtml + '</div>' +
      (rpt.chartData && rpt.chartData.length > 0 ? '<div class="chart-box"><canvas id="chart-report-main"></canvas></div>' : '') +
    '</div>' +
    '<div class="card"><div class="card-header"><h3 class="card-title">Bảng dữ liệu chi tiết (' + rpt.rows.length + ' dòng)</h3></div>' + tblHtml + '</div>';

  if (rpt.chartData && rpt.chartData.length > 0) {
    destroyChart('rptMain');
    APP_STATE.charts.rptMain = new Chart(document.getElementById('chart-report-main'), {
      type: 'bar',
      data: {
        labels: rpt.chartData.slice(0, 15).map(function (d) { return d.label; }),
        datasets: [{ label: rpt.title, data: rpt.chartData.slice(0, 15).map(function (d) { return d.count; }), backgroundColor: '#4B7863', borderRadius: 6 }]
      },
      options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } }, scales: { x: { grid: { display: false } }, y: { beginAtZero: true } } }
    });
  }
  refreshIcons();
}

function exportActiveReport(fmt) {
  if (!window._lastComputedReport) return;
  const rpt = window._lastComputedReport;
  exportRowsToFile({
    fileName: 'HRIS_' + rpt.reportId + '_' + formatDateLocal(new Date()),
    columns: rpt.columns,
    rows: rpt.rows
  }, fmt);
  showToast('Đã xuất báo cáo.', 'success');
}

/* ============================================================================
 * 13. MODULE 07 - SYSTEM ADMINISTRATION (USERS, REVEAL PWD, ROLES, ORG, AUDIT, CONFIG)
 * ============================================================================ */
function renderAdminView(params) {
  if (params && params.subTab) APP_STATE.adminSubTab = params.subTab;
  document.getElementById('page-title').textContent = 'Quản trị Hệ thống & Phân quyền';
  document.getElementById('page-subtitle').textContent = 'Quản lý tài khoản cơ sở, vai trò, cơ cấu tổ chức, cấu hình và nhật ký Audit Log';

  const tabs = [
    { id: 'users', label: 'Tài khoản đăng nhập', visible: canPerm('USERS', 'CanView') },
    { id: 'roles', label: 'Ma trận Vai trò', visible: canPerm('USERS', 'CanView') },
    { id: 'org', label: 'Công ty / Cơ sở / Phòng ban', visible: canPerm('ADMIN', 'CanView') },
    { id: 'audit', label: 'Audit Log', visible: canPerm('AUDIT_LOG', 'CanView') },
    { id: 'config', label: 'Cấu hình Hệ thống', visible: APP_STATE.session.scope.isAllLocations }
  ].filter(function (t) { return t.visible; });

  if (!tabs.some(function (t) { return t.id === APP_STATE.adminSubTab; }) && tabs.length > 0) {
    APP_STATE.adminSubTab = tabs[0].id;
  }

  document.getElementById('view-container').innerHTML = '<div class="subnav-tabs">' +
    tabs.map(function (t) {
      return '<button class="subnav-tab' + (APP_STATE.adminSubTab === t.id ? ' active' : '') + '" onclick="APP_STATE.adminSubTab=\'' + t.id + '\';renderAdminView()">' + t.label + '</button>';
    }).join('') +
    '</div><div id="admin-tab-body"></div>';

  if (APP_STATE.adminSubTab === 'users') renderAdminUsersTab();
  else if (APP_STATE.adminSubTab === 'roles') renderAdminRolesTab();
  else if (APP_STATE.adminSubTab === 'org') renderAdminOrgTab();
  else if (APP_STATE.adminSubTab === 'audit') renderAdminAuditTab();
  else if (APP_STATE.adminSubTab === 'config') renderAdminConfigTab();
}

async function renderAdminUsersTab() {
  if (canPerm('USERS', 'CanCreate')) {
    document.getElementById('page-primary-actions').innerHTML = '<button class="btn btn-primary" onclick="openUserFormModal()"><i data-lucide="user-plus" width="15" height="15"></i> Tạo tài khoản mới</button>';
  }
  const el = document.getElementById('admin-tab-body');
  el.innerHTML = '<div class="card"><div class="skeleton" style="height:240px;"></div></div>';
  try {
    const res = await callApi('LIST_USERS', { pageSize: 100 }, { silent: true });
    window._adminUsersMap = {};
    (res.items || []).forEach(function (u) { window._adminUsersMap[u.UserID] = u; });

    const isSuper = APP_STATE.session.scope.isAllLocations;
    let html = '<div class="card"><div class="table-wrap"><table class="data-table"><thead><tr>' +
      '<th>Mã TK</th><th>Tên đăng nhập</th><th>Tên hiển thị</th><th>Loại</th><th>Vai trò</th><th>Cơ sở gắn</th><th>Trạng thái</th><th>Đăng nhập cuối</th><th style="text-align:right;">Thao tác</th>' +
      '</tr></thead><tbody>';

    (res.items || []).forEach(function (u) {
      html += '<tr><td>' + escapeHtml(u.UserID) + '</td><td><strong>' + escapeHtml(u.Username) + '</strong></td><td>' + escapeHtml(u.DisplayName) + '</td>' +
        '<td>' + escapeHtml(u.AccountType) + '</td><td><span class="badge badge-info">' + escapeHtml(u.Role) + '</span></td>' +
        '<td>' + escapeHtml(u.AccountType === 'ADMIN' ? 'Toàn hệ thống' : getLocationName(u.PrimaryLocationID)) + '</td>' +
        '<td>' + (u.IsActive ? '<span class="badge badge-success">Hoạt động</span>' : '<span class="badge badge-danger">Đã khóa</span>') + '</td>' +
        '<td>' + escapeHtml(u.LastLoginAt || '—') + '</td>' +
        '<td style="text-align:right;white-space:nowrap;">';
      if (isSuper) {
        html += '<button class="btn btn-ghost btn-sm" title="Xem mật khẩu (Super Admin)" onclick="openRevealPasswordModal(\'' + u.UserID + '\',\'' + escapeHtml(u.Username) + '\')"><i data-lucide="eye" width="14" height="14"></i></button>';
      }
      if (canPerm('USERS', 'CanEdit')) {
        html += '<button class="btn btn-ghost btn-sm" title="Đặt lại mật khẩu" onclick="openResetPasswordModal(\'' + u.UserID + '\',\'' + escapeHtml(u.Username) + '\')"><i data-lucide="key" width="14" height="14"></i></button>';
        html += '<button class="btn btn-ghost btn-sm" title="Sửa quyền & thông tin" onclick="openUserFormModal(\'' + u.UserID + '\')"><i data-lucide="pencil" width="14" height="14"></i></button>';
        html += '<button class="btn btn-ghost btn-sm" onclick="toggleUserActive(\'' + u.UserID + '\',' + (!u.IsActive) + ')">' + (u.IsActive ? 'Khóa' : 'Mở') + '</button>';
      }
      html += '</td></tr>';
    });
    html += '</tbody></table></div></div>';
    el.innerHTML = html;
    refreshIcons();
  } catch (e) { el.innerHTML = '<div class="card">' + renderEmptyState(e.message) + '</div>'; }
}

function openUserFormModal(userId) {
  const u = userId ? (window._adminUsersMap && window._adminUsersMap[userId]) || {} : {};
  const acc = (u.locationAccess && u.locationAccess[0]) || {};
  const roles = ['SUPER_ADMIN', 'SYSTEM_ADMIN', 'HR_ADMIN', 'HR_EXECUTIVE', 'CB_SPECIALIST', 'HR_MANAGER', 'LOCATION_MANAGER', 'VIEWER'];
  const locs = APP_STATE.config.locations || [];

  const body = '<div class="form-grid">' +
    '<div class="form-group"><label class="form-label">Tên đăng nhập <span class="req">*</span></label><input id="uf-username" class="form-control" value="' + escapeHtml(u.Username || '') + '"></div>' +
    '<div class="form-group"><label class="form-label">Tên hiển thị <span class="req">*</span></label><input id="uf-display" class="form-control" value="' + escapeHtml(u.DisplayName || '') + '"></div>' +
    '<div class="form-group"><label class="form-label">Loại tài khoản</label><select id="uf-type" class="form-control"><option value="LOCATION"' + (u.AccountType !== 'ADMIN' ? ' selected' : '') + '>LOCATION (Tài khoản Cơ sở)</option><option value="ADMIN"' + (u.AccountType === 'ADMIN' ? ' selected' : '') + '>ADMIN (Quản trị)</option></select></div>' +
    '<div class="form-group"><label class="form-label">Vai trò nghiệp vụ</label><select id="uf-role" class="form-control">' + roles.map(function (r) { return '<option' + ((u.Role || 'HR_EXECUTIVE') === r ? ' selected' : '') + '>' + r + '</option>'; }).join('') + '</select></div>' +
    '<div class="form-group"><label class="form-label">Cơ sở chính (bắt buộc cho LOCATION)</label><select id="uf-loc" class="form-control">' + buildSelectOptions(locs, 'LocationID', 'LocationName', u.PrimaryLocationID, '-- Không gắn cơ sở (chỉ ADMIN) --') + '</select></div>' +
    '<div class="form-group"><label class="form-label">' + (userId ? 'Mật khẩu mới (để trống nếu giữ nguyên)' : 'Mật khẩu ban đầu *') + '</label><input type="password" id="uf-pwd" class="form-control"></div>' +
    '<div class="form-group col-span-2"><label style="display:flex;align-items:center;gap:8px;"><input type="checkbox" id="uf-mustchg"' + ((userId ? u.MustChangePassword : true) ? ' checked' : '') + '> Bắt buộc đổi mật khẩu ở lần đăng nhập kế tiếp</label></div>' +
    '</div><div style="border-top:1px solid var(--border-subtle);padding-top:14px;margin-top:6px;"><div style="font-weight:700;font-size:13px;margin-bottom:10px;">Phân quyền chi tiết tại cơ sở (USER_LOCATION_ACCESS)</div><div class="form-grid-3">' +
    [
      ['CanView', 'Được xem', true], ['CanCreate', 'Được thêm', true], ['CanEdit', 'Được sửa', true],
      ['CanDelete', 'Được xóa', false], ['CanExport', 'Được xuất', true], ['CanManageEmployees', 'QL Nhân viên', true],
      ['CanManageContracts', 'QL Hợp đồng', true], ['CanManageLeave', 'QL Nghỉ chế độ', true], ['CanManageOnboarding', 'QL Onboarding', true],
      ['CanManageOffboarding', 'QL Offboarding', true], ['CanManagePayroll', 'QL Lương (C&B)', false], ['CanManageEmployeeRelations', 'QL Quan hệ LĐ', false]
    ].map(function (chk) {
      const isChecked = userId ? Boolean(acc[chk[0]]) : chk[2];
      return '<label style="display:flex;align-items:center;gap:6px;font-size:12px;"><input type="checkbox" id="uf-perm-' + chk[0] + '"' + (isChecked ? ' checked' : '') + '> ' + chk[1] + '</label>';
    }).join('') + '</div></div>';

  openModal(userId ? 'Cập nhật Tài khoản' : 'Tạo Tài khoản Cơ sở / Quản trị', body,
    '<button class="btn btn-secondary" onclick="closeModal()">Hủy</button><button class="btn btn-primary" onclick="submitUserForm(\'' + (userId || '') + '\')">Lưu tài khoản</button>', 'lg');
}

async function submitUserForm(userId) {
  const accType = document.getElementById('uf-type').value;
  const locId = document.getElementById('uf-loc').value;
  const pwd = document.getElementById('uf-pwd').value;
  if (!userId && !pwd) return showToast('Vui lòng nhập mật khẩu ban đầu.', 'error');
  if (accType === 'LOCATION' && !locId) return showToast('Tài khoản cơ sở bắt buộc chọn Mã cơ sở chính.', 'error');

  const permKeys = ['CanView', 'CanCreate', 'CanEdit', 'CanDelete', 'CanExport', 'CanManageEmployees', 'CanManageContracts', 'CanManageLeave', 'CanManageOnboarding', 'CanManageOffboarding', 'CanManagePayroll', 'CanManageEmployeeRelations'];
  const locAccessItem = { LocationID: locId, IsActive: true };
  permKeys.forEach(function (k) { locAccessItem[k] = document.getElementById('uf-perm-' + k).checked; });

  try {
    await callApi('SAVE_USER', {
      user: {
        UserID: userId || undefined,
        Username: document.getElementById('uf-username').value.trim(),
        DisplayName: document.getElementById('uf-display').value.trim(),
        AccountType: accType,
        Role: document.getElementById('uf-role').value,
        PrimaryLocationID: locId,
        PasswordPlaintext: pwd || undefined,
        MustChangePassword: document.getElementById('uf-mustchg').checked
      },
      locationAccess: locId ? [locAccessItem] : []
    });
    closeModal();
    showToast('Đã lưu tài khoản và đồng bộ phân quyền tức thời!', 'success');
    renderAdminUsersTab();
  } catch (e) { showToast(e.message, 'error'); }
}

function openResetPasswordModal(userId, username) {
  const body = '<p style="font-size:13px;margin-top:0;">Đặt lại mật khẩu cho tài khoản <strong>' + escapeHtml(username) + '</strong>. Phiên đang hoạt động của tài khoản sẽ bị thu hồi ngay.</p>' +
    '<div class="form-group"><label class="form-label">Mật khẩu mới *</label><input type="password" id="rp-pwd" class="form-control" minlength="8"></div>' +
    '<label style="display:flex;align-items:center;gap:8px;font-size:13px;"><input type="checkbox" id="rp-must" checked> Bắt buộc đổi mật khẩu khi đăng nhập lại</label>';
  openModal('Đặt lại mật khẩu', body, '<button class="btn btn-secondary" onclick="closeModal()">Hủy</button><button class="btn btn-primary" onclick="submitResetPassword(\'' + userId + '\')">Xác nhận đặt lại</button>', 'sm');
}
async function submitResetPassword(userId) {
  try {
    await callApi('RESET_USER_PASSWORD', { userId: userId, newPassword: document.getElementById('rp-pwd').value, mustChangePassword: document.getElementById('rp-must').checked });
    closeModal();
    showToast('Đã đặt lại mật khẩu và thu hồi phiên cũ.', 'success');
  } catch (e) { showToast(e.message, 'error'); }
}

function openRevealPasswordModal(userId, username) {
  const body = '<div class="auth-error" style="background:var(--warning-bg);color:var(--warning-text);">Thao tác này chỉ dành cho Super Admin và sẽ được ghi nhận vào Audit Log.</div>' +
    '<div class="form-group"><label class="form-label">Xác thực lại mật khẩu Super Admin của bạn *</label><input type="password" id="rv-admin-pwd" class="form-control"></div>' +
    '<div class="form-group"><label class="form-label">Lý do xem mật khẩu</label><input type="text" id="rv-reason" class="form-control" placeholder="VD: Cấp lại thông tin đăng nhập cho cơ sở"></div>' +
    '<div id="rv-result" class="hidden" style="padding:12px;background:var(--bg-surface-alt);border-radius:12px;margin-top:10px;"></div>';
  openModal('Xem mật khẩu tài khoản: ' + username, body, '<button class="btn btn-secondary" onclick="closeModal()">Đóng</button><button class="btn btn-primary" onclick="submitRevealPassword(\'' + userId + '\')">Xác thực & Hiển thị</button>', 'sm');
}
async function submitRevealPassword(userId) {
  try {
    const res = await callApi('REVEAL_USER_PASSWORD', {
      userId: userId,
      adminPassword: document.getElementById('rv-admin-pwd').value,
      reason: document.getElementById('rv-reason').value.trim()
    });
    const box = document.getElementById('rv-result');
    box.innerHTML = '<div style="font-size:12px;color:var(--text-muted);">Mật khẩu hiện tại của <strong>' + escapeHtml(res.Username) + '</strong>:</div>' +
      '<div style="font-size:16px;font-weight:700;margin-top:4px;font-family:monospace;">' + escapeHtml(res.PasswordPlaintext) + '</div>';
    box.classList.remove('hidden');
    document.getElementById('rv-admin-pwd').value = '';
  } catch (e) { showToast(e.message, 'error'); }
}

async function toggleUserActive(userId, active) {
  try {
    await callApi('TOGGLE_USER_STATUS', { userId: userId, isActive: active });
    showToast(active ? 'Đã kích hoạt tài khoản.' : 'Đã vô hiệu hóa và thu hồi phiên đăng nhập.', 'success');
    renderAdminUsersTab();
  } catch (e) { showToast(e.message, 'error'); }
}

async function renderAdminRolesTab() {
  document.getElementById('page-primary-actions').innerHTML = APP_STATE.session.scope.isAllLocations
    ? '<button class="btn btn-primary" onclick="saveRoleMatrix()"><i data-lucide="save" width="15" height="15"></i> Lưu Ma trận quyền</button>' : '';
  const el = document.getElementById('admin-tab-body');
  const res = await callApi('GET_ROLES_PERMISSIONS', {}, { silent: true });
  const rows = res.rolePermissions || [];
  window._roleMatrixRows = rows;
  const isSuper = APP_STATE.session.scope.isAllLocations;

  let html = '<div class="card"><div class="table-wrap"><table class="data-table"><thead><tr><th>Vai trò</th><th>Phân hệ</th><th>Xem</th><th>Thêm</th><th>Sửa</th><th>Xóa</th><th>Xuất</th></tr></thead><tbody>';
  rows.forEach(function (r, idx) {
    const dis = (!isSuper || r.RoleID === 'SUPER_ADMIN') ? ' disabled' : '';
    html += '<tr><td><strong>' + escapeHtml(r.RoleID) + '</strong></td><td>' + escapeHtml(r.ModuleName) + '</td>' +
      ['CanView', 'CanCreate', 'CanEdit', 'CanDelete', 'CanExport'].map(function (f) {
        return '<td><input type="checkbox" class="rm-chk" data-idx="' + idx + '" data-field="' + f + '"' + (r[f] ? ' checked' : '') + dis + '></td>';
      }).join('') + '</tr>';
  });
  el.innerHTML = html + '</tbody></table></div></div>';
  refreshIcons();
}

async function saveRoleMatrix() {
  const rows = window._roleMatrixRows || [];
  document.querySelectorAll('.rm-chk').forEach(function (chk) {
    const idx = parseInt(chk.getAttribute('data-idx'), 10);
    const field = chk.getAttribute('data-field');
    if (rows[idx]) rows[idx][field] = chk.checked;
  });
  try {
    await callApi('SAVE_ROLES_PERMISSIONS', { permissions: rows });
    showToast('Đã lưu ma trận phân quyền!', 'success');
  } catch (e) { showToast(e.message, 'error'); }
}

function renderAdminOrgTab() {
  const isSuper = APP_STATE.session.scope.isAllLocations;
  const el = document.getElementById('admin-tab-body');
  const cfg = APP_STATE.config;
  el.innerHTML =
    '<div class="form-grid">' +
      '<div class="card"><div class="card-header"><h3 class="card-title">Công ty / Pháp nhân (' + cfg.companies.length + ')</h3>' +
        (isSuper ? '<button class="btn btn-primary btn-sm" onclick="openOrgModal(\'COMPANY\')">+ Thêm</button>' : '') + '</div>' +
        renderSimpleOrgList(cfg.companies, 'CompanyCode', 'CompanyName', 'COMPANY', 'CompanyID', isSuper) +
      '</div>' +
      '<div class="card"><div class="card-header"><h3 class="card-title">Cơ sở làm việc (' + cfg.locations.length + ')</h3>' +
        (isSuper ? '<button class="btn btn-primary btn-sm" onclick="openOrgModal(\'LOCATION\')">+ Thêm</button>' : '') + '</div>' +
        renderSimpleOrgList(cfg.locations, 'LocationCode', 'LocationName', 'LOCATION', 'LocationID', isSuper) +
      '</div>' +
      '<div class="card"><div class="card-header"><h3 class="card-title">Phòng ban (' + cfg.departments.length + ')</h3>' +
        '<button class="btn btn-primary btn-sm" onclick="openOrgModal(\'DEPARTMENT\')">+ Thêm</button></div>' +
        renderSimpleOrgList(cfg.departments, 'DepartmentID', 'DepartmentName', 'DEPARTMENT', 'DepartmentID', true) +
      '</div>' +
      '<div class="card"><div class="card-header"><h3 class="card-title">Vị trí công việc (' + cfg.positions.length + ')</h3>' +
        '<button class="btn btn-primary btn-sm" onclick="openOrgModal(\'POSITION\')">+ Thêm</button></div>' +
        renderSimpleOrgList(cfg.positions, 'JobGrade', 'PositionName', 'POSITION', 'PositionID', true) +
      '</div>' +
    '</div>';
}

function renderSimpleOrgList(items, codeKey, nameKey, entityType, idKey, canEdit) {
  if (!items.length) return renderEmptyState('Chưa có dữ liệu.');
  return items.map(function (it) {
    return '<div style="display:flex;justify-content:space-between;align-items:center;padding:9px 10px;border-bottom:1px solid var(--border-subtle);">' +
      '<div><strong>' + escapeHtml(it[nameKey]) + '</strong> <span style="font-size:12px;color:var(--text-muted);">(' + escapeHtml(it[codeKey] || it[idKey]) + ')</span></div>' +
      (canEdit ? '<button class="btn btn-ghost btn-sm" style="color:var(--danger-text);" onclick="deleteOrgEntity(\'' + entityType + '\',\'' + it[idKey] + '\')">Xóa</button>' : '') +
    '</div>';
  }).join('');
}

function openOrgModal(entityType) {
  let body = '';
  if (entityType === 'COMPANY') {
    body = '<div class="form-group"><label class="form-label">Mã viết tắt *</label><input id="org-c1" class="form-control"></div>' +
      '<div class="form-group"><label class="form-label">Tên công ty *</label><input id="org-c2" class="form-control"></div>' +
      '<div class="form-group"><label class="form-label">Mã số thuế</label><input id="org-c3" class="form-control"></div>';
  } else if (entityType === 'LOCATION') {
    body = '<div class="form-group"><label class="form-label">Mã cơ sở *</label><input id="org-c1" class="form-control" placeholder="VD: HN01"></div>' +
      '<div class="form-group"><label class="form-label">Tên cơ sở *</label><input id="org-c2" class="form-control" placeholder="VD: Cơ sở Hà Nội"></div>' +
      '<div class="form-group"><label class="form-label">Công ty</label><select id="org-c3" class="form-control">' + buildSelectOptions(APP_STATE.config.companies, 'CompanyID', 'CompanyName', '') + '</select></div>';
  } else if (entityType === 'DEPARTMENT') {
    body = '<div class="form-group"><label class="form-label">Tên phòng ban *</label><input id="org-c2" class="form-control"></div>' +
      '<div class="form-group"><label class="form-label">Cơ sở</label><select id="org-c3" class="form-control">' + buildSelectOptions(APP_STATE.session.scope.allowedLocations, 'LocationID', 'LocationName', '', '-- Dùng chung --') + '</select></div>';
  } else {
    body = '<div class="form-group"><label class="form-label">Tên vị trí *</label><input id="org-c2" class="form-control"></div>' +
      '<div class="form-group"><label class="form-label">Ngạch/bậc</label><input id="org-c1" class="form-control"></div>';
  }
  openModal('Thêm ' + entityType, body, '<button class="btn btn-secondary" onclick="closeModal()">Hủy</button><button class="btn btn-primary" onclick="submitOrgEntity(\'' + entityType + '\')">Lưu</button>', 'sm');
}

async function submitOrgEntity(entityType) {
  const c1 = document.getElementById('org-c1') ? document.getElementById('org-c1').value.trim() : '';
  const c2 = document.getElementById('org-c2') ? document.getElementById('org-c2').value.trim() : '';
  const c3 = document.getElementById('org-c3') ? document.getElementById('org-c3').value.trim() : '';
  if (!c2) return showToast('Vui lòng nhập tên.', 'error');

  const data = {};
  if (entityType === 'COMPANY') { data.CompanyCode = c1; data.CompanyName = c2; data.TaxCode = c3; }
  else if (entityType === 'LOCATION') { data.LocationCode = c1; data.LocationName = c2; data.CompanyID = c3; }
  else if (entityType === 'DEPARTMENT') { data.DepartmentName = c2; data.LocationID = c3; }
  else { data.PositionName = c2; data.JobGrade = c1; }

  try {
    await callApi('SAVE_ORG_ENTITY', { entityType: entityType, data: data });
    closeModal();
    APP_STATE.config = await callApi('GET_CONFIG_DATA', {}, { silent: true });
    APP_STATE.session = await callApi('GET_SESSION_INFO', {}, { silent: true });
    renderLocationScopeSelector();
    renderAdminOrgTab();
    showToast('Đã lưu danh mục tổ chức.', 'success');
  } catch (e) { showToast(e.message, 'error'); }
}

async function deleteOrgEntity(entityType, id) {
  const ok = await showConfirmDialog('Xóa danh mục', 'Xác nhận xóa mục "' + id + '"?', 'Xóa', true);
  if (!ok) return;
  try {
    await callApi('DELETE_ORG_ENTITY', { entityType: entityType, id: id });
    APP_STATE.config = await callApi('GET_CONFIG_DATA', {}, { silent: true });
    renderAdminOrgTab();
    showToast('Đã xóa.', 'success');
  } catch (e) { showToast(e.message, 'error'); }
}

async function renderAdminAuditTab() {
  const el = document.getElementById('admin-tab-body');
  el.innerHTML = '<div class="card"><div class="toolbar"><div class="toolbar-filters">' +
    '<input type="text" id="audit-search" class="filter-input" placeholder="Tìm username, hành động, mã...">' +
    '<select id="audit-res" class="filter-input"><option value="">Tất cả kết quả</option><option value="SUCCESS">SUCCESS</option><option value="DENIED">DENIED</option></select>' +
    '</div><button class="btn btn-secondary btn-sm" onclick="fetchAuditTable()">Lọc</button></div><div id="audit-table-wrap"></div></div>';
  fetchAuditTable();
}

async function fetchAuditTable() {
  const res = await callApi('GET_AUDIT_LOGS', {
    search: document.getElementById('audit-search').value.trim(),
    result: document.getElementById('audit-res').value,
    locationId: getActiveLocationParam() === 'ALL' ? '' : getActiveLocationParam(),
    pageSize: 40
  }, { silent: true });
  const items = res.items || [];
  document.getElementById('audit-table-wrap').innerHTML = !items.length ? renderEmptyState('Chưa có nhật ký.') :
    '<div class="table-wrap"><table class="data-table"><thead><tr><th>Thời gian</th><th>Tài khoản</th><th>Hành động</th><th>Phân hệ</th><th>Mã bản ghi</th><th>Cơ sở</th><th>Kết quả</th></tr></thead><tbody>' +
    items.map(function (l) {
      return '<tr><td style="white-space:nowrap;">' + escapeHtml(l.Timestamp) + '</td><td><strong>' + escapeHtml(l.AccountUsername) + '</strong></td>' +
        '<td>' + escapeHtml(l.Action) + '</td><td>' + escapeHtml(l.Module) + '</td><td>' + escapeHtml(l.RecordID || '—') + '</td>' +
        '<td>' + escapeHtml(l.LocationID || '—') + '</td><td>' + getStatusBadge(l.Result === 'SUCCESS' ? 'Completed' : 'Rejected') + '</td></tr>';
    }).join('') + '</tbody></table></div>';
}

function renderAdminConfigTab() {
  const cfgs = APP_STATE.config.systemConfig || [];
  document.getElementById('page-primary-actions').innerHTML = '<button class="btn btn-primary" onclick="saveSystemConfigs()">Lưu cấu hình</button>';
  document.getElementById('admin-tab-body').innerHTML = '<div class="card"><div class="table-wrap"><table class="data-table"><thead><tr><th>Khóa cấu hình</th><th>Giá trị</th><th>Mô tả</th></tr></thead><tbody>' +
    cfgs.map(function (c) {
      return '<tr><td><strong>' + escapeHtml(c.ConfigKey) + '</strong></td>' +
        '<td><input class="form-control cfg-val-input" data-key="' + escapeHtml(c.ConfigKey) + '" value="' + escapeHtml(c.ConfigValue) + '"></td>' +
        '<td style="color:var(--text-secondary);">' + escapeHtml(c.Description) + '</td></tr>';
    }).join('') + '</tbody></table></div></div>';
}

async function saveSystemConfigs() {
  const list = [];
  document.querySelectorAll('.cfg-val-input').forEach(function (inp) {
    list.push({ ConfigKey: inp.getAttribute('data-key'), ConfigValue: inp.value.trim() });
  });
  try {
    await callApi('SAVE_SYSTEM_CONFIG', { configs: list });
    APP_STATE.config = await callApi('GET_CONFIG_DATA', {}, { silent: true });
    showToast('Đã lưu cấu hình hệ thống.', 'success');
  } catch (e) { showToast(e.message, 'error'); }
}

document.addEventListener('DOMContentLoaded', initApp);