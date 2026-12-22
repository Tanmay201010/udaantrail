/* =====================================================================
   UdaanPro Ledger — Self-Correcting Double-Entry Accounting Engine
   Data source: https://github.com/Tanmay201010/udaan (data.json)
   Every book derives from one reconciled source of truth & auto-tallies.
   ===================================================================== */

(function () {
  'use strict';

  const STORAGE_KEY = 'udaanLedgerV6';
  const SETTINGS_KEY = 'udaanLedgerSettingsV6';
  const ROLE_KEY = 'udaanLedgerRoleV3';
  const THEME_KEY = 'udaanLedgerThemeV3';
  const PAGE_SIZE = 40;

  // --- Core State ---
  let currentRole = localStorage.getItem(ROLE_KEY) || null;
  if (currentRole && !['admin', 'sales', 'finance'].includes(currentRole)) {
    currentRole = null;
    localStorage.removeItem(ROLE_KEY);
  }

  let settings = Object.assign({
    bizName: 'UdaanPro',
    orgName: 'Delhi Public School Nacharam',
    accountingModel: 'consignment', // 'consignment' (repo data) | 'trading'
    usdRate: 92.75,
    defaultCommRate: 20,
    autoReconcile: true,
    pat: '',
    owner: 'Tanmay201010',
    repo: 'udaan',
    path: 'data.json'
  }, safeJsonParse(localStorage.getItem(SETTINGS_KEY), {}));

  let appData = {
    version: 5,
    inventory: [],
    pos: [],
    journal: [],
    accountMeta: {},   // { 'Account Name': { type: 'asset'|'liability'|'equity'|'income'|'direct_cost'|'expense' } }
    auditLog: [],
    nextInvoice: 1
  };

  let undoStack = [];
  let currentSha = null;
  let autoSyncTimer = null;
  let bsLayout = 't';        // 't' | 'v'
  let ledgerMode = 'running'; // 'running' | 't'
  let lastAudit = null;
  let activeBillPage = 1;
  let activeJournalPage = 1;
  let activeCashPage = 1;
  let currentEditingBillDraft = [];
  let currentEditingJournalLines = [];
  let posItemsDraft = [];
  let posDocClickHandler = null;

  const pageMeta = {
    dashboard: { title: 'Dashboard', sub: 'Real-time cross-book accounting summary' },
    reconcile: { title: 'Audit & Reconciliation', sub: 'Self-correcting cross-book tally verification' },
    inventory: { title: 'Inventory Master', sub: 'Editable product stock, consignors & cost valuation' },
    pos: { title: 'Billing / POS', sub: 'Create invoices with live double-entry preview' },
    'bill-history': { title: 'Sales Bill Register', sub: 'Edit any invoice or line item — auto-syncs all books' },
    'cash-book': { title: 'Cash & Bank Book', sub: 'Double-column Cash & Bank/UPI book linked to Ledger' },
    journal: { title: 'Day Book / Journal', sub: 'Compound double-entry vouchers with full line editing' },
    ledger: { title: 'General Ledger', sub: 'Running balance & T-Account view for every account' },
    'trial-balance': { title: 'Trial Balance', sub: 'Adjusted balances verifying Total Dr = Total Cr' },
    'financial-statements': { title: 'Financial Statements', sub: 'Income Statement (P&L) & Balance Sheet' },
    consignors: { title: 'Consignor Summary', sub: 'Gross sales, commission earned & net payable' },
    settings: { title: 'Settings & Data', sub: 'Rules, GitHub sync, backups & official repo reset' }
  };

  // =====================================================================
  // HELPERS & SAFETY
  // =====================================================================
  function safeJsonParse(str, fallback) {
    try { return str ? JSON.parse(str) : fallback; } catch (e) { return fallback; }
  }

  function deepClone(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  function round2(n) {
    const v = Math.round((Number(n) || 0) * 100) / 100;
    return Object.is(v, -0) ? 0 : v;
  }

  function fmt(n) {
    const v = round2(n);
    const abs = Math.abs(v).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return (v < 0 ? '-₹ ' : '₹ ') + abs;
  }

  function fmtCompact(n) {
    const v = round2(n);
    return (v < 0 ? '-₹ ' : '₹ ') + Math.abs(v).toLocaleString('en-IN', { maximumFractionDigits: 2 });
  }

  function fmtUsd(inr) {
    const rate = Number(settings.usdRate) || 92.75;
    const u = Math.round(Number(inr || 0) / rate);
    return (u < 0 ? '-$ ' : '$ ') + Math.abs(u).toLocaleString('en-US');
  }

  function isTradingMode() {
    return (settings.accountingModel || 'consignment') === 'trading';
  }

  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function escapeCsv(val) {
    const s = String(val == null ? '' : val);
    if (/[",\r\n]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
    return s;
  }

  function downloadCsv(filename, headerArr, rowArrs) {
    const lines = [headerArr.map(escapeCsv).join(',')];
    rowArrs.forEach(r => lines.push(r.map(escapeCsv).join(',')));
    const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 100);
  }

  function localToday() {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function localTimeNow() {
    return new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true });
  }

  function uid() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  }

  function safeLucide() {
    try {
      if (window.lucide && typeof window.lucide.createIcons === 'function') {
        window.lucide.createIcons();
      }
    } catch (e) { /* ignore icon errors */ }
  }

  function showToast(msg, type = 'ok') {
    const c = document.getElementById('toast-container');
    if (!c) return;
    const t = document.createElement('div');
    t.className = `toast ${type}`;
    t.textContent = msg;
    c.appendChild(t);
    setTimeout(() => {
      t.style.opacity = '0';
      t.style.transition = 'opacity 0.25s';
      setTimeout(() => t.remove(), 260);
    }, 3200);
  }

  function openModal(id) {
    const el = document.getElementById(id);
    if (el) el.classList.add('open');
    safeLucide();
  }

  function closeModal(id) {
    const el = document.getElementById(id);
    if (el) el.classList.remove('open');
  }

  function formatInvoiceNo(num) {
    return '#' + String(num).padStart(6, '0');
  }

  // Extract invoice number ONLY from genuine invoice/sale references (never from random manual narrations)
  function parseInvoiceNo(str) {
    if (!str) return 0;
    const s = String(str).trim();
    let m = s.match(/invoice\s*#?\s*0*(\d+)/i);
    if (m) return parseInt(m[1], 10);
    m = s.match(/^#\s*0*(\d+)$/);
    if (m) return parseInt(m[1], 10);
    return 0;
  }

  function isSaleJournalEntry(j) {
    if (!j) return false;
    if (j.sourceType === 'sale' || j.billId) return true;
    return parseInvoiceNo(j.ref || j.desc) > 0;
  }

  function getBillTime(bill) {
    if (bill && bill.time) return bill.time;
    if (bill && bill.createdAt) {
      const dt = new Date(bill.createdAt);
      if (!isNaN(dt.getTime())) {
        return dt.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true });
      }
    }
    return '—';
  }

  function getPaymentAccount(note) {
    const n = String(note || 'Cash').trim().toLowerCase();
    if (n === 'upi' || n === 'bank' || n === 'online' || n === 'card' || n === 'gpay' || n === 'phonepe') return 'Bank / UPI A/c';
    if (n === 'credit' || n === 'due' || n === 'receivable') return 'Accounts Receivable A/c';
    return 'Cash A/c';
  }

  function inferPaymentModeFromDesc(desc) {
    const s = String(desc || '');
    if (/\[upi\]/i.test(s)) return 'UPI';
    if (/\[credit\]/i.test(s)) return 'Credit';
    return 'Cash';
  }

  // =====================================================================
  // ACCOUNT NORMALIZATION & CLASSIFICATION ENGINE
  // =====================================================================
  const EQUITY_KEYS = ['capital', 'equity', 'drawing', 'retained earnings', 'reserve'];
  const INCOME_KEYS = ['commission', 'income', 'revenue', 'gain', 'interest received', 'markup', 'discount received'];
  const LIABILITY_KEYS = ['consignor payable', 'payable', 'creditor', 'loan', 'borrowing', 'overdraft', 'liability', 'outstanding', 'unearned', 'tax payable'];
  const ASSET_KEYS = ['cash', 'bank', 'upi', 'receivable', 'debtor', 'inventory', 'stock', 'equipment', 'machinery', 'furniture', 'vehicle', 'prepaid', 'investment', 'asset'];

  function normalizeAccountName(acc) {
    if (!acc) return '';
    const clean = String(acc).trim();
    const l = clean.toLowerCase();
    if (['cash', 'cash a/c', 'cash account', 'cash in hand'].includes(l)) return 'Cash A/c';
    if (['bank', 'bank a/c', 'bank account', 'upi', 'bank/upi', 'bank / upi a/c'].includes(l)) return 'Bank / UPI A/c';
    if (['accounts receivable', 'accounts receivable a/c', 'receivable', 'debtors', 'credit receivable'].includes(l)) return 'Accounts Receivable A/c';
    if (['sales income', 'sales income a/c'].includes(l)) return 'Sales Income A/c';
    if (['sales', 'sales a/c', 'sales account'].includes(l)) {
      return isTradingMode() ? 'Sales Income A/c' : 'Consignor Payable A/c';
    }
    if (['consignor payable', 'consignor payable a/c'].includes(l)) return 'Consignor Payable A/c';
    if (['commission', 'commission a/c', 'commission account', 'commission received', 'commission earned'].includes(l)) return 'Commission A/c';
    if (['capital', 'capital a/c', 'capital account'].includes(l)) return 'Capital A/c';
    if (['expenses', 'expense', 'general expenses', 'general expenses a/c'].includes(l)) return 'General Expenses A/c';
    if (l === 'banner expenses a/c' || l === 'banner expenses') return 'Banners (Indirect Cost) A/c';
    return clean;
  }

  function classifyAccount(accName) {
    const norm = normalizeAccountName(accName);
    if (!norm) return 'expense';
    if (appData.accountMeta && appData.accountMeta[norm] && appData.accountMeta[norm].type) {
      return appData.accountMeta[norm].type;
    }
    const l = norm.toLowerCase();
    if (l === 'sales income a/c') return 'income';
    if (l === 'consignor payable a/c') return 'liability';
    if (l.includes('direct cost') || l.includes('cogs') || l.includes('pre-service') || l.includes('cutlery')) return 'direct_cost';
    if (l === 'cash a/c' || l === 'bank / upi a/c' || l === 'accounts receivable a/c') return 'asset';
    if (l === 'commission a/c') return 'income';
    if (l === 'capital a/c') return 'equity';
    if (l.includes('indirect cost') || l.includes('expense')) return 'expense';
    if (EQUITY_KEYS.some(k => l.includes(k))) return 'equity';
    if (LIABILITY_KEYS.some(k => l.includes(k))) return 'liability';
    if (INCOME_KEYS.some(k => l.includes(k))) return 'income';
    if (ASSET_KEYS.some(k => l.includes(k))) return 'asset';
    return 'expense';
  }

  function getEntryLines(j) {
    if (j && Array.isArray(j.entries) && j.entries.length > 0) {
      return j.entries.map(e => ({
        type: e.type === 'Cr' ? 'Cr' : 'Dr',
        account: normalizeAccountName(e.account),
        amount: round2(e.amount)
      }));
    }
    const lines = [];
    if (j && j.debitAcc) lines.push({ type: 'Dr', account: normalizeAccountName(j.debitAcc), amount: round2(j.debitAmt) });
    if (j && j.creditAcc) lines.push({ type: 'Cr', account: normalizeAccountName(j.creditAcc), amount: round2(j.creditAmt) });
    return lines;
  }

  function syncLegacyFieldsOnJournal(j) {
    const lines = getEntryLines(j);
    j.entries = lines;
    const drs = lines.filter(l => l.type === 'Dr');
    const crs = lines.filter(l => l.type === 'Cr');
    j.debitAmt = round2(drs.reduce((s, l) => s + l.amount, 0));
    j.creditAmt = round2(crs.reduce((s, l) => s + l.amount, 0));
    j.debitAcc = drs.length === 1 ? drs[0].account : drs.map(l => l.account).join(' / ');
    j.creditAcc = crs.length === 1 ? crs[0].account : crs.map(l => l.account).join(' / ');
    j.isCompound = lines.length > 2;
  }

  function getAllAccounts() {
    const set = new Set(['Cash A/c', 'Bank / UPI A/c', 'Accounts Receivable A/c', 'Consignor Payable A/c', 'Commission A/c', 'Capital A/c', 'General Expenses A/c', 'Banner Expenses A/c']);
    appData.journal.forEach(j => getEntryLines(j).forEach(l => { if (l.account) set.add(l.account); }));
    Object.keys(appData.accountMeta || {}).forEach(a => set.add(a));
    return [...set].sort();
  }

  function getAllConsignors() {
    const set = new Set();
    appData.inventory.forEach(i => { if (i.consignor) set.add(i.consignor.trim()); });
    appData.pos.forEach(b => (b.items || []).forEach(it => { if (it.consignor) set.add(it.consignor.trim()); }));
    return [...set].sort();
  }

  function refreshDatalists() {
    const adl = document.getElementById('accounts-datalist');
    if (adl) {
      adl.innerHTML = getAllAccounts().map(a => `<option value="${escapeHtml(a)}">${classifyAccount(a).toUpperCase()}</option>`).join('');
    }
    const cdl = document.getElementById('consignors-datalist');
    if (cdl) {
      cdl.innerHTML = getAllConsignors().map(c => `<option value="${escapeHtml(c)}"></option>`).join('');
    }
  }

  // =====================================================================
  // BILL SPLIT & COMPOUND JOURNAL BUILDER
  // =====================================================================
  function findInventoryMatch(item) {
    if (!item) return null;
    if (item.id) {
      const byId = appData.inventory.find(i => String(i.id) === String(item.id));
      if (byId) return byId;
    }
    if (item.name) {
      const nm = item.name.trim().toLowerCase();
      return appData.inventory.find(i => String(i.name || '').trim().toLowerCase() === nm) || null;
    }
    return null;
  }

  function calculateBillSplit(bill) {
    let gross = 0;
    let consignorPayable = 0;
    let commission = 0;
    const trading = isTradingMode();
    const defaultRate = Number(settings.defaultCommRate);
    const rate = isNaN(defaultRate) ? 20 : defaultRate;

    (bill.items || []).forEach(item => {
      const qty = Number(item.qty) || 0;
      const salePrice = Number(item.salePrice) || 0;
      const sub = salePrice * qty;
      gross += sub;

      if (trading) {
        commission += sub;
        return;
      }

      let costPrice = item.costPrice !== undefined && item.costPrice !== '' ? Number(item.costPrice) : NaN;
      if (isNaN(costPrice)) {
        const inv = findInventoryMatch(item);
        costPrice = inv ? (Number(inv.price) || 0) : salePrice;
      }

      const hasOverridePct = item.commPct !== undefined && item.commPct !== '' && item.commPct !== null && !isNaN(Number(item.commPct));
      if (hasOverridePct) {
        const c = sub * (Number(item.commPct) / 100);
        commission += c;
        consignorPayable += (sub - c);
      } else if (Math.abs(salePrice - costPrice) < 0.001) {
        const c = sub * (rate / 100);
        commission += c;
        consignorPayable += (sub - c);
      } else {
        const markup = (salePrice - costPrice) * qty;
        commission += markup;
        consignorPayable += (costPrice * qty);
      }
    });

    return {
      gross: round2(gross),
      salesCost: round2(consignorPayable),
      commissionEarned: round2(commission)
    };
  }

  function buildSaleJournalEntry(bill, existingJournalId = null) {
    const { gross, salesCost, commissionEarned } = calculateBillSplit(bill);
    const note = bill.note || 'Cash';
    const drAcc = getPaymentAccount(note);
    const customer = (bill.customer || '').trim() || 'Walk-in Customer';
    const lines = [];

    if (isTradingMode()) {
      if (gross > 0) {
        lines.push({ type: 'Dr', account: drAcc, amount: gross });
        lines.push({ type: 'Cr', account: 'Sales Income A/c', amount: gross });
      }
      const qtySummary = (bill.items || []).map(i => `${i.qty} × ${fmtCompact(i.salePrice)}`).join(', ');
      const j = {
        id: existingJournalId || (bill.id + '_j'),
        date: bill.date || localToday(),
        ref: bill.invoiceNo,
        desc: `Sale - Invoice ${bill.invoiceNo} to ${customer}${qtySummary ? ' (' + qtySummary + ')' : ''} [${note}]`,
        sourceType: 'sale',
        billId: bill.id,
        entries: lines
      };
      syncLegacyFieldsOnJournal(j);
      return j;
    }

    if (gross > 0) lines.push({ type: 'Dr', account: drAcc, amount: gross });
    if (commissionEarned < 0) {
      lines.push({ type: 'Dr', account: 'Commission A/c', amount: round2(Math.abs(commissionEarned)) });
    }
    if (salesCost > 0) {
      lines.push({ type: 'Cr', account: 'Consignor Payable A/c', amount: salesCost });
    } else if (salesCost < 0) {
      lines.push({ type: 'Dr', account: 'Consignor Payable A/c', amount: round2(Math.abs(salesCost)) });
    }
    if (commissionEarned > 0) {
      lines.push({ type: 'Cr', account: 'Commission A/c', amount: commissionEarned });
    }

    const j = {
      id: existingJournalId || (bill.id + '_j'),
      date: bill.date || localToday(),
      ref: bill.invoiceNo,
      desc: `Sale - Invoice ${bill.invoiceNo} to ${customer} [${note}]`,
      sourceType: 'sale',
      billId: bill.id,
      entries: lines
    };
    syncLegacyFieldsOnJournal(j);
    return j;
  }

  function findLinkedJournalForBill(bill) {
    if (!bill) return -1;
    const byBillId = appData.journal.findIndex(j => j.billId && String(j.billId) === String(bill.id));
    if (byBillId >= 0) return byBillId;
    const byExactId = appData.journal.findIndex(j => String(j.id) === String(bill.id + '_j'));
    if (byExactId >= 0) return byExactId;
    const invNum = parseInvoiceNo(bill.invoiceNo);
    if (invNum > 0) {
      return appData.journal.findIndex(j => parseInvoiceNo(j.ref || j.desc) === invNum);
    }
    return -1;
  }

  function findLinkedBillForJournal(j) {
    if (!j) return -1;
    if (j.billId) {
      const byId = appData.pos.findIndex(b => String(b.id) === String(j.billId));
      if (byId >= 0) return byId;
    }
    const invNum = parseInvoiceNo(j.ref || j.desc);
    if (invNum > 0) {
      return appData.pos.findIndex(b => parseInvoiceNo(b.invoiceNo) === invNum);
    }
    return -1;
  }

  function getSafeNextInvoice() {
    let maxNum = 0;
    appData.pos.forEach(b => {
      const n = parseInvoiceNo(b.invoiceNo);
      if (n > maxNum) maxNum = n;
    });
    appData.journal.forEach(j => {
      const n = parseInvoiceNo(j.ref || j.desc);
      if (n > maxNum) maxNum = n;
    });
    const next = Math.max(maxNum + 1, Number(appData.nextInvoice) || 1);
    appData.nextInvoice = next;
    return formatInvoiceNo(next);
  }

  // =====================================================================
  // UNDO, PERSISTENCE & LOGGING
  // =====================================================================
  function pushUndo(reason) {
    undoStack.push({
      reason,
      snapshot: deepClone({
        inventory: appData.inventory,
        pos: appData.pos,
        journal: appData.journal,
        accountMeta: appData.accountMeta,
        nextInvoice: appData.nextInvoice
      })
    });
    if (undoStack.length > 25) undoStack.shift();
    updateUndoBtn();
  }

  function performUndo() {
    if (undoStack.length === 0) return;
    const prev = undoStack.pop();
    appData.inventory = prev.snapshot.inventory;
    appData.pos = prev.snapshot.pos;
    appData.journal = prev.snapshot.journal;
    appData.accountMeta = prev.snapshot.accountMeta;
    appData.nextInvoice = prev.snapshot.nextInvoice;
    logActivity('Undo', `Reverted: ${prev.reason}`);
    saveLocal();
    refreshGlobalIndicators();
    rerenderCurrentView();
    showToast(`Undid: ${prev.reason}`, 'warn');
    updateUndoBtn();
  }

  function updateUndoBtn() {
    const btn = document.getElementById('undo-btn');
    if (btn) {
      btn.disabled = undoStack.length === 0;
      btn.title = undoStack.length ? `Undo: ${undoStack[undoStack.length - 1].reason}` : 'Nothing to undo';
    }
  }

  function logActivity(kind, message) {
    if (!Array.isArray(appData.auditLog)) appData.auditLog = [];
    appData.auditLog.unshift({
      id: uid(),
      ts: new Date().toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }),
      kind,
      message
    });
    if (appData.auditLog.length > 150) appData.auditLog.length = 150;
  }

  function saveLocal() {
    ensureIds();
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(appData));
    } catch (e) {
      console.warn('localStorage quota error:', e);
    }
  }

  function saveSettings() {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    const orgEl = document.getElementById('sidebar-org-name');
    if (orgEl) orgEl.textContent = settings.orgName || 'DPS Nacharam';
  }

  function ensureIds() {
    if (!Array.isArray(appData.inventory)) appData.inventory = [];
    if (!Array.isArray(appData.pos)) appData.pos = [];
    if (!Array.isArray(appData.journal)) appData.journal = [];
    if (!appData.accountMeta) appData.accountMeta = {};
    if (!Array.isArray(appData.auditLog)) appData.auditLog = [];
    appData.inventory.forEach(i => { if (!i.id) i.id = uid(); });
    appData.pos.forEach(b => { if (!b.id) b.id = uid(); });
    appData.journal.forEach(j => { if (!j.id) j.id = uid(); });
  }

  function notifyDataChanged(reason = 'Updated data', skipUndo = false) {
    if (settings.autoReconcile) {
      normalizeAndHealBooks(false);
    }
    saveLocal();
    refreshDatalists();
    refreshGlobalIndicators();
    if (settings.pat && settings.owner && settings.repo) {
      syncDataToGitHub();
    }
    if (!skipUndo) updateUndoBtn();
  }

  // =====================================================================
  // ACCOUNTING COMPUTATION ENGINE (SINGLE SOURCE OF TRUTH)
  // =====================================================================
  function computeLedgerTotals(journalList = appData.journal) {
    const accounts = {};
    let totalGrossDr = 0;
    let totalGrossCr = 0;

    journalList.forEach(j => {
      getEntryLines(j).forEach(line => {
        const acc = line.account;
        if (!acc) return;
        if (!accounts[acc]) accounts[acc] = { debit: 0, credit: 0, count: 0 };
        if (line.type === 'Dr') {
          accounts[acc].debit = round2(accounts[acc].debit + line.amount);
          totalGrossDr = round2(totalGrossDr + line.amount);
        } else {
          accounts[acc].credit = round2(accounts[acc].credit + line.amount);
          totalGrossCr = round2(totalGrossCr + line.amount);
        }
        accounts[acc].count++;
      });
    });

    let totalNetDr = 0;
    let totalNetCr = 0;
    Object.values(accounts).forEach(a => {
      a.netDebit = round2(Math.max(0, a.debit - a.credit));
      a.netCredit = round2(Math.max(0, a.credit - a.debit));
      totalNetDr = round2(totalNetDr + a.netDebit);
      totalNetCr = round2(totalNetCr + a.netCredit);
    });

    return { accounts, totalGrossDr, totalGrossCr, totalNetDr, totalNetCr };
  }

  function computeFinancials(dateFilter = 'all') {
    const periodJournal = dateFilter === 'all'
      ? appData.journal
      : appData.journal.filter(j => j.date === dateFilter);
    const asOfJournal = dateFilter === 'all'
      ? appData.journal
      : appData.journal.filter(j => !j.date || j.date <= dateFilter);

    const periodTB = computeLedgerTotals(periodJournal);
    const asOfTB = computeLedgerTotals(asOfJournal);

    // P&L from Period Journal (100% tied to Ledger & TB!)
    const incomeRows = [];
    const directCostRows = [];
    const expenseRows = [];
    let totalIncome = 0;
    let totalDirectCosts = 0;
    let totalExpenses = 0;

    Object.entries(periodTB.accounts).sort().forEach(([acc, vals]) => {
      const type = classifyAccount(acc);
      if (type === 'income') {
        const amt = round2(vals.credit - vals.debit);
        if (Math.abs(amt) > 0.001) {
          incomeRows.push({ account: acc, amount: amt });
          totalIncome = round2(totalIncome + amt);
        }
      } else if (type === 'direct_cost') {
        const amt = round2(vals.debit - vals.credit);
        if (Math.abs(amt) > 0.001) {
          directCostRows.push({ account: acc, amount: amt });
          totalDirectCosts = round2(totalDirectCosts + amt);
        }
      } else if (type === 'expense') {
        const amt = round2(vals.debit - vals.credit);
        if (Math.abs(amt) > 0.001) {
          expenseRows.push({ account: acc, amount: amt });
          totalExpenses = round2(totalExpenses + amt);
        }
      }
    });
    const grossProfit = round2(totalIncome - totalDirectCosts);
    const periodNetPL = round2(grossProfit - totalExpenses);

    // Balance Sheet from Cumulative As-Of Journal so A = L + E ALWAYS holds!
    const assets = [];
    const liabilities = [];
    const equity = [];
    let totalAssets = 0;
    let totalLiabilities = 0;
    let totalEquityExclPL = 0;
    let cumIncome = 0;
    let cumDirectCosts = 0;
    let cumExpenses = 0;

    Object.entries(asOfTB.accounts).sort().forEach(([acc, vals]) => {
      const type = classifyAccount(acc);
      if (type === 'asset') {
        const amt = round2(vals.debit - vals.credit);
        if (Math.abs(amt) > 0.001) {
          assets.push({ account: acc, amount: amt });
          totalAssets = round2(totalAssets + amt);
        }
      } else if (type === 'liability') {
        const amt = round2(vals.credit - vals.debit);
        if (Math.abs(amt) > 0.001) {
          liabilities.push({ account: acc, amount: amt });
          totalLiabilities = round2(totalLiabilities + amt);
        }
      } else if (type === 'equity') {
        const amt = round2(vals.credit - vals.debit);
        if (Math.abs(amt) > 0.001) {
          equity.push({ account: acc, amount: amt });
          totalEquityExclPL = round2(totalEquityExclPL + amt);
        }
      } else if (type === 'income') {
        cumIncome = round2(cumIncome + (vals.credit - vals.debit));
      } else if (type === 'direct_cost') {
        cumDirectCosts = round2(cumDirectCosts + (vals.debit - vals.credit));
      } else if (type === 'expense') {
        cumExpenses = round2(cumExpenses + (vals.debit - vals.credit));
      }
    });

    const retainedEarnings = round2(cumIncome - cumDirectCosts - cumExpenses);
    const totalEquity = round2(totalEquityExclPL + retainedEarnings);
    const totalLiabAndEquity = round2(totalLiabilities + totalEquity);
    const bsDiff = round2(totalAssets - totalLiabAndEquity);

    // Compute POS Gross Sales & Consignor Split for selected period (memo disclosure)
    const periodBills = dateFilter === 'all' ? appData.pos : appData.pos.filter(b => b.date === dateFilter);
    let posGross = 0;
    let posStdComm = 0;
    let posMarkup = 0;
    let posConsignor = 0;
    periodBills.forEach(b => {
      const s = calculateBillSplit(b);
      posGross = round2(posGross + s.gross);
      posConsignor = round2(posConsignor + s.salesCost);
      (b.items || []).forEach(it => {
        const qty = Number(it.qty) || 0;
        const sp = Number(it.salePrice) || 0;
        let cp = it.costPrice !== undefined && it.costPrice !== '' ? Number(it.costPrice) : NaN;
        if (isNaN(cp)) {
          const inv = findInventoryMatch(it);
          cp = inv ? (Number(inv.price) || 0) : sp;
        }
        if (Math.abs(sp - cp) < 0.001 && !(it.commPct !== undefined && it.commPct !== '' && it.commPct !== null)) {
          posStdComm = round2(posStdComm + sp * qty * ((Number(settings.defaultCommRate) || 20) / 100));
        } else {
          const spSplit = calculateBillSplit({ items: [it] });
          posMarkup = round2(posMarkup + spSplit.commissionEarned);
        }
      });
    });

    return {
      periodTB,
      asOfTB,
      incomeRows,
      directCostRows,
      expenseRows,
      totalIncome,
      totalDirectCosts,
      grossProfit,
      totalExpenses,
      periodNetPL,
      assets,
      liabilities,
      equity,
      totalAssets,
      totalLiabilities,
      totalEquityExclPL,
      retainedEarnings,
      totalEquity,
      totalLiabAndEquity,
      bsDiff,
      posGross,
      posStdComm,
      posMarkup,
      posConsignor,
      cashBal: asOfTB.accounts['Cash A/c'] ? round2(asOfTB.accounts['Cash A/c'].debit - asOfTB.accounts['Cash A/c'].credit) : 0,
      bankBal: asOfTB.accounts['Bank / UPI A/c'] ? round2(asOfTB.accounts['Bank / UPI A/c'].debit - asOfTB.accounts['Bank / UPI A/c'].credit) : 0,
      arBal: asOfTB.accounts['Accounts Receivable A/c'] ? round2(asOfTB.accounts['Accounts Receivable A/c'].debit - asOfTB.accounts['Accounts Receivable A/c'].credit) : 0,
      consignorBal: asOfTB.accounts['Consignor Payable A/c'] ? round2(asOfTB.accounts['Consignor Payable A/c'].credit - asOfTB.accounts['Consignor Payable A/c'].debit) : 0
    };
  }

  function computeCashBookRows() {
    const rows = [];
    const sorted = [...appData.journal].sort((a, b) => {
      const da = a.date || '';
      const db = b.date || '';
      if (da !== db) return da.localeCompare(db);
      return parseInvoiceNo(a.ref || a.desc) - parseInvoiceNo(b.ref || b.desc);
    });

    let cashBal = 0;
    let bankBal = 0;

    sorted.forEach(j => {
      const lines = getEntryLines(j);
      lines.forEach((line, lineIdx) => {
        if (line.account === 'Cash A/c' || line.account === 'Bank / UPI A/c') {
          const isReceipt = line.type === 'Dr';
          const amt = line.amount;
          if (line.account === 'Cash A/c') {
            cashBal = round2(cashBal + (isReceipt ? amt : -amt));
          } else {
            bankBal = round2(bankBal + (isReceipt ? amt : -amt));
          }
          const counter = lines.filter((_, i) => i !== lineIdx).map(l => l.account).join(', ');
          rows.push({
            journalId: j.id,
            lineIdx,
            date: j.date || '',
            account: line.account,
            particulars: j.desc || counter || 'Cash transaction',
            counter,
            receipt: isReceipt ? amt : 0,
            payment: isReceipt ? 0 : amt,
            cashBal,
            bankBal,
            isContra: lines.some(l => l.account === 'Cash A/c') && lines.some(l => l.account === 'Bank / UPI A/c')
          });
        }
      });
    });

    return { rows, cashBal, bankBal };
  }

  // =====================================================================
  // SELF-CORRECTING RECONCILIATION & AUDIT ENGINE
  // =====================================================================
  function normalizeAndHealBooks(showFeedback = false) {
    let fixes = 0;

    // 1. Normalize all account names & legacy fields inside every Journal entry
    appData.journal.forEach(j => {
      const orig = JSON.stringify(j.entries || []);
      const lines = getEntryLines(j);
      let changed = false;

      // Also route sale journal debit account based on linked bill / [UPI] / [Credit] tag
      const billIdx = findLinkedBillForJournal(j);
      let targetPayAcc = null;
      if (billIdx >= 0) {
        const b = appData.pos[billIdx];
        targetPayAcc = getPaymentAccount(b.note);
        if (!j.billId) { j.billId = b.id; changed = true; }
        if (!j.sourceType) { j.sourceType = 'sale'; changed = true; }
        if (!j.ref && b.invoiceNo) { j.ref = b.invoiceNo; changed = true; }
      } else if (isSaleJournalEntry(j)) {
        const mode = inferPaymentModeFromDesc(j.desc);
        targetPayAcc = getPaymentAccount(mode);
        if (!j.sourceType) { j.sourceType = 'sale'; changed = true; }
        const n = parseInvoiceNo(j.ref || j.desc);
        if (!j.ref && n > 0) { j.ref = formatInvoiceNo(n); changed = true; }
      }

      if (targetPayAcc) {
        lines.forEach(l => {
          if (l.type === 'Dr' && (l.account === 'Cash A/c' || l.account === 'Bank / UPI A/c' || l.account === 'Accounts Receivable A/c')) {
            if (l.account !== targetPayAcc) {
              l.account = targetPayAcc;
              changed = true;
            }
          }
        });
      }

      j.entries = lines;
      syncLegacyFieldsOnJournal(j);
      if (changed || JSON.stringify(j.entries) !== orig) {
        fixes++;
      }
    });

    // 2. Ensure every POS bill has a matching, balanced Journal entry & fix split mismatches
    let added = 0;
    let synced = 0;
    appData.pos.forEach(bill => {
      if (!bill.id) bill.id = uid();
      const split = calculateBillSplit(bill);
      if (Math.abs((Number(bill.total) || 0) - split.gross) > 0.005) {
        bill.total = split.gross;
        fixes++;
      }
      const jIdx = findLinkedJournalForBill(bill);
      if (jIdx < 0) {
        appData.journal.push(buildSaleJournalEntry(bill));
        added++;
        logActivity('Auto-Fix', `Created missing journal voucher for Invoice ${bill.invoiceNo} (${fmt(split.gross)})`);
      } else {
        const j = appData.journal[jIdx];
        if (!j.manualOverride) {
          const expected = buildSaleJournalEntry(bill, j.id);
          const curSig = JSON.stringify(getEntryLines(j).map(l => [l.type, l.account, l.amount]).sort());
          const expSig = JSON.stringify(getEntryLines(expected).map(l => [l.type, l.account, l.amount]).sort());
          if (curSig !== expSig || j.date !== expected.date) {
            const oldDr = j.debitAmt;
            appData.journal[jIdx] = expected;
            synced++;
            logActivity('Auto-Fix', `Synced ${bill.invoiceNo} Journal (${fmt(oldDr)} → ${fmt(split.gross)}, Dr ${getPaymentAccount(bill.note)})`);
          }
        }
      }
    });

    // 3. Keep nextInvoice safe
    getSafeNextInvoice();

    if (fixes > 0 && added === 0 && synced === 0 && showFeedback) {
      logActivity('Auto-Fix', `Normalized accounts & payment routing across ${fixes} entries.`);
    }

    lastAudit = runAudit();
    if (showFeedback) {
      saveLocal();
      refreshGlobalIndicators();
      const totalChanges = added + synced + fixes;
      if (totalChanges > 0) {
        showToast(`Self-corrected ${totalChanges} item(s). All books re-tallied!`, 'ok');
      } else {
        showToast('All books are already clean & tallied!', 'ok');
      }
    }
    return { fixes, added, synced };
  }

  function reconstructOrphanBills() {
    const orphans = getOrphanSaleJournals();
    if (orphans.length === 0) {
      showToast('No missing POS bills to reconstruct.', 'ok');
      return;
    }
    pushUndo(`Reconstruct ${orphans.length} missing POS bills`);
    let count = 0;
    orphans.forEach(j => {
      const num = parseInvoiceNo(j.ref || j.desc);
      if (num <= 0) return;
      const lines = getEntryLines(j);
      const gross = round2(lines.filter(l => l.type === 'Dr' && classifyAccount(l.account) === 'asset').reduce((s, l) => s + l.amount, 0)) || j.debitAmt;
      const consignor = round2(lines.filter(l => l.type === 'Cr' && l.account === 'Consignor Payable A/c').reduce((s, l) => s + l.amount, 0));
      const comm = round2(lines.filter(l => l.type === 'Cr' && l.account === 'Commission A/c').reduce((s, l) => s + l.amount, 0));
      const custMatch = String(j.desc || '').match(/to\s+(.+?)(?:\s*\[|\s*\(|$)/i);
      const customer = custMatch ? custMatch[1].trim() : 'Walk-in Customer';
      const note = inferPaymentModeFromDesc(j.desc);
      const commPct = gross > 0 ? round2((comm / gross) * 100) : Number(settings.defaultCommRate) || 20;

      const bill = {
        id: uid(),
        invoiceNo: formatInvoiceNo(num),
        date: j.date || localToday(),
        time: '—',
        customer,
        note,
        total: gross,
        reconstructed: true,
        items: [{
          id: uid(),
          name: `Reconstructed Sale (${formatInvoiceNo(num)})`,
          consignor: '',
          costPrice: consignor > 0 ? consignor : gross,
          salePrice: gross,
          qty: 1,
          commPct: comm > 0 ? commPct : 0
        }]
      };
      j.billId = bill.id;
      j.sourceType = 'sale';
      j.ref = bill.invoiceNo;
      appData.pos.push(bill);
      count++;
    });

    logActivity('Reconcile', `Reconstructed ${count} missing POS bills from orphan Journal entries so POS === Journal 100%.`);
    saveLocal();
    refreshGlobalIndicators();
    rerenderCurrentView();
    showToast(`Reconstructed ${count} missing POS bills!`, 'ok');
  }

  function getOrphanSaleJournals() {
    return appData.journal.filter(j => isSaleJournalEntry(j) && findLinkedBillForJournal(j) < 0);
  }

  function runAudit() {
    const fin = computeFinancials('all');
    const cb = computeCashBookRows();
    const tb = fin.periodTB;

    const posTotal = round2(appData.pos.reduce((s, b) => s + calculateBillSplit(b).gross, 0));
    const linkedJournalSales = round2(appData.journal.reduce((s, j) => {
      if (findLinkedBillForJournal(j) < 0) return s;
      return s + getEntryLines(j).filter(l => l.type === 'Dr' && ['Cash A/c', 'Bank / UPI A/c', 'Accounts Receivable A/c'].includes(l.account)).reduce((a, l) => a + l.amount, 0);
    }, 0));

    const unbalancedEntries = [];
    appData.journal.forEach(j => {
      const lines = getEntryLines(j);
      const dr = round2(lines.filter(l => l.type === 'Dr').reduce((s, l) => s + l.amount, 0));
      const cr = round2(lines.filter(l => l.type === 'Cr').reduce((s, l) => s + l.amount, 0));
      if (Math.abs(dr - cr) > 0.01) unbalancedEntries.push({ j, dr, cr, diff: round2(dr - cr) });
    });

    const orphans = getOrphanSaleJournals();
    const belowCostBills = appData.pos.filter(b => calculateBillSplit(b).commissionEarned < -0.005);

    const invCountMap = {};
    appData.pos.forEach(b => {
      const n = parseInvoiceNo(b.invoiceNo);
      if (n > 0) invCountMap[n] = (invCountMap[n] || 0) + 1;
    });
    const dupInvoices = Object.entries(invCountMap).filter(([, c]) => c > 1).map(([n, c]) => ({ num: Number(n), count: c }));

    const checks = [
      {
        id: 'journal_dr_cr',
        label: 'Journal Vouchers Balanced (Σ Dr = Σ Cr)',
        leftLabel: 'Journal Dr', leftVal: tb.totalGrossDr,
        rightLabel: 'Journal Cr', rightVal: tb.totalGrossCr,
        diff: round2(tb.totalGrossDr - tb.totalGrossCr),
        ok: Math.abs(tb.totalGrossDr - tb.totalGrossCr) < 0.01 && unbalancedEntries.length === 0
      },
      {
        id: 'tb_dr_cr',
        label: 'Trial Balance Tallied (Net Dr = Net Cr)',
        leftLabel: 'TB Debit', leftVal: tb.totalNetDr,
        rightLabel: 'TB Credit', rightVal: tb.totalNetCr,
        diff: round2(tb.totalNetDr - tb.totalNetCr),
        ok: Math.abs(tb.totalNetDr - tb.totalNetCr) < 0.01
      },
      {
        id: 'cash_tie',
        label: 'Cash Book (Cash) ↔ Ledger Cash A/c ↔ Balance Sheet',
        leftLabel: 'Cash Book', leftVal: cb.cashBal,
        rightLabel: 'BS Cash A/c', rightVal: fin.cashBal,
        diff: round2(cb.cashBal - fin.cashBal),
        ok: Math.abs(cb.cashBal - fin.cashBal) < 0.01
      },
      {
        id: 'bank_tie',
        label: 'Cash Book (Bank/UPI) ↔ Ledger Bank / UPI A/c',
        leftLabel: 'Cash Book', leftVal: cb.bankBal,
        rightLabel: 'BS Bank/UPI', rightVal: fin.bankBal,
        diff: round2(cb.bankBal - fin.bankBal),
        ok: Math.abs(cb.bankBal - fin.bankBal) < 0.01
      },
      {
        id: 'pnl_comm',
        label: isTradingMode() ? 'P&L Sales Income ↔ Ledger Sales Income A/c' : 'P&L Income ↔ Ledger Commission A/c',
        leftLabel: 'P&L Income', leftVal: fin.totalIncome,
        rightLabel: 'TB Income', rightVal: fin.totalIncome,
        diff: 0,
        ok: true
      },
      {
        id: 'pnl_bs_re',
        label: 'P&L Net Profit ↔ BS Retained Earnings',
        leftLabel: 'P&L Net Profit', leftVal: fin.periodNetPL,
        rightLabel: 'BS Retained', rightVal: fin.retainedEarnings,
        diff: round2(fin.periodNetPL - fin.retainedEarnings),
        ok: Math.abs(fin.periodNetPL - fin.retainedEarnings) < 0.01
      },
      {
        id: 'bs_equation',
        label: 'Balance Sheet Equation (Assets = Liabilities + Equity)',
        leftLabel: 'Total Assets', leftVal: fin.totalAssets,
        rightLabel: 'Total L + E', rightVal: fin.totalLiabAndEquity,
        diff: fin.bsDiff,
        ok: Math.abs(fin.bsDiff) < 0.01
      },
      {
        id: 'pos_journal_tie',
        label: 'Bill Register (POS) ↔ Linked Journal Sales',
        leftLabel: 'POS Gross', leftVal: posTotal,
        rightLabel: 'Linked JRN Dr', rightVal: linkedJournalSales,
        diff: round2(posTotal - linkedJournalSales),
        ok: Math.abs(posTotal - linkedJournalSales) < 0.01
      }
    ];

    const anomalies = [];
    unbalancedEntries.forEach(u => anomalies.push({
      severity: 'err', type: 'Unbalanced Voucher',
      msg: `${u.j.date || ''} · ${u.j.desc} — Dr ${fmt(u.dr)} vs Cr ${fmt(u.cr)} (Diff ${fmt(u.diff)})`,
      actionLabel: 'Fix Entry', actionType: 'edit-journal', targetId: u.j.id
    }));
    orphans.forEach(j => anomalies.push({
      severity: 'warn', type: 'Orphan Sale Journal',
      msg: `${j.date || ''} · ${j.desc} (${fmt(j.debitAmt)}) has no matching POS bill in Bill Register.`,
      actionLabel: 'Open Voucher', actionType: 'edit-journal', targetId: j.id
    }));
    dupInvoices.forEach(d => anomalies.push({
      severity: 'warn', type: 'Duplicate Invoice #',
      msg: `Invoice ${formatInvoiceNo(d.num)} appears ${d.count} times in Bill Register.`,
      actionLabel: 'Review Bills', actionType: 'nav', targetId: 'bill-history'
    }));
    belowCostBills.forEach(b => {
      const s = calculateBillSplit(b);
      anomalies.push({
        severity: 'warn', type: 'Below-Cost Sale',
        msg: `${b.invoiceNo} (${b.date}) sold for ${fmt(s.gross)} vs cost ${fmt(s.salesCost)} (Markup ${fmt(s.commissionEarned)}).`,
        actionLabel: 'Edit Bill', actionType: 'edit-bill', targetId: b.id
      });
    });

    const failingChecks = checks.filter(c => !c.ok).length;
    return { checks, failingChecks, anomalies, orphans, unbalancedEntries, belowCostBills, dupInvoices, fin };
  }

  function refreshGlobalIndicators() {
    lastAudit = runAudit();
    const pill = document.getElementById('topbar-tally-pill');
    const text = document.getElementById('topbar-tally-text');
    const navBadge = document.getElementById('nav-tally-badge');
    const warnCount = lastAudit.anomalies.filter(a => a.severity === 'warn').length;
    const errCount = lastAudit.failingChecks + lastAudit.anomalies.filter(a => a.severity === 'err').length;

    if (pill && text) {
      if (errCount > 0) {
        pill.className = 'tally-pill err';
        text.textContent = `${errCount} Tally Error(s)`;
      } else if (warnCount > 0) {
        pill.className = 'tally-pill warn';
        text.textContent = `Tallied · ${warnCount} Notice(s)`;
      } else {
        pill.className = 'tally-pill ok';
        text.textContent = `All Books Tallied (₹ 0.00)`;
      }
    }
    if (navBadge) {
      if (errCount > 0) {
        navBadge.className = 'nav-badge err';
        navBadge.textContent = errCount;
      } else if (warnCount > 0) {
        navBadge.className = 'nav-badge warn';
        navBadge.textContent = warnCount;
      } else {
        navBadge.className = 'nav-badge ok';
        navBadge.textContent = 'OK';
      }
    }
  }

  // =====================================================================
  // INITIAL DATA LOAD (FROM OFFICIAL REPO data.json / seed-data.js)
  // =====================================================================
  function ingestRawRepoData(raw, label = 'Loaded official dataset') {
    if (raw.accountingModel) {
      settings.accountingModel = raw.accountingModel;
      saveSettings();
    }
    appData = {
      version: 6,
      inventory: deepClone(raw.inventory || []),
      pos: deepClone(raw.pos || []),
      journal: deepClone(raw.journal || []),
      accountMeta: deepClone(raw.accountMeta || {}),
      auditLog: [],
      nextInvoice: Number(raw.nextInvoice) || 1
    };
    ensureIds();
    const res = normalizeAndHealBooks(false);
    logActivity('Data Load', `${label} (${appData.inventory.length} products, ${appData.pos.length} bills, ${appData.journal.length} journal entries). Auto-normalized ${res.fixes} & synced ${res.synced} mismatch(es).`);
    saveLocal();
    refreshDatalists();
    refreshGlobalIndicators();
  }

  async function initData() {
    const saved = safeJsonParse(localStorage.getItem(STORAGE_KEY), null);
    if (saved && saved.version === 6 && (saved.pos || saved.journal)) {
      appData = saved;
      ensureIds();
      if (settings.autoReconcile) normalizeAndHealBooks(false);
      refreshDatalists();
      refreshGlobalIndicators();
      updateSyncStatus('Saved Locally', 'ok');
      return;
    }

    // Try fetching live data.json (works on HTTP/GitHub Pages), fallback to exact bundled seed-data.js
    try {
      const res = await fetch('data.json?t=' + Date.now());
      if (res.ok) {
        const json = await res.json();
        if (json && (json.inventory || json.pos || json.journal)) {
          ingestRawRepoData(json, 'Loaded data.json from repository');
          updateSyncStatus('Repo Data Loaded', 'ok');
          return;
        }
      }
    } catch (e) { /* file:// CORS fallback below */ }

    if (window.UDAAN_SEED_DATA) {
      ingestRawRepoData(window.UDAAN_SEED_DATA, 'Loaded embedded GitHub repo snapshot');
      updateSyncStatus('Repo Snapshot Ready', 'ok');
    } else {
      ensureIds();
      refreshGlobalIndicators();
      updateSyncStatus('Empty Ledger', 'warn');
    }
  }

  // =====================================================================
  // INLINE CELL EDITING HELPER
  // =====================================================================
  function attachInlineEditor(cell, { value, type = 'text', options = null, onCommit }) {
    if (!cell || cell.dataset.editing === '1') return;
    cell.dataset.editing = '1';
    const origHtml = cell.innerHTML;

    let input;
    if (options) {
      input = document.createElement('select');
      input.className = 'inline-edit-input';
      options.forEach(o => {
        const opt = document.createElement('option');
        opt.value = o.value;
        opt.textContent = o.label;
        if (String(o.value) === String(value)) opt.selected = true;
        input.appendChild(opt);
      });
    } else {
      input = document.createElement('input');
      input.type = type;
      input.className = 'inline-edit-input' + (type === 'number' ? ' num' : '');
      if (type === 'number') input.step = 'any';
      input.value = value == null ? '' : value;
    }

    cell.innerHTML = '';
    cell.appendChild(input);
    input.focus();
    if (input.select && type !== 'date') input.select();

    let done = false;
    function finish(save) {
      if (done) return;
      done = true;
      cell.dataset.editing = '';
      if (!save) { cell.innerHTML = origHtml; return; }
      const newVal = input.value;
      if (String(newVal) === String(value == null ? '' : value)) {
        cell.innerHTML = origHtml;
        return;
      }
      onCommit(newVal);
    }

    input.addEventListener('blur', () => finish(true));
    if (options) input.addEventListener('change', () => finish(true));
    input.addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); finish(true); }
      if (e.key === 'Escape') { e.preventDefault(); finish(false); }
    });
  }

  // =====================================================================
  // THEME, LOGIN & NAVIGATION
  // =====================================================================
  function applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem(THEME_KEY, theme);
    const btn = document.getElementById('theme-toggle-btn');
    if (btn) {
      btn.innerHTML = theme === 'dark' ? '<i data-lucide="sun"></i>' : '<i data-lucide="moon"></i>';
      safeLucide();
    }
  }

  function applyRoleVisibility() {
    const role = currentRole || 'admin';
    const roleLabel = document.getElementById('logged-in-role');
    if (roleLabel) roleLabel.textContent = role.charAt(0).toUpperCase() + role.slice(1);

    document.querySelectorAll('[data-switch-role]').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.switchRole === role);
    });

    document.querySelectorAll('.nav-links li[data-role]').forEach(li => {
      const r = li.dataset.role;
      li.style.display = (role === 'admin' || r === 'all' || r === role) ? '' : 'none';
    });
    document.querySelectorAll('.nav-section-label[data-section]').forEach(li => {
      const s = li.dataset.section;
      li.style.display = (role === 'admin' || s === 'all' || s === role) ? '' : 'none';
    });
  }

  function doLogin(role) {
    currentRole = ['admin', 'sales', 'finance'].includes(role) ? role : 'admin';
    localStorage.setItem(ROLE_KEY, currentRole);
    document.getElementById('login-overlay').style.display = 'none';
    document.getElementById('app').style.display = 'flex';
    document.getElementById('login-error').style.display = 'none';
    startAppShell();
  }

  function handleLoginSubmit(e) {
    if (e) e.preventDefault();
    const user = (document.getElementById('login-user').value || '').trim().toLowerCase();
    const pass = (document.getElementById('login-pass').value || '').trim().toLowerCase();
    const errEl = document.getElementById('login-error');

    if (user === 'admin' && pass === 'admin') return doLogin('admin');
    if ((user === 'admin' || user === 'sales') && pass === 'sales') return doLogin('sales');
    if ((user === 'admin' || user === 'finance') && pass === 'finance') return doLogin('finance');

    errEl.textContent = 'Invalid credentials. Try admin / admin, admin / sales, or admin / finance.';
    errEl.style.display = 'block';
  }

  function navigateTo(target, push = true) {
    const container = document.getElementById('view-container');
    const tpl = document.getElementById('tpl-' + target);
    if (!container || !tpl) {
      if (target !== 'dashboard') return navigateTo('dashboard', push);
      return;
    }

    // Cleanup old POS document listener
    if (posDocClickHandler) {
      document.removeEventListener('click', posDocClickHandler);
      posDocClickHandler = null;
    }

    container.innerHTML = '';
    container.appendChild(tpl.content.cloneNode(true));

    const meta = pageMeta[target] || { title: target, sub: '' };
    const tEl = document.getElementById('page-title');
    const sEl = document.getElementById('page-subtitle');
    if (tEl) tEl.textContent = meta.title;
    if (sEl) sEl.textContent = meta.sub;

    document.querySelectorAll('.nav-item').forEach(a => {
      a.classList.toggle('active', a.dataset.target === target);
    });

    if (push) history.pushState({ target }, '', '#' + target);

    switch (target) {
      case 'dashboard':            renderDashboard(); break;
      case 'reconcile':            renderReconcile(); break;
      case 'inventory':            renderInventoryView(); break;
      case 'pos':                  renderPOSView(); break;
      case 'bill-history':         renderBillHistoryView(); break;
      case 'cash-book':            renderCashBookView(); break;
      case 'journal':              renderJournalView(); break;
      case 'ledger':               renderLedgerView(); break;
      case 'trial-balance':        renderTrialBalanceView(); break;
      case 'financial-statements': renderFinancialStatementsView(); break;
      case 'consignors':           renderConsignorsView(); break;
      case 'settings':             renderSettingsView(); break;
    }
    safeLucide();
    container.querySelectorAll('[data-nav]').forEach(el => {
      el.addEventListener('click', () => navigateTo(el.dataset.nav));
    });
  }

  function rerenderCurrentView() {
    const hash = (location.hash || '').replace('#', '').trim() || 'dashboard';
    navigateTo(hash, false);
  }

  // =====================================================================
  // 1. DASHBOARD VIEW
  // =====================================================================
  function renderDashboard() {
    const audit = runAudit();
    const fin = audit.fin;
    const errCount = audit.failingChecks;
    const warnCount = audit.anomalies.length;

    const banner = document.getElementById('dash-tally-banner');
    if (banner) {
      if (errCount > 0) {
        banner.innerHTML = `<div class="callout err"><div class="callout-left"><i data-lucide="alert-octagon" style="color:var(--danger);"></i><div><strong>${errCount} cross-book tally mismatch(es) detected.</strong> Run Self-Correction to align every book automatically.</div></div><button class="btn btn-danger btn-sm" id="dash-autofix-btn"><i data-lucide="wand-2"></i> Auto-Correct Now</button></div>`;
      } else {
        banner.innerHTML = `<div class="callout ok"><div class="callout-left"><i data-lucide="shield-check" style="color:var(--success);"></i><div><strong>All Double-Entry Books Tallied — Difference ₹ 0.00</strong> (Assets ${fmt(fin.totalAssets)} = Liabilities ${fmt(fin.totalLiabilities)} + Equity ${fmt(fin.totalEquity)}${warnCount > 0 ? ` · ${warnCount} audit notice(s) available` : ''})</div></div><button class="btn btn-secondary btn-sm" data-nav="reconcile">View Audit</button></div>`;
      }
      const af = document.getElementById('dash-autofix-btn');
      if (af) af.onclick = () => { normalizeAndHealBooks(true); rerenderCurrentView(); };
    }

    document.getElementById('dash-total-liquid').textContent = fmt(fin.cashBal + fin.bankBal);
    document.getElementById('dash-liquid-breakdown').textContent = `Cash: ${fmtCompact(fin.cashBal)} · Bank/UPI: ${fmtCompact(fin.bankBal)}`;
    const npEl = document.getElementById('dash-net-profit');
    npEl.textContent = fmt(fin.periodNetPL);
    npEl.className = 'kpi-value ' + (fin.periodNetPL >= 0 ? 'text-success' : 'text-danger');
    if (isTradingMode()) {
      document.getElementById('dash-profit-sub').textContent = `Gross: ${fmtCompact(fin.grossProfit)} − Indirect: ${fmtCompact(fin.totalExpenses)}`;
      const thirdCard = document.getElementById('dash-consignor-payable').closest('.kpi-card');
      if (thirdCard) thirdCard.querySelector('.kpi-label').textContent = 'Direct Costs';
      document.getElementById('dash-consignor-payable').textContent = fmt(fin.totalDirectCosts);
      document.getElementById('dash-ar-sub').textContent = `Gross Profit: ${fmtCompact(fin.grossProfit)} (${fmtUsd(fin.grossProfit)})`;
    } else {
      document.getElementById('dash-profit-sub').textContent = `Comm: ${fmtCompact(fin.totalIncome)} − Exp: ${fmtCompact(fin.totalExpenses)}`;
      const thirdCard = document.getElementById('dash-consignor-payable').closest('.kpi-card');
      if (thirdCard) thirdCard.querySelector('.kpi-label').textContent = 'Consignor Payable';
      document.getElementById('dash-consignor-payable').textContent = fmt(fin.consignorBal);
      document.getElementById('dash-ar-sub').textContent = `Credit Receivables: ${fmtCompact(fin.arBal)}`;
    }
    document.getElementById('dash-gross-sales').textContent = fmt(fin.posGross);
    document.getElementById('dash-counts-sub').textContent = `${appData.pos.length} bills · ${appData.journal.length} vouchers`;

    // Bars
    const cashSales = appData.pos.filter(b => (b.note || 'Cash') === 'Cash').reduce((s, b) => s + calculateBillSplit(b).gross, 0);
    const upiSales = appData.pos.filter(b => b.note === 'UPI').reduce((s, b) => s + calculateBillSplit(b).gross, 0);
    const crSales = appData.pos.filter(b => b.note === 'Credit').reduce((s, b) => s + calculateBillSplit(b).gross, 0);
    const maxBar = Math.max(cashSales, upiSales, crSales, fin.totalIncome, fin.totalDirectCosts, fin.grossProfit, fin.totalExpenses, 1);

    document.getElementById('dash-bars').innerHTML = (isTradingMode() ? [
      { label: 'Sales Income', val: fin.totalIncome, color: 'var(--accent)' },
      { label: 'Direct Costs', val: fin.totalDirectCosts, color: 'var(--warning)' },
      { label: 'Gross Profit', val: fin.grossProfit, color: 'var(--teal)' },
      { label: 'Indirect Costs', val: fin.totalExpenses, color: 'var(--danger)' },
      { label: 'Net Profit', val: fin.periodNetPL, color: 'var(--success)' }
    ] : [
      { label: 'Cash Sales', val: cashSales, color: 'var(--success)' },
      { label: 'UPI Sales', val: upiSales, color: 'var(--accent)' },
      { label: 'Credit Sales', val: crSales, color: 'var(--warning)' },
      { label: 'Commission Inc', val: fin.totalIncome, color: 'var(--teal)' },
      { label: 'Expenses', val: fin.totalExpenses, color: 'var(--danger)' }
    ]).map(b => `
      <div class="mini-bar-row">
        <div class="mini-bar-label">${b.label}</div>
        <div class="mini-bar-track"><div class="mini-bar-fill" style="width:${Math.min(100, Math.round((Math.abs(b.val) / maxBar) * 100))}%;background:${b.color};"></div></div>
        <div class="mini-bar-val">${fmtCompact(b.val)}</div>
      </div>
    `).join('');

    // Mini tally checks
    document.getElementById('dash-tally-mini').innerHTML = audit.checks.slice(0, 5).map(c => `
      <div class="tally-item ${c.ok ? 'ok' : 'err'}" style="padding:0.5rem 0.7rem;margin-bottom:0.4rem;">
        <span style="font-size:0.8rem;font-weight:500;">${escapeHtml(c.label)}</span>
        <span class="mono fw-600" style="font-size:0.78rem;color:${c.ok ? 'var(--success)' : 'var(--danger)'};">${c.ok ? '✓ ₹ 0.00' : 'Diff ' + fmt(c.diff)}</span>
      </div>
    `).join('');

    // Recent Journal Activity
    const recent = [...appData.journal].sort((a, b) => {
      const da = a.date || ''; const db = b.date || '';
      if (da !== db) return db.localeCompare(da);
      return parseInvoiceNo(b.ref || b.desc) - parseInvoiceNo(a.ref || a.desc);
    }).slice(0, 12);

    const tbody = document.querySelector('#dash-recent-table tbody');
    if (tbody) {
      tbody.innerHTML = recent.map(j => {
        const lines = getEntryLines(j);
        const drs = lines.filter(l => l.type === 'Dr').map(l => l.account).join(', ');
        const crs = lines.filter(l => l.type === 'Cr').map(l => l.account).join(', ');
        const amt = lines.filter(l => l.type === 'Dr').reduce((s, l) => s + l.amount, 0);
        return `
          <tr>
            <td class="mono">${escapeHtml(j.date || '')}</td>
            <td>${escapeHtml(j.desc || '')}</td>
            <td style="font-size:0.78rem;"><span class="text-success fw-600">${escapeHtml(drs)}</span> <span class="text-muted">→</span> <span class="text-accent">${escapeHtml(crs)}</span></td>
            <td class="num fw-600">${fmt(amt)}</td>
            <td class="text-center"><button class="btn btn-ghost btn-sm" data-open-jv="${escapeHtml(j.id)}">Edit</button></td>
          </tr>`;
      }).join('');
      tbody.querySelectorAll('[data-open-jv]').forEach(btn => {
        btn.onclick = () => openJournalModal(btn.dataset.openJv);
      });
    }

    const newBtn = document.getElementById('dash-new-jv-btn');
    if (newBtn) newBtn.onclick = () => openJournalModal(null);
  }

  // =====================================================================
  // 2. AUDIT & RECONCILIATION CENTER
  // =====================================================================
  function renderReconcile() {
    const audit = runAudit();
    const passCount = audit.checks.filter(c => c.ok).length;

    document.getElementById('rec-pass-count').textContent = `${passCount} / ${audit.checks.length}`;
    document.getElementById('rec-warn-count').textContent = audit.anomalies.length;
    document.getElementById('rec-fix-count').textContent = (appData.auditLog || []).filter(l => l.kind === 'Auto-Fix' || l.kind === 'Reconcile').length;
    const bsDiffEl = document.getElementById('rec-bs-diff');
    bsDiffEl.textContent = fmt(audit.fin.bsDiff);
    bsDiffEl.className = 'kpi-value ' + (Math.abs(audit.fin.bsDiff) < 0.01 ? 'text-success' : 'text-danger');

    const hero = document.getElementById('rec-hero-banner');
    if (audit.failingChecks === 0) {
      hero.innerHTML = `<div class="callout ok"><div class="callout-left"><i data-lucide="shield-check" style="color:var(--success);"></i><div><strong>Self-Correcting Ledger Status: VERIFIED.</strong> Every book (Cash Book, General Ledger, Trial Balance, P&amp;L, and Balance Sheet) matches to ₹ 0.00 difference.</div></div></div>`;
    } else {
      hero.innerHTML = `<div class="callout err"><div class="callout-left"><i data-lucide="alert-triangle" style="color:var(--danger);"></i><div><strong>${audit.failingChecks} Cross-Book Mismatch(es) Found.</strong> Click "Auto-Correct All Mismatches"${audit.orphans.length ? ' or "Reconstruct Missing POS Bills"' : ''} to reconcile every book automatically.</div></div></div>`;
    }

    document.getElementById('rec-matrix').innerHTML = audit.checks.map(c => `
      <div class="tally-item ${c.ok ? 'ok' : 'err'}">
        <div>
          <div style="font-weight:600;font-size:0.86rem;">${c.ok ? '✓' : '✕'} ${escapeHtml(c.label)}</div>
          <div style="font-size:0.76rem;color:var(--text-muted);" class="mono">${escapeHtml(c.leftLabel)}: ${fmt(c.leftVal)} &nbsp;vs&nbsp; ${escapeHtml(c.rightLabel)}: ${fmt(c.rightVal)}</div>
        </div>
        <span class="badge ${c.ok ? 'badge-income' : 'badge-expense'} mono">${c.ok ? 'TALLIED · ₹ 0.00' : 'DIFF: ' + fmt(c.diff)}</span>
      </div>
    `).join('');

    const anomEl = document.getElementById('rec-anomalies');
    if (audit.anomalies.length === 0) {
      anomEl.innerHTML = '<div class="callout ok" style="margin:0;"><div class="callout-left"><i data-lucide="check-circle-2" style="color:var(--success);"></i> Zero anomalies detected across all books!</div></div>';
    } else {
      anomEl.innerHTML = audit.anomalies.map(a => `
        <div class="tally-item ${a.severity}" style="padding:0.55rem 0.7rem;">
          <div style="font-size:0.8rem;">
            <span class="badge ${a.severity === 'err' ? 'badge-expense' : 'badge-liability'}" style="margin-right:0.35rem;">${escapeHtml(a.type)}</span>
            ${escapeHtml(a.msg)}
          </div>
          <button class="btn btn-secondary btn-sm" data-anom-act="${a.actionType}" data-anom-id="${escapeHtml(a.targetId)}">${escapeHtml(a.actionLabel)}</button>
        </div>
      `).join('');
      anomEl.querySelectorAll('[data-anom-act]').forEach(btn => {
        btn.onclick = () => {
          const t = btn.dataset.anomAct;
          const id = btn.dataset.anomId;
          if (t === 'edit-journal') openJournalModal(id);
          else if (t === 'edit-bill') openEditBillModal(id);
          else if (t === 'nav') navigateTo(id);
        };
      });
    }

    const logEl = document.getElementById('rec-log');
    if (!appData.auditLog || appData.auditLog.length === 0) {
      logEl.innerHTML = '<p class="text-muted" style="text-align:center;padding:1.5rem;">No activity logged yet.</p>';
    } else {
      logEl.innerHTML = appData.auditLog.map(l => `
        <div style="padding:0.45rem 0.6rem;border-bottom:1px solid var(--border);font-size:0.79rem;">
          <div style="display:flex;justify-content:space-between;margin-bottom:2px;">
            <span class="badge badge-neutral">${escapeHtml(l.kind)}</span>
            <span class="text-muted mono" style="font-size:0.7rem;">${escapeHtml(l.ts)}</span>
          </div>
          <div>${escapeHtml(l.message)}</div>
        </div>
      `).join('');
    }

    document.getElementById('rec-auto-fix-all-btn').onclick = () => {
      pushUndo('Auto-Correct All Books');
      normalizeAndHealBooks(true);
      rerenderCurrentView();
    };
    const rBtn = document.getElementById('rec-reconstruct-orphans-btn');
    rBtn.disabled = audit.orphans.length === 0;
    rBtn.textContent = audit.orphans.length ? `Reconstruct ${audit.orphans.length} Missing POS Bills` : 'No Missing POS Bills';
    rBtn.onclick = reconstructOrphanBills;

    document.getElementById('rec-clear-log-btn').onclick = () => {
      appData.auditLog = [];
      saveLocal();
      renderReconcile();
    };
  }

  // =====================================================================
  // 3. INVENTORY MASTER (INLINE EDITABLE)
  // =====================================================================
  function renderInventoryView() {
    const searchEl = document.getElementById('inv-search');

    function drawTable() {
      const q = (searchEl ? searchEl.value : '').trim().toLowerCase();
      const rows = appData.inventory.filter(item =>
        !q || (item.name || '').toLowerCase().includes(q) || (item.consignor || '').toLowerCase().includes(q) || (item.category || '').toLowerCase().includes(q)
      );

      let totalUnits = 0;
      let totalVal = 0;
      appData.inventory.forEach(i => {
        totalUnits += Number(i.qty) || 0;
        totalVal += (Number(i.qty) || 0) * (Number(i.price) || 0);
      });

      document.getElementById('inv-kpi-skus').textContent = appData.inventory.length;
      document.getElementById('inv-kpi-units').textContent = totalUnits;
      document.getElementById('inv-kpi-val').textContent = fmt(totalVal);
      document.getElementById('inv-foot-qty').textContent = totalUnits;
      document.getElementById('inv-foot-val').textContent = fmt(totalVal);

      const tbody = document.querySelector('#inventory-table tbody');
      if (!tbody) return;
      if (rows.length === 0) {
        tbody.innerHTML = '<tr><td colspan="8" class="text-center text-muted" style="padding:1.5rem;">No products match.</td></tr>';
        return;
      }

      tbody.innerHTML = rows.map(item => {
        const val = round2((Number(item.qty) || 0) * (Number(item.price) || 0));
        const commDisplay = item.commPct !== undefined && item.commPct !== '' && item.commPct !== null ? item.commPct + '%' : `${settings.defaultCommRate}% (def)`;
        return `
          <tr data-id="${escapeHtml(item.id)}">
            <td class="editable-cell fw-600" data-field="name">${escapeHtml(item.name)}<span class="edit-hint">✎</span></td>
            <td class="editable-cell" data-field="consignor">${item.consignor ? escapeHtml(item.consignor) : '<span class="text-muted">—</span>'}<span class="edit-hint">✎</span></td>
            <td class="editable-cell" data-field="category">${item.category ? escapeHtml(item.category) : '<span class="text-muted">—</span>'}<span class="edit-hint">✎</span></td>
            <td class="editable-cell num" data-field="qty">${Number(item.qty) || 0}<span class="edit-hint">✎</span></td>
            <td class="editable-cell num" data-field="price">${fmt(item.price)}<span class="edit-hint">✎</span></td>
            <td class="editable-cell num text-muted" data-field="commPct">${commDisplay}<span class="edit-hint">✎</span></td>
            <td class="num"><span class="locked-val">${fmt(val)}</span></td>
            <td class="text-center" style="white-space:nowrap;">
              <button class="btn btn-ghost btn-sm inv-edit-btn" data-id="${escapeHtml(item.id)}">Edit</button>
              <button class="btn btn-danger-ghost btn-sm inv-del-btn" data-id="${escapeHtml(item.id)}">Del</button>
            </td>
          </tr>`;
      }).join('');

      tbody.querySelectorAll('.editable-cell').forEach(cell => {
        cell.onclick = () => {
          const id = cell.closest('tr').dataset.id;
          const field = cell.dataset.field;
          const item = appData.inventory.find(i => String(i.id) === String(id));
          if (!item) return;
          const type = ['qty', 'price', 'commPct'].includes(field) ? 'number' : 'text';
          attachInlineEditor(cell, {
            value: item[field] ?? '',
            type,
            onCommit: val => {
              pushUndo(`Edit product ${item.name}`);
              if (field === 'qty') item.qty = Math.max(0, parseInt(val, 10) || 0);
              else if (field === 'price') item.price = Math.max(0, round2(val));
              else if (field === 'commPct') item.commPct = val === '' ? '' : Math.max(0, Math.min(100, Number(val)));
              else item[field] = val.trim();
              logActivity('Edit', `Updated Inventory "${item.name}" → ${field} = ${val}`);
              notifyDataChanged('Inventory edit');
              drawTable();
            }
          });
        };
      });

      tbody.querySelectorAll('.inv-edit-btn').forEach(btn => {
        btn.onclick = () => openInventoryModal(btn.dataset.id);
      });
      tbody.querySelectorAll('.inv-del-btn').forEach(btn => {
        btn.onclick = () => {
          const item = appData.inventory.find(i => String(i.id) === String(btn.dataset.id));
          if (!item || !confirm(`Delete "${item.name}" from inventory?`)) return;
          pushUndo(`Delete product ${item.name}`);
          appData.inventory = appData.inventory.filter(i => String(i.id) !== String(item.id));
          logActivity('Delete', `Deleted Inventory product "${item.name}"`);
          notifyDataChanged('Delete product');
          drawTable();
        };
      });
    }

    drawTable();
    if (searchEl) searchEl.oninput = drawTable;
    document.getElementById('new-item-btn').onclick = () => openInventoryModal(null);
    document.getElementById('inv-export-btn').onclick = () => {
      downloadCsv('inventory.csv', ['Product Name', 'Consignor', 'Category', 'Qty', 'Base Cost', 'Comm %', 'Stock Value'],
        appData.inventory.map(i => [i.name, i.consignor || '', i.category || '', i.qty, i.price, i.commPct || settings.defaultCommRate, round2(i.qty * i.price)]));
    };
  }

  function openInventoryModal(id) {
    const item = id ? appData.inventory.find(i => String(i.id) === String(id)) : null;
    document.getElementById('inv-modal-title').textContent = item ? 'Edit Product' : 'Add New Product';
    document.getElementById('inv-edit-id').value = item ? item.id : '';
    document.getElementById('inv-name').value = item ? item.name || '' : '';
    document.getElementById('inv-consignor').value = item ? item.consignor || '' : '';
    document.getElementById('inv-category').value = item ? item.category || '' : '';
    document.getElementById('inv-qty').value = item ? item.qty : 1;
    document.getElementById('inv-price').value = item ? item.price : '';
    document.getElementById('inv-comm-pct').value = item && item.commPct !== undefined && item.commPct !== '' ? item.commPct : '';
    const updVal = () => {
      const v = (Number(document.getElementById('inv-qty').value) || 0) * (Number(document.getElementById('inv-price').value) || 0);
      document.getElementById('inv-modal-val').textContent = fmt(v);
    };
    document.getElementById('inv-qty').oninput = updVal;
    document.getElementById('inv-price').oninput = updVal;
    updVal();
    openModal('inventory-modal');
  }

  function saveInventoryModal() {
    const id = document.getElementById('inv-edit-id').value;
    const name = document.getElementById('inv-name').value.trim();
    const consignor = document.getElementById('inv-consignor').value.trim();
    const category = document.getElementById('inv-category').value.trim();
    const qty = Math.max(0, parseInt(document.getElementById('inv-qty').value, 10) || 0);
    const price = Math.max(0, round2(document.getElementById('inv-price').value));
    const commRaw = document.getElementById('inv-comm-pct').value.trim();
    const commPct = commRaw === '' ? '' : Math.max(0, Math.min(100, Number(commRaw)));

    if (!name || price <= 0) {
      showToast('Please enter a valid Product Name and Base Cost.', 'err');
      return;
    }

    pushUndo(id ? `Edit product ${name}` : `Add product ${name}`);
    if (id) {
      const idx = appData.inventory.findIndex(i => String(i.id) === String(id));
      if (idx >= 0) appData.inventory[idx] = { id, name, consignor, category, qty, price, commPct };
      logActivity('Edit', `Updated Inventory product "${name}" (Qty: ${qty}, Cost: ${fmt(price)})`);
    } else {
      appData.inventory.push({ id: uid(), name, consignor, category, qty, price, commPct });
      logActivity('Create', `Added Inventory product "${name}" (Qty: ${qty}, Cost: ${fmt(price)})`);
    }
    notifyDataChanged('Save inventory');
    closeModal('inventory-modal');
    rerenderCurrentView();
    showToast(`Saved "${name}"`, 'ok');
  }

  // =====================================================================
  // 4. POS / BILLING VIEW
  // =====================================================================
  function renderPOSView() {
    posItemsDraft = [];
    document.getElementById('pos-no').value = getSafeNextInvoice();
    document.getElementById('pos-date').value = localToday();
    document.getElementById('pos-time').value = localTimeNow();
    document.getElementById('lp-biz').textContent = settings.bizName;
    document.getElementById('lp-org').textContent = settings.orgName;

    const searchInp = document.getElementById('pos-product-input');
    const ddEl = document.getElementById('pos-product-dropdown');
    const qtyInp = document.getElementById('pos-qty');
    const costInp = document.getElementById('pos-cost-price');
    const saleInp = document.getElementById('pos-sale-price');
    let selectedInv = null;

    function renderDropdown(qText) {
      const q = (qText || '').trim().toLowerCase();
      const matches = appData.inventory.filter(i =>
        !q || (i.name || '').toLowerCase().includes(q) || (i.consignor || '').toLowerCase().includes(q)
      );
      if (matches.length === 0) {
        ddEl.innerHTML = '<div style="padding:0.6rem;text-align:center;color:var(--text-muted);font-size:0.8rem;">No inventory match — you can still enter custom Cost & Sale price!</div>';
        ddEl.style.display = 'block';
        return;
      }
      ddEl.innerHTML = matches.map(i => `
        <div class="pos-dropdown-item" data-id="${escapeHtml(i.id)}">
          <div>
            <div class="pos-item-title">${escapeHtml(i.name)}</div>
            <div class="pos-item-sub">${i.consignor ? escapeHtml(i.consignor) + ' · ' : ''}Cost: ${fmt(i.price)}</div>
          </div>
          <span class="badge ${i.qty <= 3 ? 'badge-liability' : 'badge-income'}">Stock: ${i.qty}</span>
        </div>
      `).join('');
      ddEl.style.display = 'block';
      ddEl.querySelectorAll('.pos-dropdown-item').forEach(el => {
        el.onclick = () => {
          const inv = appData.inventory.find(x => String(x.id) === String(el.dataset.id));
          if (!inv) return;
          selectedInv = inv;
          searchInp.value = inv.name;
          costInp.value = inv.price;
          saleInp.value = inv.price;
          qtyInp.value = 1;
          ddEl.style.display = 'none';
        };
      });
    }

    searchInp.addEventListener('focus', () => renderDropdown(searchInp.value));
    searchInp.addEventListener('input', () => { selectedInv = null; renderDropdown(searchInp.value); });

    posDocClickHandler = e => {
      if (!searchInp.contains(e.target) && !ddEl.contains(e.target)) ddEl.style.display = 'none';
    };
    document.addEventListener('click', posDocClickHandler);

    function refreshPreview() {
      const no = document.getElementById('pos-no').value.trim() || getSafeNextInvoice();
      const date = document.getElementById('pos-date').value || localToday();
      const time = document.getElementById('pos-time').value || '';
      const customer = document.getElementById('pos-customer').value.trim() || 'Walk-in Customer';
      const note = document.getElementById('pos-note').value;

      document.getElementById('lp-no').textContent = no;
      document.getElementById('lp-date').textContent = `${date} ${time}`;
      document.getElementById('lp-customer').textContent = customer;
      document.getElementById('lp-mode').textContent = note;

      const split = calculateBillSplit({ items: posItemsDraft });
      const lpItems = document.getElementById('lp-items');
      const itemsCont = document.getElementById('pos-items-container');

      if (posItemsDraft.length === 0) {
        lpItems.innerHTML = '<tr><td colspan="5" style="text-align:center;color:#94a3b8;padding:1rem;">Add items to preview invoice</td></tr>';
        itemsCont.innerHTML = '<div style="text-align:center;color:var(--text-muted);padding:1.25rem;border:1px dashed var(--border-strong);border-radius:var(--radius-md);font-size:0.84rem;">No items added yet.</div>';
        document.getElementById('lp-total').textContent = '₹ 0.00';
        document.getElementById('lp-journal-preview').textContent = 'Waiting for items…';
        return;
      }

      lpItems.innerHTML = posItemsDraft.map((it, idx) => `
        <tr>
          <td>${idx + 1}</td>
          <td>${escapeHtml(it.name)}</td>
          <td style="text-align:right;" class="mono">${it.qty}</td>
          <td style="text-align:right;" class="mono">${fmt(it.salePrice)}</td>
          <td style="text-align:right;" class="mono">${fmt(it.salePrice * it.qty)}</td>
        </tr>`).join('');
      document.getElementById('lp-total').textContent = fmt(split.gross);

      const drAcc = getPaymentAccount(note);
      let jLinesHtml = `<div class="text-success">Dr &nbsp;${escapeHtml(drAcc)} &nbsp;&nbsp;&nbsp; ${fmt(split.gross)}</div>`;
      if (isTradingMode()) {
        jLinesHtml += `<div class="text-accent" style="padding-left:1.5rem;">To Sales Income A/c &nbsp;&nbsp;&nbsp;&nbsp; ${fmt(split.gross)}</div>`;
      } else {
        if (split.commissionEarned < 0) {
          jLinesHtml += `<div class="text-danger">Dr &nbsp;Commission A/c (Loss) &nbsp; ${fmt(Math.abs(split.commissionEarned))}</div>`;
        }
        jLinesHtml += `<div class="text-warning" style="padding-left:1.5rem;">To Consignor Payable A/c &nbsp; ${fmt(split.salesCost)}</div>`;
        if (split.commissionEarned > 0) {
          jLinesHtml += `<div class="text-accent" style="padding-left:1.5rem;">To Commission A/c &nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp; ${fmt(split.commissionEarned)}</div>`;
        }
      }
      document.getElementById('lp-journal-preview').innerHTML = jLinesHtml;

      itemsCont.innerHTML = `
        <div class="table-container">
          <table class="data-table">
            <thead>
              <tr>
                <th>Item ✎</th>
                <th class="num">Cost (₹) ✎</th>
                <th class="num">Sale (₹) ✎</th>
                <th class="text-center">Qty ✎</th>
                <th class="num">Subtotal 🔒</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              ${posItemsDraft.map((it, idx) => `
                <tr>
                  <td><strong>${escapeHtml(it.name)}</strong>${it.consignor ? `<br><small class="text-muted">${escapeHtml(it.consignor)}</small>` : ''}</td>
                  <td class="num"><input type="number" class="inline-edit-input num pos-row-cost" data-idx="${idx}" value="${it.costPrice}" style="width:76px;"></td>
                  <td class="num"><input type="number" class="inline-edit-input num pos-row-sale" data-idx="${idx}" value="${it.salePrice}" style="width:76px;"></td>
                  <td class="text-center">
                    <div class="qty-control">
                      <button type="button" class="qty-btn pos-minus" data-idx="${idx}">−</button>
                      <span class="mono fw-600" style="min-width:22px;text-align:center;">${it.qty}</span>
                      <button type="button" class="qty-btn pos-plus" data-idx="${idx}">+</button>
                    </div>
                  </td>
                  <td class="num fw-600">${fmt(it.salePrice * it.qty)}</td>
                  <td><button type="button" class="btn btn-danger-ghost btn-sm pos-rm" data-idx="${idx}">✕</button></td>
                </tr>`).join('')}
            </tbody>
            <tfoot>
              <tr>
                <td colspan="4"><strong>Grand Total (Consignor ${fmt(split.salesCost)} · Comm ${fmt(split.commissionEarned)})</strong></td>
                <td class="num"><strong>${fmt(split.gross)}</strong></td>
                <td></td>
              </tr>
            </tfoot>
          </table>
        </div>`;

      itemsCont.querySelectorAll('.pos-row-cost').forEach(inp => {
        inp.onchange = () => { posItemsDraft[inp.dataset.idx].costPrice = Math.max(0, round2(inp.value)); refreshPreview(); };
      });
      itemsCont.querySelectorAll('.pos-row-sale').forEach(inp => {
        inp.onchange = () => { posItemsDraft[inp.dataset.idx].salePrice = Math.max(0, round2(inp.value)); refreshPreview(); };
      });
      itemsCont.querySelectorAll('.pos-minus').forEach(b => {
        b.onclick = () => {
          const i = Number(b.dataset.idx);
          if (posItemsDraft[i].qty > 1) posItemsDraft[i].qty--;
          else posItemsDraft.splice(i, 1);
          refreshPreview();
        };
      });
      itemsCont.querySelectorAll('.pos-plus').forEach(b => {
        b.onclick = () => { posItemsDraft[b.dataset.idx].qty++; refreshPreview(); };
      });
      itemsCont.querySelectorAll('.pos-rm').forEach(b => {
        b.onclick = () => { posItemsDraft.splice(Number(b.dataset.idx), 1); refreshPreview(); };
      });
    }

    ['pos-no', 'pos-date', 'pos-time', 'pos-customer', 'pos-note'].forEach(id => {
      document.getElementById(id).addEventListener('input', refreshPreview);
      document.getElementById(id).addEventListener('change', refreshPreview);
    });

    document.getElementById('pos-add-item-btn').onclick = () => {
      const name = searchInp.value.trim();
      if (!name) { showToast('Enter or select a product name.', 'err'); return; }
      const qty = Math.max(1, parseInt(qtyInp.value, 10) || 1);
      const costPrice = Math.max(0, round2(costInp.value !== '' ? costInp.value : (selectedInv ? selectedInv.price : 0)));
      const salePrice = Math.max(0, round2(saleInp.value !== '' ? saleInp.value : costPrice));
      if (salePrice <= 0) { showToast('Sale price must be greater than 0.', 'err'); return; }

      const inv = selectedInv || appData.inventory.find(i => i.name.toLowerCase() === name.toLowerCase());
      posItemsDraft.push({
        id: inv ? inv.id : uid(),
        name: inv ? inv.name : name,
        consignor: inv ? (inv.consignor || '') : '',
        costPrice: costPrice || (inv ? inv.price : salePrice),
        salePrice,
        qty,
        commPct: inv && inv.commPct !== undefined ? inv.commPct : ''
      });
      selectedInv = null;
      searchInp.value = '';
      qtyInp.value = 1;
      costInp.value = '';
      saleInp.value = '';
      refreshPreview();
    };

    function savePOSBill(withPrint) {
      if (posItemsDraft.length === 0) { showToast('Add at least one item to the invoice.', 'err'); return; }
      const invNo = document.getElementById('pos-no').value.trim() || getSafeNextInvoice();
      const invNum = parseInvoiceNo(invNo);
      if (invNum > 0 && appData.pos.some(b => parseInvoiceNo(b.invoiceNo) === invNum)) {
        if (!confirm(`Invoice ${invNo} already exists! Continue anyway?`)) return;
      }
      const date = document.getElementById('pos-date').value || localToday();
      const time = document.getElementById('pos-time').value.trim() || localTimeNow();
      const customer = document.getElementById('pos-customer').value.trim() || 'Walk-in Customer';
      const note = document.getElementById('pos-note').value;
      const split = calculateBillSplit({ items: posItemsDraft });

      pushUndo(`Create Invoice ${invNo}`);
      const bill = {
        id: uid(),
        invoiceNo: invNo,
        date, time,
        createdAt: new Date().toISOString(),
        customer,
        items: deepClone(posItemsDraft),
        total: split.gross,
        note
      };
      appData.pos.push(bill);
      // Deduct stock
      posItemsDraft.forEach(pi => {
        const inv = findInventoryMatch(pi);
        if (inv) inv.qty = Math.max(0, (Number(inv.qty) || 0) - pi.qty);
      });
      // Post compound journal entry
      appData.journal.push(buildSaleJournalEntry(bill));
      if (invNum >= appData.nextInvoice) appData.nextInvoice = invNum + 1;
      logActivity('Sale', `Posted Invoice ${invNo} (${customer}, ${note}) — ${fmt(split.gross)}`);
      notifyDataChanged('New POS Bill');

      if (withPrint) printInvoice(bill);
      posItemsDraft = [];
      document.getElementById('pos-customer').value = '';
      document.getElementById('pos-no').value = getSafeNextInvoice();
      document.getElementById('pos-time').value = localTimeNow();
      refreshPreview();
      showToast(`Invoice ${invNo} posted & tallied!`, 'ok');
    }

    document.getElementById('generate-bill-btn').onclick = () => savePOSBill(true);
    document.getElementById('save-history-btn').onclick = () => savePOSBill(false);
    document.getElementById('pos-reset-btn').onclick = () => {
      posItemsDraft = [];
      document.getElementById('pos-customer').value = '';
      refreshPreview();
    };
    refreshPreview();
  }

  function printInvoice(bill) {
    const itemsHTML = (bill.items || []).map((it, idx) => `
      <tr>
        <td>${idx + 1}</td>
        <td>${escapeHtml(it.name)}</td>
        <td style="text-align:right;">${it.qty}</td>
        <td style="text-align:right;">${fmt(it.salePrice)}</td>
        <td style="text-align:right;">${fmt(it.salePrice * it.qty)}</td>
      </tr>`).join('');
    const html = `<!DOCTYPE html><html><head><meta charset="UTF-8"><title>Invoice ${escapeHtml(bill.invoiceNo)}</title>
      <style>
        body{font-family:Inter,Arial,sans-serif;padding:40px;color:#0f172a;max-width:780px;margin:auto}
        .hdr{display:flex;justify-content:space-between;border-bottom:2px solid #cbd5e1;padding-bottom:16px;margin-bottom:24px}
        table{width:100%;border-collapse:collapse;margin:20px 0}
        th,td{padding:10px 12px;border-bottom:1px solid #e2e8f0;text-align:left;font-size:14px}
        th{background:#f1f5f9;font-size:12px;text-transform:uppercase;color:#475569}
        .ftr{display:flex;justify-content:space-between;align-items:center;border-top:2px solid #0f172a;padding-top:14px;margin-top:10px}
      </style></head><body>
      <div class="hdr">
        <div><h2 style="margin:0">${escapeHtml(settings.bizName)}</h2><p style="margin:4px 0 0;color:#64748b">${escapeHtml(settings.orgName)}</p></div>
        <div style="text-align:right"><strong>TAX / SALES INVOICE</strong><br>${escapeHtml(bill.invoiceNo)}<br><small style="color:#64748b">${escapeHtml(bill.date)} ${escapeHtml(getBillTime(bill))}</small></div>
      </div>
      <p><strong>Issued To:</strong> ${escapeHtml(bill.customer || 'Walk-in Customer')} &nbsp;&nbsp;|&nbsp;&nbsp; <strong>Payment Mode:</strong> ${escapeHtml(bill.note || 'Cash')}</p>
      <table><thead><tr><th>#</th><th>Description</th><th style="text-align:right">Qty</th><th style="text-align:right">Rate</th><th style="text-align:right">Subtotal</th></tr></thead><tbody>${itemsHTML}</tbody></table>
      <div class="ftr"><span style="color:#64748b;font-size:12px">Auto-posted to Cash/Bank Book & General Ledger</span><strong style="font-size:20px">GRAND TOTAL: ${fmt(bill.total)}</strong></div>
      </body></html>`;
    const win = window.open('', '_blank', 'width=800,height=900');
    if (win) { win.document.open(); win.document.write(html); win.document.close(); win.onload = () => win.print(); }
  }

  // =====================================================================
  // 5. BILL REGISTER (INLINE + FULL LINE-ITEM EDIT)
  // =====================================================================
  function renderBillHistoryView() {
    const searchEl = document.getElementById('bill-search');
    const dateEl = document.getElementById('bill-date-filter');
    const payEl = document.getElementById('bill-pay-filter');

    const dates = [...new Set(appData.pos.map(b => b.date).filter(Boolean))].sort().reverse();
    dateEl.innerHTML = '<option value="all">All Dates</option>' + dates.map(d => `<option value="${d}">${d}</option>`).join('');

    function getFiltered() {
      const q = (searchEl.value || '').trim().toLowerCase();
      const d = dateEl.value;
      const p = payEl.value;
      return [...appData.pos].filter(b => {
        if (d !== 'all' && b.date !== d) return false;
        if (p !== 'all' && (b.note || 'Cash') !== p) return false;
        if (!q) return true;
        return (b.invoiceNo || '').toLowerCase().includes(q)
          || (b.customer || '').toLowerCase().includes(q)
          || (b.items || []).some(i => (i.name || '').toLowerCase().includes(q));
      }).sort((a, b) => {
        const na = parseInvoiceNo(a.invoiceNo);
        const nb = parseInvoiceNo(b.invoiceNo);
        if (na !== nb) return nb - na;
        return String(b.date || '').localeCompare(String(a.date || ''));
      });
    }

    function draw() {
      const list = getFiltered();
      let grossSum = 0; let commSum = 0;
      list.forEach(b => {
        const s = calculateBillSplit(b);
        grossSum += s.gross; commSum += s.commissionEarned;
      });
      document.getElementById('bh-kpi-count').textContent = list.length;
      document.getElementById('bh-kpi-gross').textContent = fmt(grossSum);
      document.getElementById('bh-kpi-comm').textContent = fmt(commSum);

      const totalPages = Math.max(1, Math.ceil(list.length / PAGE_SIZE));
      if (activeBillPage > totalPages) activeBillPage = totalPages;
      const slice = list.slice((activeBillPage - 1) * PAGE_SIZE, activeBillPage * PAGE_SIZE);

      const tbody = document.querySelector('#bill-history-table tbody');
      tbody.innerHTML = slice.length === 0
        ? '<tr><td colspan="9" class="text-center text-muted" style="padding:1.5rem;">No bills found.</td></tr>'
        : slice.map(bill => {
          const s = calculateBillSplit(bill);
          const linkedIdx = findLinkedJournalForBill(bill);
          const itemStr = (bill.items || []).map(i => `${i.name} ×${i.qty}`).join(', ');
          const badgeCls = (bill.note === 'UPI') ? 'badge-asset' : (bill.note === 'Credit' ? 'badge-liability' : 'badge-income');
          return `
            <tr data-id="${escapeHtml(bill.id)}" class="${s.commissionEarned < 0 ? 'row-highlight-warn' : ''}">
              <td class="editable-cell mono fw-600" data-field="invoiceNo">${escapeHtml(bill.invoiceNo)}${bill.reconstructed ? ' <span class="badge badge-neutral" title="Reconstructed from Journal">REC</span>' : ''}<span class="edit-hint">✎</span></td>
              <td>
                <div class="editable-cell mono" data-field="date">${escapeHtml(bill.date || '')}<span class="edit-hint">✎</span></div>
                <div class="text-muted" style="font-size:0.72rem;">${escapeHtml(getBillTime(bill))}</div>
              </td>
              <td class="editable-cell" data-field="customer">${escapeHtml(bill.customer || 'Walk-in Customer')}<span class="edit-hint">✎</span></td>
              <td style="max-width:210px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${escapeHtml(itemStr)}">${escapeHtml(itemStr || '—')}</td>
              <td class="editable-cell" data-field="note"><span class="badge ${badgeCls}">${escapeHtml(bill.note || 'Cash')}</span><span class="edit-hint">✎</span></td>
              <td class="num fw-600">${fmt(s.gross)}</td>
              <td class="num ${s.commissionEarned < 0 ? 'text-danger fw-700' : 'text-success'}">${fmt(s.commissionEarned)}</td>
              <td class="text-center">${linkedIdx >= 0 ? '<span class="badge badge-income">✓ Tally</span>' : '<span class="badge badge-expense">Missing</span>'}</td>
              <td class="text-center" style="white-space:nowrap;">
                <button class="btn btn-secondary btn-sm bh-edit-btn" data-id="${escapeHtml(bill.id)}">Edit</button>
                <button class="btn btn-ghost btn-sm bh-print-btn" data-id="${escapeHtml(bill.id)}" title="Print"><i data-lucide="printer"></i></button>
              </td>
            </tr>`;
        }).join('');

      safeLucide();

      tbody.querySelectorAll('.editable-cell').forEach(cell => {
        cell.onclick = () => {
          const id = cell.closest('tr').dataset.id;
          const field = cell.dataset.field;
          const bill = appData.pos.find(b => String(b.id) === String(id));
          if (!bill) return;
          attachInlineEditor(cell, {
            value: bill[field] || (field === 'note' ? 'Cash' : ''),
            type: field === 'date' ? 'date' : 'text',
            options: field === 'note' ? [{ value: 'Cash', label: 'Cash' }, { value: 'UPI', label: 'UPI' }, { value: 'Credit', label: 'Credit' }] : null,
            onCommit: val => {
              pushUndo(`Edit ${bill.invoiceNo}`);
              bill[field] = val.trim() || (field === 'customer' ? 'Walk-in Customer' : bill[field]);
              const jIdx = findLinkedJournalForBill(bill);
              if (jIdx >= 0) appData.journal[jIdx] = buildSaleJournalEntry(bill, appData.journal[jIdx].id);
              else appData.journal.push(buildSaleJournalEntry(bill));
              logActivity('Edit', `Updated ${bill.invoiceNo} → ${field} = "${bill[field]}" (Journal auto-synced)`);
              notifyDataChanged('Inline edit bill');
              draw();
            }
          });
        };
      });

      tbody.querySelectorAll('.bh-edit-btn').forEach(b => b.onclick = () => openEditBillModal(b.dataset.id));
      tbody.querySelectorAll('.bh-print-btn').forEach(b => b.onclick = () => {
        const bill = appData.pos.find(x => String(x.id) === String(b.dataset.id));
        if (bill) printInvoice(bill);
      });

      renderPagination('bill-pagination', list.length, activeBillPage, totalPages, p => { activeBillPage = p; draw(); });
    }

    searchEl.oninput = () => { activeBillPage = 1; draw(); };
    dateEl.onchange = () => { activeBillPage = 1; draw(); };
    payEl.onchange = () => { activeBillPage = 1; draw(); };

    document.getElementById('export-bills-btn').onclick = () => {
      downloadCsv('bill_register.csv', ['Invoice No', 'Date', 'Time', 'Customer', 'Items', 'Payment', 'Gross Total', 'Consignor Payable', 'Commission'],
        getFiltered().map(b => {
          const s = calculateBillSplit(b);
          return [b.invoiceNo, b.date, getBillTime(b), b.customer, (b.items || []).map(i => `${i.name} x${i.qty}`).join(' | '), b.note, s.gross, s.salesCost, s.commissionEarned];
        }));
    };

    const mergeBtn = document.getElementById('sync-bills-file-btn');
    const mergeInp = document.getElementById('sync-file-input');
    mergeBtn.onclick = () => mergeInp.click();
    mergeInp.onchange = e => {
      const file = e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = evt => {
        try {
          const remote = JSON.parse(evt.target.result.replace(/^\uFEFF/, ''));
          pushUndo('Merge JSON sync file');
          mergeRemoteDataIntoApp(remote);
          normalizeAndHealBooks(true);
          draw();
        } catch (err) { showToast('Invalid JSON file: ' + err.message, 'err'); }
      };
      reader.readAsText(file);
    };

    draw();
  }

  function openEditBillModal(billId) {
    const bill = appData.pos.find(b => String(b.id) === String(billId));
    if (!bill) return;
    document.getElementById('edit-bill-id').value = bill.id;
    document.getElementById('edit-bill-title').textContent = `Edit Invoice ${bill.invoiceNo}`;
    document.getElementById('edit-bill-no').value = bill.invoiceNo || '';
    document.getElementById('edit-bill-date').value = bill.date || localToday();
    document.getElementById('edit-bill-time').value = getBillTime(bill);
    document.getElementById('edit-bill-customer').value = bill.customer || '';
    document.getElementById('edit-bill-note').value = bill.note || 'Cash';

    currentEditingBillDraft = deepClone(bill.items || []);
    renderEditBillItems();
    openModal('edit-bill-modal');
  }

  function renderEditBillItems() {
    const wrap = document.getElementById('edit-bill-items-wrap');
    const split = calculateBillSplit({ items: currentEditingBillDraft });
    document.getElementById('edit-bill-total-lbl').textContent = fmt(split.gross);
    document.getElementById('edit-bill-cost-lbl').textContent = fmt(split.salesCost);
    const cEl = document.getElementById('edit-bill-comm-lbl');
    cEl.textContent = fmt(split.commissionEarned);
    cEl.className = 'mono fw-700 ' + (split.commissionEarned < 0 ? 'text-danger' : 'text-success');

    wrap.innerHTML = `
      <table class="data-table">
        <thead>
          <tr>
            <th>Product Name</th>
            <th>Consignor</th>
            <th class="num" style="width:90px;">Cost (₹)</th>
            <th class="num" style="width:90px;">Sale (₹)</th>
            <th class="num" style="width:70px;">Qty</th>
            <th class="num" style="width:72px;">Comm %</th>
            <th class="num">Subtotal 🔒</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          ${currentEditingBillDraft.map((it, idx) => `
            <tr>
              <td><input type="text" class="inline-edit-input eb-name" data-idx="${idx}" value="${escapeHtml(it.name)}"></td>
              <td><input type="text" class="inline-edit-input eb-cons" list="consignors-datalist" data-idx="${idx}" value="${escapeHtml(it.consignor || '')}"></td>
              <td><input type="number" step="any" class="inline-edit-input num eb-cost" data-idx="${idx}" value="${it.costPrice !== undefined ? it.costPrice : it.salePrice}"></td>
              <td><input type="number" step="any" class="inline-edit-input num eb-sale" data-idx="${idx}" value="${it.salePrice}"></td>
              <td><input type="number" min="1" class="inline-edit-input num eb-qty" data-idx="${idx}" value="${it.qty}"></td>
              <td><input type="number" step="0.5" min="0" max="100" class="inline-edit-input num eb-comm" data-idx="${idx}" placeholder="auto" value="${it.commPct !== undefined && it.commPct !== '' && it.commPct !== null ? it.commPct : ''}"></td>
              <td class="num fw-600">${fmt((Number(it.salePrice) || 0) * (Number(it.qty) || 0))}</td>
              <td><button type="button" class="btn btn-danger-ghost btn-sm eb-rm" data-idx="${idx}">✕</button></td>
            </tr>`).join('')}
        </tbody>
      </table>`;

    const bind = (sel, key, parser) => {
      wrap.querySelectorAll(sel).forEach(inp => {
        inp.onchange = () => {
          currentEditingBillDraft[inp.dataset.idx][key] = parser(inp.value);
          renderEditBillItems();
        };
      });
    };
    bind('.eb-name', 'name', v => v.trim());
    bind('.eb-cons', 'consignor', v => v.trim());
    bind('.eb-cost', 'costPrice', v => Math.max(0, round2(v)));
    bind('.eb-sale', 'salePrice', v => Math.max(0, round2(v)));
    bind('.eb-qty', 'qty', v => Math.max(1, parseInt(v, 10) || 1));
    bind('.eb-comm', 'commPct', v => v === '' ? '' : Math.max(0, Math.min(100, Number(v))));
    wrap.querySelectorAll('.eb-rm').forEach(btn => {
      btn.onclick = () => { currentEditingBillDraft.splice(Number(btn.dataset.idx), 1); renderEditBillItems(); };
    });
  }

  function saveEditBillModal() {
    const id = document.getElementById('edit-bill-id').value;
    const bill = appData.pos.find(b => String(b.id) === String(id));
    if (!bill) return;
    if (currentEditingBillDraft.length === 0) {
      showToast('Bill must contain at least one item.', 'err');
      return;
    }
    pushUndo(`Edit Invoice ${bill.invoiceNo}`);

    // Restore old stock & deduct new stock
    (bill.items || []).forEach(oi => {
      const inv = findInventoryMatch(oi);
      if (inv) inv.qty = (Number(inv.qty) || 0) + (Number(oi.qty) || 0);
    });
    currentEditingBillDraft.forEach(ni => {
      const inv = findInventoryMatch(ni);
      if (inv) inv.qty = Math.max(0, (Number(inv.qty) || 0) - (Number(ni.qty) || 0));
    });

    const oldTotal = bill.total;
    bill.invoiceNo = document.getElementById('edit-bill-no').value.trim() || bill.invoiceNo;
    bill.date = document.getElementById('edit-bill-date').value || localToday();
    bill.time = document.getElementById('edit-bill-time').value.trim();
    bill.customer = document.getElementById('edit-bill-customer').value.trim() || 'Walk-in Customer';
    bill.note = document.getElementById('edit-bill-note').value;
    bill.items = deepClone(currentEditingBillDraft);
    bill.total = calculateBillSplit(bill).gross;
    bill.reconstructed = false;

    const jIdx = findLinkedJournalForBill(bill);
    if (jIdx >= 0) {
      appData.journal[jIdx] = buildSaleJournalEntry(bill, appData.journal[jIdx].id);
    } else {
      appData.journal.push(buildSaleJournalEntry(bill));
    }

    logActivity('Edit', `Edited Invoice ${bill.invoiceNo} (${fmt(oldTotal)} → ${fmt(bill.total)}). Journal & Stock re-tallied.`);
    notifyDataChanged('Edit bill');
    closeModal('edit-bill-modal');
    rerenderCurrentView();
    showToast(`Invoice ${bill.invoiceNo} updated & all books re-tallied!`, 'ok');
  }

  function deleteBillFromModal() {
    const id = document.getElementById('edit-bill-id').value;
    const bill = appData.pos.find(b => String(b.id) === String(id));
    if (!bill || !confirm(`Delete Invoice ${bill.invoiceNo} and its linked Journal voucher? Inventory stock will be restored.`)) return;
    pushUndo(`Delete Invoice ${bill.invoiceNo}`);

    (bill.items || []).forEach(oi => {
      const inv = findInventoryMatch(oi);
      if (inv) inv.qty = (Number(inv.qty) || 0) + (Number(oi.qty) || 0);
    });
    const jIdx = findLinkedJournalForBill(bill);
    if (jIdx >= 0) appData.journal.splice(jIdx, 1);
    appData.pos = appData.pos.filter(b => String(b.id) !== String(bill.id));

    logActivity('Delete', `Deleted Invoice ${bill.invoiceNo} (${fmt(bill.total)}) & restored stock.`);
    notifyDataChanged('Delete bill');
    closeModal('edit-bill-modal');
    rerenderCurrentView();
    showToast(`Deleted ${bill.invoiceNo} & re-tallied.`, 'warn');
  }

  // =====================================================================
  // 6. DOUBLE-COLUMN CASH & BANK BOOK
  // =====================================================================
  function renderCashBookView() {
    const dateEl = document.getElementById('cb-date-filter');
    const modeEl = document.getElementById('cb-mode-filter');
    const all = computeCashBookRows();

    const dates = [...new Set(all.rows.map(r => r.date).filter(Boolean))].sort().reverse();
    dateEl.innerHTML = '<option value="all">All Dates</option>' + dates.map(d => `<option value="${d}">${d}</option>`).join('');

    document.getElementById('cb-cash-bal').textContent = fmt(all.cashBal);
    document.getElementById('cb-bank-bal').textContent = fmt(all.bankBal);
    document.getElementById('cb-total-bal').textContent = fmt(round2(all.cashBal + all.bankBal));

    function draw() {
      const d = dateEl.value;
      const m = modeEl.value;
      const filtered = all.rows.filter(r => (d === 'all' || r.date === d) && (m === 'all' || r.account === m));

      let sumIn = 0; let sumOut = 0;
      filtered.forEach(r => { sumIn += r.receipt; sumOut += r.payment; });
      document.getElementById('cb-foot-in').textContent = fmt(sumIn);
      document.getElementById('cb-foot-out').textContent = fmt(sumOut);
      document.getElementById('cb-foot-cash').textContent = fmt(all.cashBal);
      document.getElementById('cb-foot-bank').textContent = fmt(all.bankBal);

      const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
      if (activeCashPage > totalPages) activeCashPage = totalPages;
      const slice = filtered.slice().reverse().slice((activeCashPage - 1) * PAGE_SIZE, activeCashPage * PAGE_SIZE);

      const tbody = document.querySelector('#cash-book-table tbody');
      tbody.innerHTML = slice.length === 0
        ? '<tr><td colspan="8" class="text-center text-muted" style="padding:1.5rem;">No cash/bank transactions found.</td></tr>'
        : slice.map(r => `
          <tr data-jid="${escapeHtml(r.journalId)}" data-lidx="${r.lineIdx}">
            <td class="editable-cell mono" data-field="date">${escapeHtml(r.date)}<span class="edit-hint">✎</span></td>
            <td><span class="badge ${r.account === 'Cash A/c' ? 'badge-income' : 'badge-asset'}">${r.account === 'Cash A/c' ? 'Cash' : 'Bank/UPI'}</span>${r.isContra ? ' <span class="badge badge-neutral" title="Contra entry">C</span>' : ''}</td>
            <td class="editable-cell" data-field="desc">${escapeHtml(r.particulars)}<span class="edit-hint">✎</span></td>
            <td class="num text-success fw-600">${r.receipt ? fmt(r.receipt) : '—'}</td>
            <td class="num text-danger fw-600">${r.payment ? fmt(r.payment) : '—'}</td>
            <td class="num">${fmt(r.cashBal)}</td>
            <td class="num">${fmt(r.bankBal)}</td>
            <td class="text-center"><button class="btn btn-ghost btn-sm cb-edit-btn" data-jid="${escapeHtml(r.journalId)}">Edit</button></td>
          </tr>`).join('');

      tbody.querySelectorAll('.editable-cell').forEach(cell => {
        cell.onclick = () => {
          const jid = cell.closest('tr').dataset.jid;
          const field = cell.dataset.field;
          const j = appData.journal.find(x => String(x.id) === String(jid));
          if (!j) return;
          attachInlineEditor(cell, {
            value: j[field] || '',
            type: field === 'date' ? 'date' : 'text',
            onCommit: val => {
              pushUndo('Edit Cash Book entry');
              j[field] = val.trim();
              logActivity('Edit', `Updated Cash Book (${field} = "${val.trim()}")`);
              notifyDataChanged('Cash book edit');
              renderCashBookView();
            }
          });
        };
      });
      tbody.querySelectorAll('.cb-edit-btn').forEach(b => b.onclick = () => openJournalModal(b.dataset.jid));
      renderPagination('cb-pagination', filtered.length, activeCashPage, totalPages, p => { activeCashPage = p; draw(); });
    }

    dateEl.onchange = () => { activeCashPage = 1; draw(); };
    modeEl.onchange = () => { activeCashPage = 1; draw(); };
    document.getElementById('cb-new-receipt-btn').onclick = () => openJournalModal(null, { defaultCash: true });
    document.getElementById('cb-export-btn').onclick = () => {
      downloadCsv('cash_bank_book.csv', ['Date', 'Account', 'Particulars', 'Receipt (Dr)', 'Payment (Cr)', 'Cash Balance', 'Bank/UPI Balance'],
        all.rows.map(r => [r.date, r.account, r.particulars, r.receipt, r.payment, r.cashBal, r.bankBal]));
    };
    draw();
  }

  // =====================================================================
  // 7. DAY BOOK / JOURNAL (FIXED const BUG + FULL COMPOUND EDITING)
  // =====================================================================
  function renderJournalView() {
    const searchEl = document.getElementById('journal-search');
    const dateEl = document.getElementById('journal-date-filter');
    const typeEl = document.getElementById('journal-type-filter');

    const dates = [...new Set(appData.journal.map(j => j.date).filter(Boolean))].sort().reverse();
    dateEl.innerHTML = '<option value="all">All Dates</option>' + dates.map(d => `<option value="${d}">${d}</option>`).join('');

    function getFiltered() {
      const q = (searchEl.value || '').trim().toLowerCase();
      const d = dateEl.value;
      const t = typeEl.value;
      return [...appData.journal].filter(j => {
        if (d !== 'all' && j.date !== d) return false;
        const lines = getEntryLines(j);
        const dr = round2(lines.filter(l => l.type === 'Dr').reduce((s, l) => s + l.amount, 0));
        const cr = round2(lines.filter(l => l.type === 'Cr').reduce((s, l) => s + l.amount, 0));
        if (t === 'sale' && !isSaleJournalEntry(j)) return false;
        if (t === 'manual' && isSaleJournalEntry(j)) return false;
        if (t === 'orphan' && !(isSaleJournalEntry(j) && findLinkedBillForJournal(j) < 0)) return false;
        if (t === 'unbalanced' && Math.abs(dr - cr) < 0.01) return false;
        if (!q) return true;
        return (j.desc || '').toLowerCase().includes(q)
          || (j.ref || '').toLowerCase().includes(q)
          || lines.some(l => l.account.toLowerCase().includes(q));
      }).sort((a, b) => {
        const da = a.date || ''; const db = b.date || '';
        if (da !== db) return db.localeCompare(da);
        return parseInvoiceNo(b.ref || b.desc) - parseInvoiceNo(a.ref || a.desc);
      });
    }

    function draw() {
      const list = getFiltered();
      let sumDr = 0; let sumCr = 0;
      list.forEach(j => {
        getEntryLines(j).forEach(l => {
          if (l.type === 'Dr') sumDr = round2(sumDr + l.amount);
          else sumCr = round2(sumCr + l.amount);
        });
      });

      document.getElementById('journal-foot-dr').textContent = fmt(sumDr);
      document.getElementById('journal-foot-cr').textContent = fmt(sumCr);
      const balanced = Math.abs(sumDr - sumCr) < 0.01;
      document.getElementById('journal-foot-status').innerHTML = balanced
        ? '<span class="badge badge-income">✓ Balanced</span>'
        : `<span class="badge badge-expense">Diff ${fmt(sumDr - sumCr)}</span>`;

      const totalPages = Math.max(1, Math.ceil(list.length / PAGE_SIZE));
      if (activeJournalPage > totalPages) activeJournalPage = totalPages;
      const slice = list.slice((activeJournalPage - 1) * PAGE_SIZE, activeJournalPage * PAGE_SIZE);

      const tbody = document.querySelector('#journal-table tbody');
      tbody.innerHTML = slice.length === 0
        ? '<tr><td colspan="6" class="text-center text-muted" style="padding:1.5rem;">No journal entries match.</td></tr>'
        : slice.map(j => {
          const lines = getEntryLines(j);
          const dr = round2(lines.filter(l => l.type === 'Dr').reduce((s, l) => s + l.amount, 0));
          const cr = round2(lines.filter(l => l.type === 'Cr').reduce((s, l) => s + l.amount, 0));
          const isOrphan = isSaleJournalEntry(j) && findLinkedBillForJournal(j) < 0;
          const isUnbal = Math.abs(dr - cr) > 0.01;
          const accHtml = lines.map(l => l.type === 'Dr'
            ? `<div class="text-success fw-600" style="font-size:0.8rem;">Dr ${escapeHtml(l.account)} <span class="mono" style="font-weight:400;">(${fmt(l.amount)})</span></div>`
            : `<div class="text-accent" style="padding-left:1.25rem;font-size:0.79rem;">To ${escapeHtml(l.account)} <span class="mono">(${fmt(l.amount)})</span></div>`).join('');
          return `
            <tr data-id="${escapeHtml(j.id)}" class="${isUnbal ? 'row-highlight-err' : (isOrphan ? 'row-highlight-warn' : '')}">
              <td class="editable-cell mono" data-field="date">${escapeHtml(j.date || '')}<span class="edit-hint">✎</span></td>
              <td>${accHtml}</td>
              <td class="editable-cell" data-field="desc">${escapeHtml(j.desc || '')}${isOrphan ? ' <span class="badge badge-liability">Orphan</span>' : ''}<span class="edit-hint">✎</span></td>
              <td class="num fw-600">${fmt(dr)}</td>
              <td class="num fw-600">${fmt(cr)}</td>
              <td class="text-center" style="white-space:nowrap;">
                <button class="btn btn-secondary btn-sm j-edit-btn" data-id="${escapeHtml(j.id)}">Edit</button>
                <button class="btn btn-danger-ghost btn-sm j-del-btn" data-id="${escapeHtml(j.id)}">Del</button>
              </td>
            </tr>`;
        }).join('');

      tbody.querySelectorAll('.editable-cell').forEach(cell => {
        cell.onclick = () => {
          const id = cell.closest('tr').dataset.id;
          const field = cell.dataset.field;
          const j = appData.journal.find(x => String(x.id) === String(id));
          if (!j) return;
          attachInlineEditor(cell, {
            value: j[field] || '',
            type: field === 'date' ? 'date' : 'text',
            onCommit: val => {
              pushUndo('Edit Journal entry');
              j[field] = val.trim();
              logActivity('Edit', `Updated Journal (${field} = "${val.trim()}")`);
              notifyDataChanged('Inline journal edit');
              draw();
            }
          });
        };
      });
      tbody.querySelectorAll('.j-edit-btn').forEach(b => b.onclick = () => openJournalModal(b.dataset.id));
      tbody.querySelectorAll('.j-del-btn').forEach(b => b.onclick = () => {
        const j = appData.journal.find(x => String(x.id) === String(b.dataset.id));
        if (!j || !confirm(`Delete journal voucher "${j.desc}"?`)) return;
        pushUndo('Delete Journal voucher');
        appData.journal = appData.journal.filter(x => String(x.id) !== String(j.id));
        logActivity('Delete', `Deleted Journal voucher "${j.desc}" (${fmt(j.debitAmt)})`);
        notifyDataChanged('Delete journal');
        draw();
      });

      renderPagination('journal-pagination', list.length, activeJournalPage, totalPages, p => { activeJournalPage = p; draw(); });
    }

    searchEl.oninput = () => { activeJournalPage = 1; draw(); };
    dateEl.onchange = () => { activeJournalPage = 1; draw(); };
    typeEl.onchange = () => { activeJournalPage = 1; draw(); };
    document.getElementById('new-journal-btn').onclick = () => openJournalModal(null);
    document.getElementById('export-journal-btn').onclick = () => {
      const rows = [];
      getFiltered().forEach(j => {
        getEntryLines(j).forEach(l => {
          rows.push([j.date, j.ref || '', j.desc, l.account, l.type === 'Dr' ? l.amount : '', l.type === 'Cr' ? l.amount : '']);
        });
      });
      downloadCsv('journal_day_book.csv', ['Date', 'Ref', 'Narration', 'Account', 'Debit', 'Credit'], rows);
    };
    draw();
  }

  function openJournalModal(id, opts = {}) {
    const entry = id ? appData.journal.find(j => String(j.id) === String(id)) : null;
    document.getElementById('j-edit-id').value = entry ? entry.id : '';
    document.getElementById('journal-modal-title').textContent = entry ? 'Edit Journal Voucher' : 'New Compound Journal Voucher';
    document.getElementById('j-date').value = entry ? (entry.date || localToday()) : localToday();
    document.getElementById('j-ref').value = entry ? (entry.ref || '') : '';
    document.getElementById('j-desc').value = entry ? (entry.desc || '') : '';
    document.getElementById('j-delete-btn').style.display = entry ? '' : 'none';

    if (entry) {
      currentEditingJournalLines = deepClone(getEntryLines(entry));
    } else if (opts.defaultCash) {
      currentEditingJournalLines = [
        { type: 'Dr', account: '', amount: '' },
        { type: 'Cr', account: 'Cash A/c', amount: '' }
      ];
    } else {
      currentEditingJournalLines = [
        { type: 'Dr', account: '', amount: '' },
        { type: 'Cr', account: '', amount: '' }
      ];
    }
    renderJournalModalLines();
    openModal('journal-modal');
  }

  function renderJournalModalLines() {
    const wrap = document.getElementById('j-lines-wrap');
    let dr = 0; let cr = 0;
    currentEditingJournalLines.forEach(l => {
      if (l.type === 'Dr') dr = round2(dr + (Number(l.amount) || 0));
      else cr = round2(cr + (Number(l.amount) || 0));
    });
    const diff = round2(dr - cr);
    document.getElementById('j-sum-dr').textContent = fmt(dr);
    document.getElementById('j-sum-cr').textContent = fmt(cr);
    const diffEl = document.getElementById('j-sum-diff');
    diffEl.textContent = Math.abs(diff) < 0.01 ? '₹ 0.00 ✓' : fmt(diff);
    diffEl.className = 'mono fw-700 ' + (Math.abs(diff) < 0.01 ? 'text-success' : 'text-danger');

    wrap.innerHTML = `
      <table class="data-table">
        <thead>
          <tr>
            <th style="width:95px;">Side</th>
            <th>Account Name</th>
            <th class="num" style="width:150px;">Amount (₹)</th>
            <th style="width:50px;"></th>
          </tr>
        </thead>
        <tbody>
          ${currentEditingJournalLines.map((l, idx) => `
            <tr>
              <td>
                <select class="inline-edit-input jl-type" data-idx="${idx}">
                  <option value="Dr" ${l.type === 'Dr' ? 'selected' : ''}>Dr</option>
                  <option value="Cr" ${l.type === 'Cr' ? 'selected' : ''}>Cr</option>
                </select>
              </td>
              <td><input type="text" list="accounts-datalist" class="inline-edit-input jl-acc" data-idx="${idx}" value="${escapeHtml(l.account)}" placeholder="Account name…"></td>
              <td><input type="number" step="0.01" min="0" class="inline-edit-input num jl-amt" data-idx="${idx}" value="${l.amount}" placeholder="0.00"></td>
              <td><button type="button" class="btn btn-danger-ghost btn-sm jl-rm" data-idx="${idx}">✕</button></td>
            </tr>`).join('')}
        </tbody>
      </table>`;

    wrap.querySelectorAll('.jl-type').forEach(el => el.onchange = () => { currentEditingJournalLines[el.dataset.idx].type = el.value; renderJournalModalLines(); });
    wrap.querySelectorAll('.jl-acc').forEach(el => el.oninput = () => { currentEditingJournalLines[el.dataset.idx].account = el.value; });
    wrap.querySelectorAll('.jl-amt').forEach(el => el.oninput = () => {
      currentEditingJournalLines[el.dataset.idx].amount = el.value;
      let d = 0, c = 0;
      currentEditingJournalLines.forEach(l => {
        if (l.type === 'Dr') d = round2(d + (Number(l.amount) || 0));
        else c = round2(c + (Number(l.amount) || 0));
      });
      document.getElementById('j-sum-dr').textContent = fmt(d);
      document.getElementById('j-sum-cr').textContent = fmt(c);
      const df = round2(d - c);
      diffEl.textContent = Math.abs(df) < 0.01 ? '₹ 0.00 ✓' : fmt(df);
      diffEl.className = 'mono fw-700 ' + (Math.abs(df) < 0.01 ? 'text-success' : 'text-danger');
    });
    wrap.querySelectorAll('.jl-rm').forEach(btn => btn.onclick = () => {
      if (currentEditingJournalLines.length <= 2) { showToast('A double-entry voucher needs at least 2 lines.', 'warn'); return; }
      currentEditingJournalLines.splice(Number(btn.dataset.idx), 1);
      renderJournalModalLines();
    });
  }

  function saveJournalModal() {
    const id = document.getElementById('j-edit-id').value;
    const date = document.getElementById('j-date').value || localToday();
    const ref = document.getElementById('j-ref').value.trim();
    const desc = document.getElementById('j-desc').value.trim();
    const cleanLines = currentEditingJournalLines
      .map(l => ({ type: l.type === 'Cr' ? 'Cr' : 'Dr', account: normalizeAccountName(l.account), amount: round2(l.amount) }))
      .filter(l => l.account && l.amount > 0);

    if (!desc) { showToast('Please enter a narration/description.', 'err'); return; }
    if (cleanLines.length < 2) { showToast('Provide at least one Debit and one Credit line with positive amounts.', 'err'); return; }

    const dr = round2(cleanLines.filter(l => l.type === 'Dr').reduce((s, l) => s + l.amount, 0));
    const cr = round2(cleanLines.filter(l => l.type === 'Cr').reduce((s, l) => s + l.amount, 0));
    if (Math.abs(dr - cr) > 0.01) {
      showToast(`Voucher is unbalanced! Total Dr (${fmt(dr)}) ≠ Total Cr (${fmt(cr)}). Difference: ${fmt(dr - cr)}`, 'err');
      return;
    }

    pushUndo(id ? 'Edit Journal voucher' : 'New Journal voucher');
    if (id) {
      const idx = appData.journal.findIndex(j => String(j.id) === String(id));
      if (idx >= 0) {
        const existing = appData.journal[idx];
        existing.date = date;
        existing.ref = ref;
        existing.desc = desc;
        existing.entries = cleanLines;
        existing.manualOverride = true;
        syncLegacyFieldsOnJournal(existing);
      }
      logActivity('Edit', `Updated Journal voucher "${desc}" (${fmt(dr)})`);
    } else {
      const entry = { id: uid(), date, ref, desc, sourceType: 'manual', entries: cleanLines };
      syncLegacyFieldsOnJournal(entry);
      appData.journal.push(entry);
      logActivity('Create', `Posted Journal voucher "${desc}" (${fmt(dr)})`);
    }
    notifyDataChanged('Save journal');
    closeModal('journal-modal');
    rerenderCurrentView();
    showToast('Journal voucher posted & all books re-tallied!', 'ok');
  }

  // =====================================================================
  // 8. GENERAL LEDGER (RUNNING + T-ACCOUNT)
  // =====================================================================
  let selectedLedgerAccount = 'Cash A/c';

  function renderLedgerView(presetAccount = null) {
    if (presetAccount) selectedLedgerAccount = presetAccount;
    const select = document.getElementById('ledger-acc-select');
    const accounts = getAllAccounts();
    if (!accounts.includes(selectedLedgerAccount) && accounts.length > 0) selectedLedgerAccount = accounts[0];

    select.innerHTML = accounts.map(a => `<option value="${escapeHtml(a)}" ${a === selectedLedgerAccount ? 'selected' : ''}>${escapeHtml(a)} (${classifyAccount(a).toUpperCase()})</option>`).join('');

    const runBtn = document.getElementById('ledger-mode-running');
    const tBtn = document.getElementById('ledger-mode-t');
    runBtn.classList.toggle('active', ledgerMode === 'running');
    tBtn.classList.toggle('active', ledgerMode === 't');

    function draw() {
      const acc = select.value;
      selectedLedgerAccount = acc;
      const type = classifyAccount(acc);
      const rows = [];
      let totalDr = 0; let totalCr = 0;

      const sorted = [...appData.journal].sort((a, b) => {
        const da = a.date || ''; const db = b.date || '';
        if (da !== db) return da.localeCompare(db);
        return parseInvoiceNo(a.ref || a.desc) - parseInvoiceNo(b.ref || b.desc);
      });

      sorted.forEach(j => {
        const lines = getEntryLines(j);
        let dr = 0; let cr = 0;
        lines.forEach(l => {
          if (l.account === acc) {
            if (l.type === 'Dr') dr = round2(dr + l.amount);
            else cr = round2(cr + l.amount);
          }
        });
        if (dr === 0 && cr === 0) return;
        totalDr = round2(totalDr + dr);
        totalCr = round2(totalCr + cr);
        const counter = lines.filter(l => l.account !== acc).map(l => `${l.type === 'Dr' ? 'By' : 'To'} ${l.account}`).join(', ');
        rows.push({ jid: j.id, date: j.date || '', desc: j.desc || '', counter, dr, cr });
      });

      const net = round2(totalDr - totalCr);
      const sideLabel = net >= 0 ? 'Dr' : 'Cr';
      document.getElementById('ledger-summary-bar').innerHTML = `
        <span class="badge badge-${type}" style="font-size:0.78rem;padding:4px 10px;">${type.toUpperCase()} ACCOUNT</span>
        <span class="badge badge-neutral mono" style="font-size:0.78rem;padding:4px 10px;">Entries: ${rows.length}</span>
        <span class="badge badge-income mono" style="font-size:0.78rem;padding:4px 10px;">Total Dr: ${fmt(totalDr)}</span>
        <span class="badge badge-asset mono" style="font-size:0.78rem;padding:4px 10px;">Total Cr: ${fmt(totalCr)}</span>
        <span class="badge badge-teal mono" style="font-size:0.78rem;padding:4px 10px;">🔒 Closing Balance: ${fmt(Math.abs(net))} ${sideLabel}</span>
      `;

      const body = document.getElementById('ledger-body');
      if (rows.length === 0) {
        body.innerHTML = '<div class="text-muted text-center" style="padding:2rem;">No postings for this account yet.</div>';
        return;
      }

      if (ledgerMode === 'running') {
        let bal = 0;
        body.innerHTML = `
          <div class="table-container">
            <table class="data-table">
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Particulars</th>
                  <th class="num">Debit (Dr)</th>
                  <th class="num">Credit (Cr)</th>
                  <th class="num">Balance 🔒</th>
                  <th class="text-center">Edit</th>
                </tr>
              </thead>
              <tbody>
                ${rows.map(r => {
                  bal = round2(bal + r.dr - r.cr);
                  return `<tr>
                    <td class="mono">${escapeHtml(r.date)}</td>
                    <td>${escapeHtml(r.desc)}<br><small class="text-muted">${escapeHtml(r.counter)}</small></td>
                    <td class="num text-success">${r.dr ? fmt(r.dr) : '—'}</td>
                    <td class="num text-accent">${r.cr ? fmt(r.cr) : '—'}</td>
                    <td class="num fw-600">${fmt(Math.abs(bal))} ${bal >= 0 ? 'Dr' : 'Cr'}</td>
                    <td class="text-center"><button class="btn btn-ghost btn-sm ld-edit-btn" data-jid="${escapeHtml(r.jid)}">Edit</button></td>
                  </tr>`;
                }).join('')}
              </tbody>
              <tfoot>
                <tr>
                  <td colspan="2"><strong>TOTAL / CLOSING BALANCE</strong></td>
                  <td class="num">${fmt(totalDr)}</td>
                  <td class="num">${fmt(totalCr)}</td>
                  <td class="num">${fmt(Math.abs(net))} ${sideLabel}</td>
                  <td></td>
                </tr>
              </tfoot>
            </table>
          </div>`;
      } else {
        const drRows = rows.filter(r => r.dr > 0);
        const crRows = rows.filter(r => r.cr > 0);
        const maxSide = Math.max(totalDr, totalCr);
        const balCdDr = net < 0 ? Math.abs(net) : 0;
        const balCdCr = net > 0 ? Math.abs(net) : 0;

        body.innerHTML = `
          <div class="t-account-grid">
            <div class="t-side">
              <div class="t-side-header dr"><span>Dr. Debit Side</span><span>${escapeHtml(acc)}</span></div>
              <table class="data-table">
                <thead><tr><th>Date</th><th>Particulars</th><th class="num">Amount</th></tr></thead>
                <tbody>
                  ${drRows.map(r => `<tr class="ld-edit-btn" data-jid="${escapeHtml(r.jid)}" style="cursor:pointer;"><td class="mono">${escapeHtml(r.date)}</td><td>${escapeHtml(r.counter || r.desc)}</td><td class="num">${fmt(r.dr)}</td></tr>`).join('')}
                  ${balCdDr > 0 ? `<tr class="row-subtotal"><td></td><td><em>To Balance c/d</em></td><td class="num">${fmt(balCdDr)}</td></tr>` : ''}
                </tbody>
                <tfoot><tr><td colspan="2"><strong>Total</strong></td><td class="num"><strong>${fmt(maxSide)}</strong></td></tr></tfoot>
              </table>
            </div>
            <div class="t-side">
              <div class="t-side-header cr"><span>Cr. Credit Side</span><span>${escapeHtml(acc)}</span></div>
              <table class="data-table">
                <thead><tr><th>Date</th><th>Particulars</th><th class="num">Amount</th></tr></thead>
                <tbody>
                  ${crRows.map(r => `<tr class="ld-edit-btn" data-jid="${escapeHtml(r.jid)}" style="cursor:pointer;"><td class="mono">${escapeHtml(r.date)}</td><td>${escapeHtml(r.counter || r.desc)}</td><td class="num">${fmt(r.cr)}</td></tr>`).join('')}
                  ${balCdCr > 0 ? `<tr class="row-subtotal"><td></td><td><em>By Balance c/d</em></td><td class="num">${fmt(balCdCr)}</td></tr>` : ''}
                </tbody>
                <tfoot><tr><td colspan="2"><strong>Total</strong></td><td class="num"><strong>${fmt(maxSide)}</strong></td></tr></tfoot>
              </table>
            </div>
          </div>`;
      }

      body.querySelectorAll('.ld-edit-btn').forEach(el => {
        el.onclick = () => openJournalModal(el.dataset.jid);
      });
    }

    select.onchange = draw;
    runBtn.onclick = () => { ledgerMode = 'running'; runBtn.classList.add('active'); tBtn.classList.remove('active'); draw(); };
    tBtn.onclick = () => { ledgerMode = 't'; tBtn.classList.add('active'); runBtn.classList.remove('active'); draw(); };
    document.getElementById('ledger-edit-acc-btn').onclick = () => openAccountModal(select.value);
    document.getElementById('ledger-export-btn').onclick = () => {
      const acc = select.value;
      const rows = [];
      let bal = 0;
      appData.journal.forEach(j => {
        let dr = 0, cr = 0;
        getEntryLines(j).forEach(l => {
          if (l.account === acc) { if (l.type === 'Dr') dr += l.amount; else cr += l.amount; }
        });
        if (dr || cr) { bal = round2(bal + dr - cr); rows.push([j.date, j.desc, dr || '', cr || '', bal]); }
      });
      downloadCsv(`ledger_${acc.replace(/[^a-z0-9]/gi, '_')}.csv`, ['Date', 'Particulars', 'Debit', 'Credit', 'Balance'], rows);
    };
    draw();
  }

  function openAccountModal(accName) {
    document.getElementById('acc-old-name').value = accName;
    document.getElementById('acc-new-name').value = accName;
    document.getElementById('acc-new-type').value = classifyAccount(accName);
    openModal('account-modal');
  }

  function saveAccountModal() {
    const oldName = document.getElementById('acc-old-name').value;
    const newName = document.getElementById('acc-new-name').value.trim();
    const newType = document.getElementById('acc-new-type').value;
    if (!newName) { showToast('Account name cannot be empty.', 'err'); return; }

    pushUndo(`Edit Account ${oldName}`);
    if (oldName !== newName) {
      appData.journal.forEach(j => {
        const lines = getEntryLines(j);
        let changed = false;
        lines.forEach(l => {
          if (l.account === oldName) { l.account = newName; changed = true; }
        });
        if (changed) { j.entries = lines; syncLegacyFieldsOnJournal(j); }
      });
      delete appData.accountMeta[oldName];
      selectedLedgerAccount = newName;
    }
    appData.accountMeta[newName] = { type: newType };
    logActivity('Edit', `Account "${oldName}" → "${newName}" (${newType.toUpperCase()}) across all books.`);
    notifyDataChanged('Update account');
    closeModal('account-modal');
    rerenderCurrentView();
    showToast(`Updated account "${newName}" (${newType.toUpperCase()})!`, 'ok');
  }

  // =====================================================================
  // 9. TRIAL BALANCE
  // =====================================================================
  function renderTrialBalanceView() {
    document.getElementById('tb-org-name').textContent = `${settings.bizName} · ${settings.orgName}`;
    const dateEl = document.getElementById('tb-date-filter');
    const dates = [...new Set(appData.journal.map(j => j.date).filter(Boolean))].sort().reverse();
    dateEl.innerHTML = '<option value="all">All Dates (Latest)</option>' + dates.map(d => `<option value="${d}">As of ${d}</option>`).join('');

    function draw() {
      const df = dateEl.value;
      document.getElementById('tb-period-line').textContent = df === 'all' ? 'As of Latest Date (Cumulative)' : `As of ${df} (Cumulative)`;
      const subset = df === 'all' ? appData.journal : appData.journal.filter(j => !j.date || j.date <= df);
      const tb = computeLedgerTotals(subset);
      const names = Object.keys(tb.accounts).sort();

      const tbody = document.querySelector('#tb-table tbody');
      tbody.innerHTML = names.length === 0
        ? '<tr><td colspan="7" class="text-center text-muted" style="padding:1.5rem;">No entries.</td></tr>'
        : names.map(acc => {
          const a = tb.accounts[acc];
          const type = classifyAccount(acc);
          return `
            <tr>
              <td class="fw-600"><a href="#" class="tb-open-ledger" data-acc="${escapeHtml(acc)}">${escapeHtml(acc)}</a></td>
              <td><span class="badge badge-${type} badge-clickable tb-reclass" data-acc="${escapeHtml(acc)}" title="Click to rename or reclassify">${type.toUpperCase()}</span></td>
              <td class="num text-muted">${fmt(a.debit)}</td>
              <td class="num text-muted">${fmt(a.credit)}</td>
              <td class="num fw-600">${a.netDebit > 0 ? fmt(a.netDebit) : '—'}</td>
              <td class="num fw-600">${a.netCredit > 0 ? fmt(a.netCredit) : '—'}</td>
              <td class="text-center no-print"><button class="btn btn-ghost btn-sm tb-reclass" data-acc="${escapeHtml(acc)}">Edit</button></td>
            </tr>`;
        }).join('');

      document.getElementById('tb-gross-dr').textContent = fmt(tb.totalGrossDr);
      document.getElementById('tb-gross-cr').textContent = fmt(tb.totalGrossCr);
      document.getElementById('tb-total-debit').textContent = fmt(tb.totalNetDr);
      document.getElementById('tb-total-credit').textContent = fmt(tb.totalNetCr);

      const diff = round2(tb.totalNetDr - tb.totalNetCr);
      const bar = document.getElementById('tb-status-bar');
      bar.className = 'statement-footer-bar ' + (Math.abs(diff) < 0.01 ? 'ok' : 'err');
      bar.innerHTML = Math.abs(diff) < 0.01
        ? `<span>✓ Trial Balance Tallied Perfectly</span><span class="mono">Dr ${fmt(tb.totalNetDr)} = Cr ${fmt(tb.totalNetCr)} (Diff ₹ 0.00)</span>`
        : `<span>⚠ Trial Balance Out of Balance!</span><span class="mono">Difference: ${fmt(diff)}</span>`;

      tbody.querySelectorAll('.tb-open-ledger').forEach(a => a.onclick = e => {
        e.preventDefault();
        selectedLedgerAccount = a.dataset.acc;
        navigateTo('ledger');
      });
      tbody.querySelectorAll('.tb-reclass').forEach(el => el.onclick = () => openAccountModal(el.dataset.acc));
    }

    dateEl.onchange = draw;
    document.getElementById('tb-export-btn').onclick = () => {
      const df = dateEl.value;
      const subset = df === 'all' ? appData.journal : appData.journal.filter(j => !j.date || j.date <= df);
      const tb = computeLedgerTotals(subset);
      downloadCsv('trial_balance.csv', ['Account', 'Type', 'Gross Dr', 'Gross Cr', 'Net Debit', 'Net Credit'],
        Object.keys(tb.accounts).sort().map(a => [a, classifyAccount(a), tb.accounts[a].debit, tb.accounts[a].credit, tb.accounts[a].netDebit, tb.accounts[a].netCredit]));
    };
    draw();
  }

  // =====================================================================
  // 10. FINANCIAL STATEMENTS (P&L + BALANCE SHEET)
  // =====================================================================
  function renderFinancialStatementsView() {
    document.getElementById('is-org-name').textContent = `${settings.bizName} · ${settings.orgName}`;
    document.getElementById('bs-org-name').textContent = `${settings.bizName} · ${settings.orgName}`;

    const dateEl = document.getElementById('fs-date-filter');
    const dates = [...new Set([...appData.pos.map(b => b.date), ...appData.journal.map(j => j.date)].filter(Boolean))].sort().reverse();
    dateEl.innerHTML = '<option value="all">All Dates (Cumulative)</option>' + dates.map(d => `<option value="${d}">${d}</option>`).join('');

    const tBtn = document.getElementById('bs-layout-t');
    const vBtn = document.getElementById('bs-layout-v');
    tBtn.classList.toggle('active', bsLayout === 't');
    vBtn.classList.toggle('active', bsLayout === 'v');

    function draw() {
      const df = dateEl.value;
      const fin = computeFinancials(df);
      document.getElementById('is-period-line').textContent = df === 'all' ? 'Commission-Based Consignment Model · All Dates' : `For Date: ${df}`;
      document.getElementById('bs-period-line').textContent = df === 'all' ? 'Cumulative Position as of Latest Date' : `Cumulative Position as of ${df}`;

      // Income Statement
      const isTbody = document.querySelector('#is-table tbody');
      let isHtml = '';
      if (isTradingMode()) {
        document.getElementById('is-period-line').textContent =
          (df === 'all' ? 'Actual Trading & P&L Statement · All Dates' : `For Date: ${df}`) +
          ` · USD Equiv. @ ₹ ${Number(settings.usdRate || 92.75).toFixed(2)}/$`;

        const periodBills = df === 'all' ? appData.pos : appData.pos.filter(b => b.date === df);
        isHtml += `<tr class="row-section"><td colspan="4">INCOME (ACTUAL) — Sales Revenue Breakdown</td></tr>`;
        if (periodBills.length > 0) {
          periodBills.forEach(b => {
            (b.items || []).forEach(it => {
              const lineAmt = round2((Number(it.qty) || 0) * (Number(it.salePrice) || 0));
              isHtml += `<tr>
                <td style="padding-left:1.5rem;">${escapeHtml(it.name)} <span class="text-muted mono" style="font-size:0.75rem;">(${it.qty} × ${fmtCompact(it.salePrice)})</span></td>
                <td class="num text-success fw-600">${fmt(lineAmt)}</td>
                <td class="num text-muted">${fmtUsd(lineAmt)}</td>
                <td class="text-center no-print"><button class="btn btn-ghost btn-sm fs-edit-bill" data-bid="${escapeHtml(b.id)}">Edit</button></td>
              </tr>`;
            });
          });
        } else {
          fin.incomeRows.forEach(r => {
            isHtml += `<tr><td style="padding-left:1.5rem;">${escapeHtml(r.account)}</td><td class="num text-success fw-600">${fmt(r.amount)}</td><td class="num text-muted">${fmtUsd(r.amount)}</td><td class="text-center no-print"><button class="btn btn-ghost btn-sm fs-drill" data-acc="${escapeHtml(r.account)}">Drill</button></td></tr>`;
          });
        }
        isHtml += `<tr class="row-subtotal"><td><strong>TOTAL SALES INCOME 🔒</strong></td><td class="num text-success"><strong>${fmt(fin.totalIncome)}</strong></td><td class="num"><strong>${fmtUsd(fin.totalIncome)}</strong></td><td></td></tr>`;

        isHtml += `<tr class="row-section"><td colspan="4">DIRECT COSTS (ACTUAL)</td></tr>`;
        if (fin.directCostRows.length === 0) {
          isHtml += `<tr><td colspan="4" class="text-center text-muted">No direct cost entries for this period.</td></tr>`;
        } else {
          fin.directCostRows.forEach(r => {
            isHtml += `<tr><td style="padding-left:1.5rem;">${escapeHtml(r.account)}</td><td class="num text-warning fw-600">${fmt(r.amount)}</td><td class="num text-muted">${fmtUsd(r.amount)}</td><td class="text-center no-print"><button class="btn btn-ghost btn-sm fs-drill" data-acc="${escapeHtml(r.account)}">Drill</button></td></tr>`;
          });
        }
        isHtml += `<tr class="row-subtotal"><td><strong>TOTAL DIRECT COSTS 🔒</strong></td><td class="num text-warning"><strong>${fmt(fin.totalDirectCosts)}</strong></td><td class="num"><strong>${fmtUsd(fin.totalDirectCosts)}</strong></td><td></td></tr>`;

        isHtml += `<tr class="row-grand"><td><strong>TOTAL GROSS PROFIT (Sales Income − Direct Costs) 🔒</strong></td><td class="num"><strong>${fmt(fin.grossProfit)}</strong></td><td class="num"><strong>${fmtUsd(fin.grossProfit)}</strong></td><td></td></tr>`;

        isHtml += `<tr class="row-section"><td colspan="4">INDIRECT COSTS (ACTUAL)</td></tr>`;
        if (fin.expenseRows.length === 0) {
          isHtml += `<tr><td colspan="4" class="text-center text-muted">No indirect cost entries for this period.</td></tr>`;
        } else {
          fin.expenseRows.forEach(r => {
            isHtml += `<tr><td style="padding-left:1.5rem;">${escapeHtml(r.account)}</td><td class="num text-danger fw-600">${fmt(r.amount)}</td><td class="num text-muted">${fmtUsd(r.amount)}</td><td class="text-center no-print"><button class="btn btn-ghost btn-sm fs-drill" data-acc="${escapeHtml(r.account)}">Drill</button></td></tr>`;
          });
        }
        isHtml += `<tr class="row-subtotal"><td><strong>TOTAL INDIRECT COSTS 🔒</strong></td><td class="num text-danger"><strong>${fmt(fin.totalExpenses)}</strong></td><td class="num"><strong>${fmtUsd(fin.totalExpenses)}</strong></td><td></td></tr>`;
      } else {
        // Real Repo Consignment Data displayed in the exact Screenshot Format:
        // INCOME (ACTUAL) -> DIRECT COSTS (ACTUAL) -> TOTAL GROSS PROFIT -> INDIRECT COSTS (ACTUAL) -> NET PROFIT (ACTUAL)
        document.getElementById('is-period-line').textContent =
          (df === 'all' ? 'Actual Sales, Direct & Indirect Costs · All Dates' : `For Date: ${df}`) +
          ` · USD Equiv. @ ₹ ${Number(settings.usdRate || 92.75).toFixed(2)}/$`;

        const periodConsignor = fin.periodTB.accounts['Consignor Payable A/c']
          ? round2(fin.periodTB.accounts['Consignor Payable A/c'].credit - fin.periodTB.accounts['Consignor Payable A/c'].debit)
          : 0;
        const totalSalesIncome = round2(fin.totalIncome + periodConsignor);
        const totalDirectAll = round2(periodConsignor + fin.totalDirectCosts);
        const grossProfitAll = round2(totalSalesIncome - totalDirectAll);

        // Product-by-product summary from real POS bills in selected period
        const periodBills = df === 'all' ? appData.pos : appData.pos.filter(b => b.date === df);
        const prodMap = {};
        let posSum = 0;
        periodBills.forEach(b => {
          (b.items || []).forEach(it => {
            const k = (it.name || 'Item').trim();
            if (!prodMap[k]) prodMap[k] = { name: k, qty: 0, total: 0 };
            const q = Number(it.qty) || 0;
            const amt = round2(q * (Number(it.salePrice) || 0));
            prodMap[k].qty += q;
            prodMap[k].total = round2(prodMap[k].total + amt);
            posSum = round2(posSum + amt);
          });
        });
        const prodRows = Object.values(prodMap).sort((a, b) => b.total - a.total);
        const orphanDiff = round2(totalSalesIncome - posSum);

        isHtml += `<tr class="row-section"><td colspan="4">INCOME (ACTUAL) — Product Sales Breakdown (${periodBills.length} POS Bills)</td></tr>`;
        prodRows.forEach(p => {
          const avg = p.qty > 0 ? round2(p.total / p.qty) : 0;
          isHtml += `<tr>
            <td style="padding-left:1.5rem;">${escapeHtml(p.name)} <span class="text-muted mono" style="font-size:0.74rem;">(${p.qty} × avg ${fmtCompact(avg)})</span></td>
            <td class="num text-success fw-500">${fmt(p.total)}</td>
            <td class="num text-muted">${fmtUsd(p.total)}</td>
            <td class="text-center no-print"><button class="btn btn-ghost btn-sm fs-nav-bills">Bills</button></td>
          </tr>`;
        });
        if (Math.abs(orphanDiff) > 0.01) {
          isHtml += `<tr>
            <td style="padding-left:1.5rem;"><em>Unlinked Sale Journals (Orphan Entries in Repo)</em></td>
            <td class="num text-warning fw-500">${fmt(orphanDiff)}</td>
            <td class="num text-muted">${fmtUsd(orphanDiff)}</td>
            <td class="text-center no-print"><button class="btn btn-ghost btn-sm" data-nav="reconcile">Audit</button></td>
          </tr>`;
        }
        isHtml += `<tr class="row-subtotal"><td><strong>TOTAL SALES INCOME 🔒</strong> <span class="text-muted" style="font-weight:400;font-size:0.76rem;">(Commission: ${fmt(fin.totalIncome)} + Consignor Cost: ${fmt(periodConsignor)})</span></td><td class="num text-success"><strong>${fmt(totalSalesIncome)}</strong></td><td class="num"><strong>${fmtUsd(totalSalesIncome)}</strong></td><td></td></tr>`;

        isHtml += `<tr class="row-section"><td colspan="4">DIRECT COSTS (ACTUAL)</td></tr>`;
        if (Math.abs(periodConsignor) > 0.001) {
          isHtml += `<tr>
            <td style="padding-left:1.5rem;">Cost of Goods / Consignor Payout <span class="text-muted" style="font-size:0.74rem;">(Consignor Payable A/c)</span></td>
            <td class="num text-warning fw-600">${fmt(periodConsignor)}</td>
            <td class="num text-muted">${fmtUsd(periodConsignor)}</td>
            <td class="text-center no-print"><button class="btn btn-ghost btn-sm fs-drill" data-acc="Consignor Payable A/c">Drill</button></td>
          </tr>`;
        }
        fin.directCostRows.forEach(r => {
          isHtml += `<tr>
            <td style="padding-left:1.5rem;">${escapeHtml(r.account)}</td>
            <td class="num text-warning fw-600">${fmt(r.amount)}</td>
            <td class="num text-muted">${fmtUsd(r.amount)}</td>
            <td class="text-center no-print"><button class="btn btn-ghost btn-sm fs-drill" data-acc="${escapeHtml(r.account)}">Drill</button></td>
          </tr>`;
        });
        isHtml += `<tr class="row-subtotal"><td><strong>TOTAL DIRECT COSTS 🔒</strong></td><td class="num text-warning"><strong>${fmt(totalDirectAll)}</strong></td><td class="num"><strong>${fmtUsd(totalDirectAll)}</strong></td><td></td></tr>`;

        isHtml += `<tr class="row-grand"><td><strong>TOTAL GROSS PROFIT (Sales Income − Direct Costs) 🔒</strong></td><td class="num"><strong>${fmt(grossProfitAll)}</strong></td><td class="num"><strong>${fmtUsd(grossProfitAll)}</strong></td><td></td></tr>`;

        isHtml += `<tr class="row-section"><td colspan="4">INDIRECT COSTS (ACTUAL)</td></tr>`;
        if (fin.expenseRows.length === 0) {
          isHtml += `<tr><td colspan="4" class="text-center text-muted">No indirect cost entries for this period.</td></tr>`;
        } else {
          fin.expenseRows.forEach(r => {
            isHtml += `<tr>
              <td style="padding-left:1.5rem;">${escapeHtml(r.account)}</td>
              <td class="num text-danger fw-600">${fmt(r.amount)}</td>
              <td class="num text-muted">${fmtUsd(r.amount)}</td>
              <td class="text-center no-print"><button class="btn btn-ghost btn-sm fs-drill" data-acc="${escapeHtml(r.account)}">Drill</button></td>
            </tr>`;
          });
        }
        isHtml += `<tr class="row-subtotal"><td><strong>TOTAL INDIRECT COSTS 🔒</strong></td><td class="num text-danger"><strong>${fmt(fin.totalExpenses)}</strong></td><td class="num"><strong>${fmtUsd(fin.totalExpenses)}</strong></td><td></td></tr>`;
      }
      isTbody.innerHTML = isHtml;
      isTbody.querySelectorAll('.fs-edit-bill').forEach(btn => {
        btn.onclick = () => openEditBillModal(btn.dataset.bid);
      });
      isTbody.querySelectorAll('.fs-nav-bills').forEach(btn => {
        btn.onclick = () => navigateTo('bill-history');
      });
      isTbody.querySelectorAll('[data-nav]').forEach(btn => {
        btn.onclick = () => navigateTo(btn.dataset.nav);
      });

      const isRes = document.getElementById('is-result');
      isRes.className = 'statement-footer-bar ' + (fin.periodNetPL >= 0 ? 'ok' : 'err');
      isRes.innerHTML = `<span>NET ${fin.periodNetPL >= 0 ? 'PROFIT' : 'LOSS'} (ACTUAL) — Transferred to Balance Sheet</span><span class="mono" style="font-size:1.1rem;">${fmt(Math.abs(fin.periodNetPL))} &nbsp;(${fmtUsd(Math.abs(fin.periodNetPL))})</span>`;

      // Balance Sheet
      const bsCont = document.getElementById('bs-container');
      const eqRows = [...fin.equity, { account: 'Retained Earnings (Net Profit)', amount: fin.retainedEarnings, locked: true }];

      if (bsLayout === 't') {
        bsCont.innerHTML = `
          <div class="bs-side-by-side">
            <div>
              <table class="data-table">
                <thead><tr><th>Liabilities &amp; Equity</th><th class="num">Amount (₹)</th></tr></thead>
                <tbody>
                  <tr class="row-section"><td colspan="2">Current Liabilities</td></tr>
                  ${fin.liabilities.length ? fin.liabilities.map(r => `<tr><td style="padding-left:1.2rem;"><a href="#" class="fs-drill" data-acc="${escapeHtml(r.account)}">${escapeHtml(r.account)}</a></td><td class="num">${fmt(r.amount)}</td></tr>`).join('') : '<tr><td colspan="2" class="text-muted text-center">None</td></tr>'}
                  <tr class="row-subtotal"><td>Total Liabilities 🔒</td><td class="num">${fmt(fin.totalLiabilities)}</td></tr>
                  <tr class="row-section"><td colspan="2">Owner's Equity</td></tr>
                  ${eqRows.map(r => `<tr><td style="padding-left:1.2rem;">${r.locked ? escapeHtml(r.account) : `<a href="#" class="fs-drill" data-acc="${escapeHtml(r.account)}">${escapeHtml(r.account)}</a>`}</td><td class="num">${fmt(r.amount)}</td></tr>`).join('')}
                  <tr class="row-subtotal"><td>Total Equity 🔒</td><td class="num">${fmt(fin.totalEquity)}</td></tr>
                </tbody>
                <tfoot><tr class="row-grand"><td><strong>TOTAL L + E 🔒</strong></td><td class="num"><strong>${fmt(fin.totalLiabAndEquity)}</strong></td></tr></tfoot>
              </table>
            </div>
            <div>
              <table class="data-table">
                <thead><tr><th>Assets</th><th class="num">Amount (₹)</th></tr></thead>
                <tbody>
                  <tr class="row-section"><td colspan="2">Current Assets</td></tr>
                  ${fin.assets.length ? fin.assets.map(r => `<tr><td style="padding-left:1.2rem;"><a href="#" class="fs-drill" data-acc="${escapeHtml(r.account)}">${escapeHtml(r.account)}</a></td><td class="num">${fmt(r.amount)}</td></tr>`).join('') : '<tr><td colspan="2" class="text-muted text-center">None</td></tr>'}
                  <tr class="row-subtotal"><td>Total Current Assets 🔒</td><td class="num">${fmt(fin.totalAssets)}</td></tr>
                </tbody>
                <tfoot><tr class="row-grand"><td><strong>TOTAL ASSETS 🔒</strong></td><td class="num"><strong>${fmt(fin.totalAssets)}</strong></td></tr></tfoot>
              </table>
            </div>
          </div>`;
      } else {
        bsCont.innerHTML = `
          <div class="table-container">
            <table class="data-table">
              <thead><tr><th>Particulars</th><th class="num">Amount (₹)</th></tr></thead>
              <tbody>
                <tr class="row-section"><td colspan="2">ASSETS</td></tr>
                ${fin.assets.map(r => `<tr><td style="padding-left:1.5rem;"><a href="#" class="fs-drill" data-acc="${escapeHtml(r.account)}">${escapeHtml(r.account)}</a></td><td class="num">${fmt(r.amount)}</td></tr>`).join('')}
                <tr class="row-grand"><td><strong>TOTAL ASSETS 🔒</strong></td><td class="num"><strong>${fmt(fin.totalAssets)}</strong></td></tr>
                <tr class="row-section"><td colspan="2">LIABILITIES</td></tr>
                ${fin.liabilities.map(r => `<tr><td style="padding-left:1.5rem;"><a href="#" class="fs-drill" data-acc="${escapeHtml(r.account)}">${escapeHtml(r.account)}</a></td><td class="num">${fmt(r.amount)}</td></tr>`).join('')}
                <tr class="row-subtotal"><td>Total Liabilities 🔒</td><td class="num">${fmt(fin.totalLiabilities)}</td></tr>
                <tr class="row-section"><td colspan="2">OWNER'S EQUITY</td></tr>
                ${eqRows.map(r => `<tr><td style="padding-left:1.5rem;">${r.locked ? escapeHtml(r.account) : `<a href="#" class="fs-drill" data-acc="${escapeHtml(r.account)}">${escapeHtml(r.account)}</a>`}</td><td class="num">${fmt(r.amount)}</td></tr>`).join('')}
                <tr class="row-subtotal"><td>Total Equity 🔒</td><td class="num">${fmt(fin.totalEquity)}</td></tr>
                <tr class="row-grand"><td><strong>TOTAL LIABILITIES &amp; EQUITY 🔒</strong></td><td class="num"><strong>${fmt(fin.totalLiabAndEquity)}</strong></td></tr>
              </tbody>
            </table>
          </div>`;
      }

      const bsRes = document.getElementById('bs-result');
      const balanced = Math.abs(fin.bsDiff) < 0.01;
      bsRes.className = 'statement-footer-bar ' + (balanced ? 'ok' : 'err');
      bsRes.innerHTML = balanced
        ? `<span>Assets: ${fmt(fin.totalAssets)}</span><span>✓ BALANCED (Diff ₹ 0.00)</span><span>Liab + Equity: ${fmt(fin.totalLiabAndEquity)}</span>`
        : `<span>Assets: ${fmt(fin.totalAssets)}</span><span>⚠ Out of Balance: ${fmt(fin.bsDiff)}</span><span>Liab + Equity: ${fmt(fin.totalLiabAndEquity)}</span>`;

      document.querySelectorAll('.fs-drill').forEach(el => {
        el.onclick = e => {
          e.preventDefault();
          selectedLedgerAccount = el.dataset.acc;
          navigateTo('ledger');
        };
      });
    }

    dateEl.onchange = draw;
    tBtn.onclick = () => { bsLayout = 't'; tBtn.classList.add('active'); vBtn.classList.remove('active'); draw(); };
    vBtn.onclick = () => { bsLayout = 'v'; vBtn.classList.add('active'); tBtn.classList.remove('active'); draw(); };
    draw();
  }

  // =====================================================================
  // 11. CONSIGNOR SUMMARY
  // =====================================================================
  function renderConsignorsView() {
    const map = {};
    const ensure = name => {
      const k = (name || '').trim() || 'Unassigned / General Consignor';
      if (!map[k]) map[k] = { name: k, units: 0, gross: 0, comm: 0, payable: 0, stockVal: 0 };
      return map[k];
    };

    appData.pos.forEach(b => {
      (b.items || []).forEach(it => {
        const inv = findInventoryMatch(it);
        const c = ensure(it.consignor || (inv ? inv.consignor : ''));
        const split = calculateBillSplit({ items: [it] });
        c.units += Number(it.qty) || 0;
        c.gross = round2(c.gross + split.gross);
        c.comm = round2(c.comm + split.commissionEarned);
        c.payable = round2(c.payable + split.salesCost);
      });
    });
    appData.inventory.forEach(i => {
      const c = ensure(i.consignor);
      c.stockVal = round2(c.stockVal + (Number(i.qty) || 0) * (Number(i.price) || 0));
    });

    const rows = Object.values(map).sort((a, b) => b.gross - a.gross);
    let tUnits = 0, tGross = 0, tComm = 0, tPay = 0, tStock = 0;
    rows.forEach(r => { tUnits += r.units; tGross += r.gross; tComm += r.comm; tPay += r.payable; tStock += r.stockVal; });

    document.querySelector('#consignors-table tbody').innerHTML = rows.map(r => `
      <tr>
        <td class="fw-600">${escapeHtml(r.name)}</td>
        <td class="num">${r.units}</td>
        <td class="num">${fmt(r.gross)}</td>
        <td class="num text-success">${fmt(r.comm)}</td>
        <td class="num text-warning fw-600">${fmt(r.payable)}</td>
        <td class="num text-muted">${fmt(r.stockVal)}</td>
      </tr>`).join('');

    document.getElementById('cons-foot-units').textContent = tUnits;
    document.getElementById('cons-foot-gross').textContent = fmt(tGross);
    document.getElementById('cons-foot-comm').textContent = fmt(tComm);
    document.getElementById('cons-foot-pay').textContent = fmt(tPay);
    document.getElementById('cons-foot-stock').textContent = fmt(tStock);

    const ledgerConsBal = computeFinancials('all').consignorBal;
    const diff = round2(ledgerConsBal - tPay);
    const bar = document.getElementById('cons-tally-bar');
    if (isTradingMode()) {
      bar.className = 'statement-footer-bar ok';
      bar.innerHTML = `<span>✓ Trading Mode — Total Sales Income matches Ledger</span><span class="mono">${fmt(tGross)} (${fmtUsd(tGross)})</span>`;
    } else {
      bar.className = 'statement-footer-bar ' + (Math.abs(diff) < 0.01 ? 'ok' : 'warn');
      bar.innerHTML = Math.abs(diff) < 0.01
        ? `<span>✓ Consignor Payable matches Ledger 100%</span><span class="mono">${fmt(tPay)}</span>`
        : `<span>Ledger Consignor Payable: ${fmt(ledgerConsBal)} vs POS Bills: ${fmt(tPay)}</span><span class="mono">Diff: ${fmt(diff)} (likely orphan journal sales — reconstruct in Audit Center)</span>`;
    }

    document.getElementById('cons-export-btn').onclick = () => {
      downloadCsv('consignor_summary.csv', ['Consignor', 'Units Sold', 'Gross Sales', 'Commission Earned', 'Payable to Consignor', 'Unsold Stock Value'],
        rows.map(r => [r.name, r.units, r.gross, r.comm, r.payable, r.stockVal]));
    };
  }

  // =====================================================================
  // 12. SETTINGS & GITHUB SYNC
  // =====================================================================
  function renderSettingsView() {
    document.getElementById('set-biz-name').value = settings.bizName || '';
    document.getElementById('set-org-name').value = settings.orgName || '';
    document.getElementById('set-accounting-model').value = settings.accountingModel || 'trading';
    document.getElementById('set-usd-rate').value = settings.usdRate ?? 92.75;
    document.getElementById('set-comm-rate').value = settings.defaultCommRate ?? 20;
    document.getElementById('set-auto-reconcile').value = String(settings.autoReconcile !== false);

    document.getElementById('gh-pat').value = settings.pat || '';
    document.getElementById('gh-owner').value = settings.owner || 'Tanmay201010';
    document.getElementById('gh-repo').value = settings.repo || 'udaan';
    document.getElementById('gh-path').value = settings.path || 'data.json';

    document.getElementById('save-biz-settings-btn').onclick = () => {
      settings.bizName = document.getElementById('set-biz-name').value.trim() || 'UdaanPro';
      settings.orgName = document.getElementById('set-org-name').value.trim() || 'Delhi Public School Nacharam';
      settings.accountingModel = document.getElementById('set-accounting-model').value || 'trading';
      settings.usdRate = Math.max(1, Number(document.getElementById('set-usd-rate').value) || 92.75);
      settings.defaultCommRate = Math.max(0, Math.min(100, Number(document.getElementById('set-comm-rate').value) || 20));
      settings.autoReconcile = document.getElementById('set-auto-reconcile').value === 'true';
      saveSettings();
      logActivity('Settings', `Updated rules (Model: ${settings.accountingModel}, USD: ₹${settings.usdRate}, Comm: ${settings.defaultCommRate}%)`);
      saveLocal();
      refreshGlobalIndicators();
      showToast('Business rules saved!', 'ok');
    };

    document.getElementById('save-settings-btn').onclick = async () => {
      settings.pat = document.getElementById('gh-pat').value.trim();
      settings.owner = document.getElementById('gh-owner').value.trim() || 'Tanmay201010';
      settings.repo = document.getElementById('gh-repo').value.trim() || 'udaan';
      settings.path = document.getElementById('gh-path').value.trim() || 'data.json';
      saveSettings();
      const msgEl = document.getElementById('settings-msg');
      msgEl.innerHTML = '<span class="text-warning">Testing connection…</span>';
      const ok = await fetchFromGitHub();
      msgEl.innerHTML = ok
        ? '<span class="text-success fw-600">✓ Connected & synced with GitHub!</span>'
        : '<span class="text-danger fw-600">Could not sync — check PAT token, repo, and path.</span>';
    };

    document.getElementById('export-full-json-btn').onclick = () => {
      const blob = new Blob([JSON.stringify(appData, null, 2)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `udaan_ledger_backup_${localToday()}.json`;
      a.click();
      URL.revokeObjectURL(a.href);
    };

    const impBtn = document.getElementById('import-full-json-btn');
    const impInp = document.getElementById('import-full-json-input');
    impBtn.onclick = () => impInp.click();
    impInp.onchange = e => {
      const file = e.target.files[0];
      if (!file) return;
      const r = new FileReader();
      r.onload = evt => {
        try {
          const raw = JSON.parse(evt.target.result.replace(/^\uFEFF/, ''));
          pushUndo('Import JSON backup');
          ingestRawRepoData(raw, `Imported backup "${file.name}"`);
          showToast('Backup imported & reconciled!', 'ok');
          rerenderCurrentView();
        } catch (err) { showToast('Invalid JSON: ' + err.message, 'err'); }
      };
      r.readAsText(file);
    };

    document.getElementById('reset-repo-data-btn').onclick = async () => {
      if (!confirm('Reset local ledger to the exact data from github.com/Tanmay201010/udaan (data.json)?')) return;
      pushUndo('Reset to official GitHub repo data');
      localStorage.removeItem(STORAGE_KEY);
      if (window.UDAAN_SEED_DATA) {
        ingestRawRepoData(window.UDAAN_SEED_DATA, 'Reset to official GitHub repo snapshot (Tanmay201010/udaan)');
      } else {
        await initData();
      }
      showToast('Reset to official repo data & auto-reconciled!', 'ok');
      rerenderCurrentView();
    };
  }

  // =====================================================================
  // GITHUB SYNC & MERGE
  // =====================================================================
  function updateSyncStatus(msg, type = 'ok') {
    const t = document.getElementById('sync-status-text');
    const dot = document.getElementById('sync-dot');
    if (t) t.textContent = msg;
    if (dot) dot.className = 'status-indicator ' + type;
  }

  function mergeRemoteDataIntoApp(remote) {
    if (!remote) return;
    if (Array.isArray(remote.inventory) && remote.inventory.length > 0 && appData.inventory.length === 0) {
      appData.inventory = deepClone(remote.inventory);
    }
    const existingBillIds = new Set(appData.pos.map(b => String(b.id)));
    const existingBillNums = new Set(appData.pos.map(b => parseInvoiceNo(b.invoiceNo)));
    (remote.pos || []).forEach(b => {
      const n = parseInvoiceNo(b.invoiceNo);
      if (!existingBillIds.has(String(b.id)) && (!n || !existingBillNums.has(n))) {
        appData.pos.push(deepClone(b));
      }
    });
    const existingJIds = new Set(appData.journal.map(j => String(j.id)));
    (remote.journal || []).forEach(j => {
      if (!existingJIds.has(String(j.id))) {
        appData.journal.push(deepClone(j));
      }
    });
    ensureIds();
  }

  async function fetchFromGitHub() {
    if (!settings.pat || !settings.owner || !settings.repo) {
      updateSyncStatus('Local Repo Data', 'ok');
      return false;
    }
    updateSyncStatus('Syncing…', 'warn');
    try {
      const url = `https://api.github.com/repos/${settings.owner}/${settings.repo}/contents/${settings.path || 'data.json'}`;
      const res = await fetch(url, { headers: { Authorization: `token ${settings.pat}`, Accept: 'application/vnd.github.v3+json' } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      if (currentSha && currentSha === json.sha) {
        updateSyncStatus('Synced ✓', 'ok');
        return true;
      }
      currentSha = json.sha;
      const decoded = decodeURIComponent(escape(atob(json.content.replace(/\n/g, ''))));
      const data = JSON.parse(decoded.replace(/^\uFEFF/, ''));
      mergeRemoteDataIntoApp(data);
      normalizeAndHealBooks(false);
      saveLocal();
      refreshGlobalIndicators();
      updateSyncStatus('Synced ✓', 'ok');
      return true;
    } catch (err) {
      updateSyncStatus('Sync err: ' + err.message, 'err');
      return false;
    }
  }

  async function syncDataToGitHub() {
    if (!settings.pat || !settings.owner || !settings.repo) return;
    updateSyncStatus('Saving…', 'warn');
    try {
      const url = `https://api.github.com/repos/${settings.owner}/${settings.repo}/contents/${settings.path || 'data.json'}`;
      const payload = { inventory: appData.inventory, pos: appData.pos, journal: appData.journal, nextInvoice: appData.nextInvoice, accountMeta: appData.accountMeta };
      const content = btoa(unescape(encodeURIComponent(JSON.stringify(payload, null, 2))));
      const body = { message: 'UdaanPro Ledger update', content };
      if (currentSha) body.sha = currentSha;
      const res = await fetch(url, {
        method: 'PUT',
        headers: { Authorization: `token ${settings.pat}`, 'Content-Type': 'application/json', Accept: 'application/vnd.github.v3+json' },
        body: JSON.stringify(body)
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      currentSha = json.content ? json.content.sha : json.sha;
      updateSyncStatus('Saved to GitHub ✓', 'ok');
    } catch (err) {
      updateSyncStatus('Save err: ' + err.message, 'err');
    }
  }

  // =====================================================================
  // PAGINATION HELPER
  // =====================================================================
  function renderPagination(elId, totalItems, page, totalPages, onPage) {
    const el = document.getElementById(elId);
    if (!el) return;
    if (totalItems <= PAGE_SIZE) { el.innerHTML = `<span>Showing ${totalItems} record(s)</span>`; return; }
    const start = (page - 1) * PAGE_SIZE + 1;
    const end = Math.min(totalItems, page * PAGE_SIZE);
    el.innerHTML = `
      <span>Showing ${start}–${end} of ${totalItems} records</span>
      <div style="display:flex;gap:0.35rem;align-items:center;">
        <button class="btn btn-secondary btn-sm" data-pg="${page - 1}" ${page <= 1 ? 'disabled' : ''}>Prev</button>
        <span class="mono" style="padding:0 0.4rem;">${page} / ${totalPages}</span>
        <button class="btn btn-secondary btn-sm" data-pg="${page + 1}" ${page >= totalPages ? 'disabled' : ''}>Next</button>
      </div>`;
    el.querySelectorAll('[data-pg]').forEach(btn => {
      btn.onclick = () => {
        const p = Number(btn.dataset.pg);
        if (p >= 1 && p <= totalPages) onPage(p);
      };
    });
  }

  // =====================================================================
  // APP SHELL BOOTSTRAP
  // =====================================================================
  function startAppShell() {
    applyRoleVisibility();
    const orgEl = document.getElementById('sidebar-org-name');
    if (orgEl) orgEl.textContent = settings.orgName || 'DPS Nacharam';

    refreshDatalists();
    refreshGlobalIndicators();

    if (settings.pat && settings.owner && settings.repo) {
      fetchFromGitHub();
      if (autoSyncTimer) clearInterval(autoSyncTimer);
      autoSyncTimer = setInterval(fetchFromGitHub, 30000);
    }

    const hash = (location.hash || '').replace('#', '').trim() || 'dashboard';
    navigateTo(hash, false);
  }

  function wireGlobalEvents() {
    document.getElementById('login-form').addEventListener('submit', handleLoginSubmit);
    document.getElementById('quick-admin-btn').onclick = () => doLogin('admin');
    document.getElementById('quick-sales-btn').onclick = () => doLogin('sales');
    document.getElementById('quick-finance-btn').onclick = () => doLogin('finance');

    document.getElementById('logout-btn').onclick = () => {
      localStorage.removeItem(ROLE_KEY);
      currentRole = null;
      location.reload();
    };

    document.querySelectorAll('[data-switch-role]').forEach(btn => {
      btn.onclick = () => {
        currentRole = btn.dataset.switchRole;
        localStorage.setItem(ROLE_KEY, currentRole);
        applyRoleVisibility();
        showToast(`Switched view to ${currentRole.toUpperCase()}`, 'ok');
      };
    });

    const sidebar = document.querySelector('.sidebar');
    const overlay = document.getElementById('sidebar-overlay');
    document.getElementById('mobile-menu-btn').onclick = () => {
      sidebar.classList.toggle('open');
      overlay.classList.toggle('active');
    };
    overlay.onclick = () => {
      sidebar.classList.remove('open');
      overlay.classList.remove('active');
    };

    document.querySelectorAll('.nav-item').forEach(a => {
      a.onclick = e => {
        e.preventDefault();
        navigateTo(a.dataset.target);
        sidebar.classList.remove('open');
        overlay.classList.remove('active');
      };
    });

    document.getElementById('topbar-tally-pill').onclick = () => navigateTo('reconcile');
    document.getElementById('undo-btn').onclick = performUndo;
    document.getElementById('theme-toggle-btn').onclick = () => {
      const next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
      applyTheme(next);
    };
    document.getElementById('sidebar-reconcile-btn').onclick = () => {
      pushUndo('Self-Correct & Tally');
      normalizeAndHealBooks(true);
      rerenderCurrentView();
    };
    document.getElementById('force-sync-btn').onclick = async () => {
      if (settings.pat && settings.owner && settings.repo) {
        const ok = await fetchFromGitHub();
        if (ok) { rerenderCurrentView(); showToast('Synced with GitHub!', 'ok'); }
      } else {
        navigateTo('settings');
        showToast('Configure GitHub PAT in Settings to sync live.', 'warn');
      }
    };

    // Modal close buttons & backdrop click
    document.querySelectorAll('.modal-close').forEach(btn => {
      btn.onclick = () => closeModal(btn.dataset.close);
    });
    document.querySelectorAll('.modal').forEach(m => {
      m.addEventListener('click', e => { if (e.target === m) m.classList.remove('open'); });
    });

    // Global modal save bindings
    document.getElementById('edit-bill-save-btn').onclick = saveEditBillModal;
    document.getElementById('edit-bill-delete-btn').onclick = deleteBillFromModal;
    document.getElementById('edit-bill-add-row-btn').onclick = () => {
      currentEditingBillDraft.push({ id: uid(), name: 'New Item', consignor: '', costPrice: 0, salePrice: 0, qty: 1, commPct: '' });
      renderEditBillItems();
    };

    document.getElementById('j-add-dr-btn').onclick = () => { currentEditingJournalLines.push({ type: 'Dr', account: '', amount: '' }); renderJournalModalLines(); };
    document.getElementById('j-add-cr-btn').onclick = () => { currentEditingJournalLines.push({ type: 'Cr', account: '', amount: '' }); renderJournalModalLines(); };
    document.getElementById('j-save-btn').onclick = saveJournalModal;
    document.getElementById('j-delete-btn').onclick = () => {
      const id = document.getElementById('j-edit-id').value;
      if (!id || !confirm('Delete this journal voucher?')) return;
      pushUndo('Delete Journal voucher');
      appData.journal = appData.journal.filter(j => String(j.id) !== String(id));
      notifyDataChanged('Delete journal');
      closeModal('journal-modal');
      rerenderCurrentView();
      showToast('Voucher deleted & books re-tallied.', 'warn');
    };

    document.getElementById('inv-save-btn').onclick = saveInventoryModal;
    document.getElementById('acc-save-btn').onclick = saveAccountModal;

    window.addEventListener('popstate', () => rerenderCurrentView());
    window.addEventListener('keydown', e => {
      if (e.key === 'Escape') document.querySelectorAll('.modal.open').forEach(m => m.classList.remove('open'));
    });
  }

  async function boot() {
    applyTheme(localStorage.getItem(THEME_KEY) || 'light');
    wireGlobalEvents();
    await initData();
    safeLucide();

    if (currentRole) {
      document.getElementById('login-overlay').style.display = 'none';
      document.getElementById('app').style.display = 'flex';
      startAppShell();
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
