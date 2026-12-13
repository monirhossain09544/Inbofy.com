/**
 * Inbofy (inbofy.com) — Interactive Static Application
 * Warm Tactile Paper Studio + Borderless Skiff-Style Inbox + Native Web APIs.
 */

import {
  INBOFY_CONFIG,
  DOMAIN_POOL,
  ALIAS_ADJECTIVES,
  ALIAS_SUFFIXES,
  buildInitialMessages,
  SIMULATED_TEMPLATES,
} from './domains.js';
import { safeRenderEmailHTML, buildRawRfc822 } from './sanitize.js';
import { renderQrSvg } from './qrcode.js';

const VAULT_KEY = 'inbofy_vault_v1';
const ACTIVE_CODE_KEY = 'inbofy_active_code_v1';
const ACCESS_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
const RING_CIRCUMFERENCE = 2 * Math.PI * 9.5; // ~59.69
const MAX_FREE_SESSION_MS = 180 * 60 * 1000; // 3 hours free cap
const MAX_PRO_SESSION_MS = 24 * 60 * 60 * 1000; // 24 hours Pro sticky cap

// Conditional popover polyfill for older browsers (modern-web-guidance)
if (!Object.hasOwn(HTMLElement.prototype, 'popover')) {
  import('https://cdn.jsdelivr.net/npm/@oddbird/popover-polyfill@0.6.1/+esm').catch(() => {});
}

// ============================================================================
// State & Multi-Account Anonymous Access Code Vault
// ============================================================================
const state = {
  accessCode: null, // e.g. 'INBOFY-fSXKx6D9og' (null on first visit / signed out)
  alias: 'alex.k',
  domain: DOMAIN_POOL[0].domain,
  messages: [],
  activeMessageId: null,
  inboxFilter: 'all', // 'all' | 'unread'
  searchQuery: '',
  readerTab: 'html', // 'html' | 'text' | 'raw'
  poolFilter: 'all', // 'all' | 'active' | 'reserve'
  expiresAt: Date.now() + INBOFY_CONFIG.inboxTtlMinutes * 60 * 1000,
  sessionTotalMs: INBOFY_CONFIG.inboxTtlMinutes * 60 * 1000,
  simCursor: 0,
  lastDeleted: null,
  pro: {
    active: false,
    billing: 'yearly', // 'yearly' | 'monthly'
    paymentMethod: 'bkash',
    trxID: '',
  },
};

function getCurrentAddress() {
  return `${state.alias}@${state.domain}`;
}

function generateAccessCode() {
  const bytes = new Uint8Array(10);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  let suffix = '';
  for (let i = 0; i < bytes.length; i += 1) {
    suffix += ACCESS_CODE_ALPHABET[bytes[i] % ACCESS_CODE_ALPHABET.length];
  }
  return `INBOFY-${suffix}`;
}

function normalizeAccessCode(raw) {
  const trimmed = String(raw || '').trim().replace(/\s+/g, '');
  if (!trimmed) return '';
  if (/^inbofy-/i.test(trimmed)) {
    return `INBOFY-${trimmed.slice(7)}`;
  }
  return trimmed;
}

function isValidAccessCode(code) {
  return /^INBOFY-[A-Za-z0-9]{8,16}$/.test(code);
}

function hashCodeString(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function deriveAddressFromAccessCode(code) {
  const h = hashCodeString(code);
  const activeDomains = DOMAIN_POOL.filter((d) => d.tier === 'active');
  const adj = ALIAS_ADJECTIVES[h % ALIAS_ADJECTIVES.length];
  const suf = ALIAS_SUFFIXES[(h >>> 8) % ALIAS_SUFFIXES.length];
  const dom = activeDomains[(h >>> 16) % activeDomains.length].domain;
  return { alias: `${adj}.${suf}`, domain: dom };
}

function loadVault() {
  try {
    const raw = localStorage.getItem(VAULT_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function saveVault(vault) {
  try {
    localStorage.setItem(VAULT_KEY, JSON.stringify(vault));
  } catch {
    // Ignore storage errors
  }
}

function persistState() {
  try {
    if (!state.accessCode) {
      localStorage.removeItem(ACTIVE_CODE_KEY);
      return;
    }
    const vault = loadVault();
    vault[state.accessCode] = {
      accessCode: state.accessCode,
      alias: state.alias,
      domain: state.domain,
      messages: state.messages,
      expiresAt: state.expiresAt,
      sessionTotalMs: state.sessionTotalMs,
      simCursor: state.simCursor,
      pro: { ...state.pro },
      updatedAt: Date.now(),
    };
    saveVault(vault);
    localStorage.setItem(ACTIVE_CODE_KEY, state.accessCode);
  } catch {
    // Ignore storage errors
  }
}

function applyAccountRecord(record) {
  state.accessCode = record.accessCode;
  state.alias = record.alias;
  state.domain = DOMAIN_POOL.some((d) => d.domain === record.domain) ? record.domain : DOMAIN_POOL[0].domain;
  state.activeMessageId = null;
  state.inboxFilter = 'all';
  state.searchQuery = '';
  state.messages = Array.isArray(record.messages) ? record.messages : buildInitialMessages(getCurrentAddress());
  state.expiresAt =
    typeof record.expiresAt === 'number' && record.expiresAt > Date.now() + 5_000
      ? record.expiresAt
      : Date.now() + INBOFY_CONFIG.inboxTtlMinutes * 60 * 1000;
  state.sessionTotalMs =
    typeof record.sessionTotalMs === 'number' && record.sessionTotalMs >= INBOFY_CONFIG.inboxTtlMinutes * 60 * 1000
      ? record.sessionTotalMs
      : Math.max(INBOFY_CONFIG.inboxTtlMinutes * 60 * 1000, state.expiresAt - Date.now());
  state.simCursor = Number.isInteger(record.simCursor) ? record.simCursor : 0;
  const savedPro = record.pro && typeof record.pro === 'object' ? record.pro : {};
  state.pro = {
    active: Boolean(savedPro.active),
    billing: savedPro.billing === 'monthly' ? 'monthly' : 'yearly',
    paymentMethod: 'bkash',
    trxID: typeof savedPro.trxID === 'string' ? savedPro.trxID : '',
  };
}

function hydrateState() {
  try {
    const activeCode = localStorage.getItem(ACTIVE_CODE_KEY);
    if (activeCode && isValidAccessCode(activeCode)) {
      const vault = loadVault();
      const saved = vault[activeCode];
      if (saved && saved.alias && saved.domain) {
        applyAccountRecord({ ...saved, accessCode: activeCode });
        return;
      }
    }
  } catch {
    // Start signed out on first visit
  }
  state.accessCode = null;
}

// ============================================================================
// DOM Elements
// ============================================================================
const el = {
  headerAccessBtn: document.getElementById('header-access-btn'),
  headerAccessDot: document.getElementById('header-access-dot'),
  stageOnboarding: document.getElementById('stage-onboarding'),
  onboardAliasWrap: document.querySelector('.creator-alias-wrap'),
  onboardAliasInput: document.getElementById('onboard-alias-input'),
  onboardGhostType: document.getElementById('onboard-ghost-type'),
  onboardGhostText: document.getElementById('onboard-ghost-text'),
  onboardRandomBtn: document.getElementById('onboard-random-btn'),
  onboardDomainBtn: document.getElementById('onboard-domain-btn'),
  onboardDomainName: document.getElementById('onboard-domain-name'),
  createInboxBtn: document.getElementById('create-inbox-btn'),
  stageRestoreBtn: document.getElementById('stage-restore-btn'),
  addressBar: document.getElementById('address-bar'),
  stageFooterRow: document.getElementById('stage-footer-row'),

  lifespanWidget: document.getElementById('lifespan-widget'),
  ttlRingProgress: document.getElementById('ttl-ring-progress'),
  ttlDisplay: document.getElementById('ttl-display'),
  extendTtlBtn: document.getElementById('extend-ttl-btn'),
  extendFloatTag: document.getElementById('extend-float-tag'),
  timerPopover: document.getElementById('timer-popover'),
  timerPopClock: document.getElementById('timer-pop-clock'),
  timerPopUntil: document.getElementById('timer-pop-until'),
  timerPopBar: document.getElementById('timer-pop-bar'),
  timerBoostBtns: Array.from(document.querySelectorAll('.timer-boost-btn')),
  timerProBoostBtn: document.getElementById('timer-pro-boost-btn'),
  timerProBadge: document.getElementById('timer-pro-badge'),
  activeAddress: document.getElementById('active-address'),
  addressClickCopy: document.getElementById('address-click-copy'),
  copyAddressBtn: document.getElementById('copy-address-btn'),
  copyBtnLabel: document.getElementById('copy-btn-label'),

  headerPricingBtn: document.getElementById('header-pricing-btn'),
  footerPricingBtn: document.getElementById('footer-pricing-btn'),
  openProBtn: document.getElementById('open-pro-btn'),
  openProLabel: document.getElementById('open-pro-label'),
  openProDot: document.getElementById('open-pro-dot'),
  customizeBtn: document.getElementById('customize-btn'),
  randomBtn: document.getElementById('random-btn'),
  qrBtn: document.getElementById('qr-btn'),
  burnBtn: document.getElementById('burn-btn'),

  inboxStage: document.getElementById('inbox-stage'),
  inboxListView: document.getElementById('inbox-list-view'),
  inboxLiveText: document.getElementById('inbox-live-text'),
  countAll: document.getElementById('count-all'),
  countUnread: document.getElementById('count-unread'),
  filterTabs: Array.from(document.querySelectorAll('.inbox-bar .seg-tab')),
  inboxSearch: document.getElementById('inbox-search'),
  refreshBtn: document.getElementById('refresh-btn'),
  simulateBtn: document.getElementById('simulate-btn'),
  clearInboxBtn: document.getElementById('clear-inbox-btn'),
  mailSheet: document.getElementById('mail-sheet'),
  messageRows: document.getElementById('message-rows'),
  inboxEmpty: document.getElementById('inbox-empty'),
  emptyTitle: document.getElementById('empty-title'),
  emptyCopy: document.getElementById('empty-copy'),
  emptyAddressCode: document.getElementById('empty-address-code'),
  emptySimulateBtn: document.getElementById('empty-simulate-btn'),

  readerView: document.getElementById('reader-view'),
  readerBackBtn: document.getElementById('reader-back-btn'),
  readerTabs: Array.from(document.querySelectorAll('.reader-tab')),
  toggleReadBtn: document.getElementById('toggle-read-btn'),
  downloadEmlBtn: document.getElementById('download-eml-btn'),
  deleteMsgBtn: document.getElementById('delete-msg-btn'),
  readerSubject: document.getElementById('reader-subject'),
  readerAvatar: document.getElementById('reader-avatar'),
  readerFromName: document.getElementById('reader-from-name'),
  readerFromEmail: document.getElementById('reader-from-email'),
  readerTo: document.getElementById('reader-to'),
  readerTime: document.getElementById('reader-time'),
  readerSpf: document.getElementById('reader-spf'),
  readerDkim: document.getElementById('reader-dkim'),
  readerSize: document.getElementById('reader-size'),
  readerOtpCard: document.getElementById('reader-otp-card'),
  readerOtpValue: document.getElementById('reader-otp-value'),
  readerCopyOtpBtn: document.getElementById('reader-copy-otp-btn'),
  paneHtml: document.getElementById('pane-html'),
  paneText: document.getElementById('pane-text'),
  paneRaw: document.getElementById('pane-raw'),
  emailHtmlCanvas: document.getElementById('email-html-canvas'),
  emailTextCanvas: document.getElementById('email-text-canvas'),
  emailRawCanvas: document.getElementById('email-raw-canvas'),

  domainGrid: document.getElementById('domain-grid'),
  poolFilterBtns: Array.from(document.querySelectorAll('.pool-filter-btn')),

  customizeDialog: document.getElementById('customize-dialog'),
  customizeForm: document.getElementById('customize-form'),
  customizeDomainView: document.getElementById('customize-domain-view'),
  customPreview: document.getElementById('custom-preview'),
  customAliasInput: document.getElementById('custom-alias-input'),
  customDomainTrigger: document.getElementById('custom-domain-trigger'),
  customDomainTriggerDot: document.getElementById('custom-domain-trigger-dot'),
  customDomainTriggerName: document.getElementById('custom-domain-trigger-name'),
  customDomainTriggerMeta: document.getElementById('custom-domain-trigger-meta'),
  domainPickerBackBtn: document.getElementById('domain-picker-back-btn'),
  domainPickerCloseBtn: document.getElementById('domain-picker-close-btn'),
  domainPickerTabs: Array.from(document.querySelectorAll('.domain-picker-tab')),
  domainPickerList: document.getElementById('domain-picker-list'),
  aliasChips: Array.from(document.querySelectorAll('.alias-chip')),

  qrDialog: document.getElementById('qr-dialog'),
  qrContainer: document.getElementById('qr-container'),
  qrAddressLabel: document.getElementById('qr-address-label'),
  qrCopyBtn: document.getElementById('qr-copy-btn'),

  burnDialog: document.getElementById('burn-dialog'),
  burnTargetAddress: document.getElementById('burn-target-address'),

  proDialog: document.getElementById('pro-dialog'),
  proScrollArea: document.getElementById('pro-scroll-area'),
  proDialogTitle: document.getElementById('pro-dialog-title'),
  proDialogSub: document.getElementById('pro-dialog-sub'),
  plansTrack: document.getElementById('plans-track'),
  plansCarouselStatus: document.getElementById('plans-carousel-status'),
  planPrevBtn: document.getElementById('plan-prev-btn'),
  planNextBtn: document.getElementById('plan-next-btn'),
  planMarkerBtns: Array.from(document.querySelectorAll('.plan-marker-btn')),
  proCloseBtn: document.getElementById('pro-close-btn'),
  proPlansView: document.getElementById('pro-plans-view'),
  proCheckoutView: document.getElementById('pro-checkout-view'),
  proActiveView: document.getElementById('pro-active-view'),
  billingTabs: Array.from(document.querySelectorAll('.billing-tab')),
  proPriceAmount: document.getElementById('pro-price-amount'),
  proPriceCadence: document.getElementById('pro-price-cadence'),
  proGoCheckoutBtn: document.getElementById('pro-go-checkout-btn'),
  proBackPlansBtn: document.getElementById('pro-back-plans-btn'),
  checkoutPlanLabel: document.getElementById('checkout-plan-label'),
  checkoutAccessCode: document.getElementById('checkout-access-code'),
  checkoutTotal: document.getElementById('checkout-total'),
  checkoutPeriod: document.getElementById('checkout-period'),
  bkashCheckoutStatus: document.getElementById('bkash-checkout-status'),
  proBkashPayBtn: document.getElementById('pro-bkash-pay-btn'),
  proBkashPayLabel: document.getElementById('pro-bkash-pay-label'),
  bkashBtnSpinner: document.getElementById('bkash-btn-spinner'),
  bkashBtnBird: document.getElementById('bkash-btn-bird'),
  bkashSdkBtn: document.getElementById('bKash_button'),
  proActiveMeta: document.getElementById('pro-active-meta'),
  proDowngradeBtn: document.getElementById('pro-downgrade-btn'),
  proViewKeyBtn: document.getElementById('pro-view-key-btn'),

  accessDialog: document.getElementById('access-dialog'),
  accessManageView: document.getElementById('access-manage-view'),
  accessRestoreView: document.getElementById('access-restore-view'),
  accessDialogTitle: document.getElementById('access-dialog-title'),
  accessManageSub: document.getElementById('access-manage-sub'),
  accessCloseBtn: document.getElementById('access-close-btn'),
  accessPlanBadge: document.getElementById('access-plan-badge'),
  accessKeyDisplay: document.getElementById('access-key-display'),
  accessCopyBtn: document.getElementById('access-copy-btn'),
  accessCopyLabel: document.getElementById('access-copy-label'),
  accessDownloadBtn: document.getElementById('access-download-btn'),
  accessGoRestoreBtn: document.getElementById('access-go-restore-btn'),
  accessLogoutBtn: document.getElementById('access-logout-btn'),
  accessDoneBtn: document.getElementById('access-done-btn'),
  accessBackBtn: document.getElementById('access-back-btn'),
  accessRestoreCloseBtn: document.getElementById('access-restore-close-btn'),
  accessRestoreCancelBtn: document.getElementById('access-restore-cancel-btn'),
  accessCodeInput: document.getElementById('access-code-input'),
  accessRestoreError: document.getElementById('access-restore-error'),

  toastRegion: document.getElementById('toast-region'),
};

// ============================================================================
// Formatting & Brand Avatars
// ============================================================================
function formatOtp(code) {
  if (!code) return '';
  const digits = String(code).replace(/\s+/g, '');
  if (digits.length === 6) return `${digits.slice(0, 3)} ${digits.slice(3)}`;
  return digits;
}

function formatRelativeTime(timestamp) {
  const diffSec = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
  if (diffSec < 45) return 'Just now';
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return new Date(timestamp).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function formatFullTime(timestamp) {
  return new Date(timestamp).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function getSnippet(text) {
  return (text || '').replace(/\s+/g, ' ').trim().slice(0, 125);
}

function buildOtpKeycapsHtml(code) {
  const digits = String(code || '').replace(/\s+/g, '');
  if (!digits) return '';
  const parts = [];
  for (let i = 0; i < digits.length; i += 1) {
    if (digits.length === 6 && i === 3) {
      parts.push('<span class="otp-gap" aria-hidden="true"></span>');
    }
    parts.push(`<span class="otp-digit">${digits[i]}</span>`);
  }
  return parts.join('');
}

function getBrandBadgeInfo(fromName) {
  const key = (fromName || '').toLowerCase();
  if (key.includes('github')) {
    return {
      cls: 'brand-github',
      svg: `<svg width="17" height="17" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2a10 10 0 0 0-3.16 19.49c.5.09.68-.22.68-.48v-1.7c-2.78.6-3.37-1.34-3.37-1.34-.45-1.16-1.11-1.47-1.11-1.47-.91-.62.07-.61.07-.61 1 .07 1.53 1.03 1.53 1.03.89 1.53 2.34 1.09 2.91.83.09-.65.35-1.09.63-1.34-2.22-.25-4.55-1.11-4.55-4.95 0-1.09.39-1.99 1.03-2.69-.1-.25-.45-1.27.1-2.65 0 0 .84-.27 2.75 1.02A9.56 9.56 0 0 1 12 6.84c.85 0 1.71.11 2.51.33 1.91-1.29 2.75-1.02 2.75-1.02.55 1.38.2 2.4.1 2.65.64.7 1.03 1.6 1.03 2.69 0 3.85-2.34 4.7-4.57 4.95.36.31.68.92.68 1.85v2.75c0 .27.18.58.69.48A10 10 0 0 0 12 2z"/></svg>`,
    };
  }
  if (key.includes('stripe')) {
    return {
      cls: 'brand-stripe',
      svg: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M16.5 7.5c-.8-1-2.4-1.5-4.3-1.5-2.6 0-4.4 1.2-4.4 3.1 0 3.7 8.4 2.1 8.4 6.1 0 2-1.8 3.3-4.6 3.3-2.1 0-3.8-.7-4.8-1.8"/></svg>`,
    };
  }
  if (key.includes('inbofy')) {
    return {
      cls: 'brand-inbofy',
      svg: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="3"/><path d="M4.5 7.5L12 13L19.5 7.5"/></svg>`,
    };
  }
  if (key.includes('linear')) {
    return {
      cls: 'brand-linear',
      svg: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M4 14l6 6"/><path d="M4 9l11 11"/><path d="M7 4l13 13"/></svg>`,
    };
  }
  if (key.includes('notion')) {
    return {
      cls: 'brand-notion',
      svg: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="3"/><path d="M9 16V8l6 8V8"/></svg>`,
    };
  }
  if (key.includes('cloudflare')) {
    return {
      cls: 'brand-cloudflare',
      svg: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z"/></svg>`,
    };
  }
  if (key.includes('discord')) {
    return {
      cls: 'brand-discord',
      svg: `<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M19.5 5.4A15.8 15.8 0 0 0 15.6 4.2l-.5 1a14.4 14.4 0 0 0-6.2 0l-.5-1a15.9 15.9 0 0 0-3.9 1.2C2 9.1 1.4 12.7 1.7 16.3a16 16 0 0 0 4.8 2.4l1-1.6a10.4 10.4 0 0 1-1.6-.8l.4-.3a11.3 11.3 0 0 0 11.4 0l.4.3c-.5.3-1 .6-1.6.8l1 1.6a16 16 0 0 0 4.8-2.4c.4-4.2-.7-7.8-2.8-10.9ZM8.7 14.1c-.9 0-1.7-.9-1.7-1.9s.7-1.9 1.7-1.9 1.7.9 1.7 1.9-.8 1.9-1.7 1.9Zm6.6 0c-.9 0-1.7-.9-1.7-1.9s.7-1.9 1.7-1.9 1.7.9 1.7 1.9-.8 1.9-1.7 1.9Z"/></svg>`,
    };
  }
  if (key.includes('openai')) {
    return {
      cls: 'brand-openai',
      svg: `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="12 3 19.5 7.3 19.5 16.7 12 21 4.5 16.7 4.5 7.3"/><circle cx="12" cy="12" r="3"/></svg>`,
    };
  }
  if (key.includes('vercel')) {
    return {
      cls: 'brand-vercel',
      svg: `<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><polygon points="12 4 22 20 2 20"/></svg>`,
    };
  }
  return { cls: '', text: (fromName || '?').trim().charAt(0).toUpperCase() };
}

function renderAvatar(node, fromName, large = false) {
  const info = getBrandBadgeInfo(fromName);
  node.className = `sender-avatar${large ? ' lg' : ''} ${info.cls}`.trim();
  if (info.svg) node.innerHTML = info.svg;
  else node.textContent = info.text;
}

async function copyToClipboard(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  document.body.removeChild(ta);
  return ok;
}

let toastTimer = null;
function showToast(message, options = {}) {
  el.toastRegion.innerHTML = '';
  const toast = document.createElement('div');
  toast.className = 'toast';

  const label = document.createElement('span');
  label.textContent = message;
  toast.appendChild(label);

  if (options.undoAction) {
    const undoBtn = document.createElement('button');
    undoBtn.type = 'button';
    undoBtn.className = 'toast-undo-btn';
    undoBtn.textContent = 'Undo';
    undoBtn.addEventListener('click', () => {
      options.undoAction();
      el.toastRegion.innerHTML = '';
    });
    toast.appendChild(undoBtn);
  }

  el.toastRegion.appendChild(toast);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.toastRegion.innerHTML = '';
  }, options.undoAction ? 5000 : 2500);
}

function generateRandomAlias() {
  const adj = ALIAS_ADJECTIVES[Math.floor(Math.random() * ALIAS_ADJECTIVES.length)];
  const suf = ALIAS_SUFFIXES[Math.floor(Math.random() * ALIAS_SUFFIXES.length)];
  const sep = Math.random() > 0.35 ? '.' : '';
  return `${adj}${sep}${suf}`;
}

function sanitizeAliasInput(raw) {
  return String(raw || '')
    .toLowerCase()
    .replace(/[^a-z0-9._-]/g, '')
    .replace(/^[._-]+|[._-]+$/g, '')
    .slice(0, 28);
}

// ============================================================================
// Rendering
// ============================================================================
function formatCountdownClock(remainingMs) {
  const totalSec = Math.max(0, Math.ceil(remainingMs / 1000));
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  const pad = (n) => String(n).padStart(2, '0');
  if (hrs > 0) {
    return `${hrs}:${pad(mins)}:${pad(secs)}`;
  }
  return `${pad(mins)}:${pad(secs)}`;
}

function renderTtl() {
  if (!state.accessCode) return;
  const now = Date.now();
  const remainingMs = state.expiresAt - now;

  if (remainingMs <= 0) {
    rotateRandomAddress(true);
    showToast('Inbox expired — rotated to a fresh address');
    return;
  }

  const totalBase = Math.max(state.sessionTotalMs, remainingMs, INBOFY_CONFIG.inboxTtlMinutes * 60 * 1000);
  const ratio = Math.max(0, Math.min(1, remainingMs / totalBase));
  const minsLeft = remainingMs / 60_000;
  const urgency = minsLeft <= 5 ? 'urgent' : minsLeft <= 15 ? 'warning' : 'healthy';

  const clockStr = formatCountdownClock(remainingMs);
  el.ttlDisplay.textContent = clockStr;
  el.lifespanWidget.dataset.state = urgency;

  const dashOffset = RING_CIRCUMFERENCE * (1 - ratio);
  el.ttlRingProgress.style.strokeDashoffset = dashOffset.toFixed(2);

  if (el.timerPopClock) {
    el.timerPopClock.textContent = clockStr;
    const untilStr = new Date(state.expiresAt).toLocaleTimeString(undefined, {
      hour: 'numeric',
      minute: '2-digit',
    });
    el.timerPopUntil.textContent = `Until ${untilStr}`;
    el.timerPopBar.style.width = `${Math.max(4, ratio * 100).toFixed(1)}%`;
    el.timerPopBar.dataset.state = urgency;
  }
}

function extendSessionBy(minutes) {
  const now = Date.now();
  const maxCapMs = state.pro.active ? MAX_PRO_SESSION_MS : MAX_FREE_SESSION_MS;
  const currentRemaining = Math.max(0, state.expiresAt - now);
  const nextRemaining = Math.min(maxCapMs, currentRemaining + minutes * 60 * 1000);
  const addedActualMins = Math.round((nextRemaining - currentRemaining) / 60_000);

  if (addedActualMins <= 0) {
    showToast(state.pro.active ? 'Maximum 24-hour sticky limit reached' : 'Free 3-hour cap reached — upgrade to Pro for 24h');
    return;
  }

  state.expiresAt = now + nextRemaining;
  state.sessionTotalMs = Math.max(state.sessionTotalMs, nextRemaining);
  renderTtl();
  persistState();

  // Tactile floating boost badge + brief clock flash
  if (el.extendFloatTag) {
    el.extendFloatTag.textContent = addedActualMins >= 60 ? `+${Math.round(addedActualMins / 60)}h` : `+${addedActualMins}m`;
    el.extendFloatTag.classList.remove('is-popping');
    void el.extendFloatTag.offsetWidth;
    el.extendFloatTag.classList.add('is-popping');
  }
  el.ttlDisplay.classList.add('is-boosted');
  setTimeout(() => el.ttlDisplay.classList.remove('is-boosted'), 750);

  const label = addedActualMins >= 60 ? `+${Math.round(addedActualMins / 60)} hr` : `+${addedActualMins} min`;
  showToast(`Extended inbox by ${label}`);
}

const TYPING_EXAMPLES = ['alex.dev', 'maya.hq', 'sam.ops', 'claire.io', 'your.name'];
let typingTimerId = null;
let typingWordIdx = 0;
let typingCharIdx = 0;
let typingDeleting = false;

function syncOnboardingGhostVisibility() {
  if (!el.onboardGhostType || !el.onboardAliasInput) return;
  const focused = document.activeElement === el.onboardAliasInput;
  const hasValue = Boolean(el.onboardAliasInput.value);
  const showGhost = !state.accessCode && !focused && !hasValue;
  el.onboardGhostType.hidden = !showGhost;
  el.onboardAliasInput.placeholder = focused ? 'Type your username' : '';

  if (showGhost) {
    startOnboardingTypingLoop();
  } else {
    stopOnboardingTypingLoop();
  }
}

function stopOnboardingTypingLoop() {
  if (typingTimerId !== null) {
    clearTimeout(typingTimerId);
    typingTimerId = null;
  }
}

function startOnboardingTypingLoop() {
  if (typingTimerId !== null || !el.onboardGhostText) return;
  const reducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (reducedMotion) {
    el.onboardGhostText.textContent = 'your.name';
    return;
  }

  const tick = () => {
    typingTimerId = null;
    if (
      state.accessCode ||
      document.hidden ||
      document.activeElement === el.onboardAliasInput ||
      Boolean(el.onboardAliasInput?.value)
    ) {
      return;
    }

    const word = TYPING_EXAMPLES[typingWordIdx % TYPING_EXAMPLES.length];
    if (!typingDeleting) {
      typingCharIdx = Math.min(word.length, typingCharIdx + 1);
      el.onboardGhostText.textContent = word.slice(0, typingCharIdx);
      if (typingCharIdx >= word.length) {
        typingDeleting = true;
        typingTimerId = setTimeout(tick, 1450);
      } else {
        typingTimerId = setTimeout(tick, 92);
      }
    } else {
      typingCharIdx = Math.max(0, typingCharIdx - 1);
      el.onboardGhostText.textContent = word.slice(0, typingCharIdx);
      if (typingCharIdx <= 0) {
        typingDeleting = false;
        typingWordIdx = (typingWordIdx + 1) % TYPING_EXAMPLES.length;
        typingTimerId = setTimeout(tick, 320);
      } else {
        typingTimerId = setTimeout(tick, 45);
      }
    }
  };

  typingTimerId = setTimeout(tick, 220);
}

function pingHeaderKeyIcon() {
  if (!el.headerAccessBtn) return;
  el.headerAccessBtn.classList.remove('is-key-ping');
  void el.headerAccessBtn.offsetWidth;
  el.headerAccessBtn.classList.add('is-key-ping');
}

function renderOnboardingComposer(forceInputSync = false) {
  const item = DOMAIN_POOL.find((d) => d.domain === draftOnboardDomain) || DOMAIN_POOL[0];
  draftOnboardDomain = item.domain;
  if (el.onboardAliasInput && (forceInputSync || document.activeElement !== el.onboardAliasInput)) {
    el.onboardAliasInput.value = draftOnboardAlias;
  }
  if (el.onboardDomainName) {
    el.onboardDomainName.textContent = item.domain;
  }
  syncOnboardingGhostVisibility();
}

function flashOnboardingDomainBtn() {
  if (!el.onboardDomainBtn) return;
  el.onboardDomainBtn.classList.remove('is-flash');
  void el.onboardDomainBtn.offsetWidth;
  el.onboardDomainBtn.classList.add('is-flash');
  setTimeout(() => el.onboardDomainBtn.classList.remove('is-flash'), 650);
}

function renderStage() {
  const signedIn = Boolean(state.accessCode);
  el.stageOnboarding.hidden = signedIn;
  el.addressBar.hidden = !signedIn;
  el.stageFooterRow.hidden = !signedIn;

  el.headerAccessBtn.hidden = !signedIn;
  el.headerAccessDot.hidden = !signedIn;

  if (!signedIn) {
    renderOnboardingComposer();
    return;
  }

  stopOnboardingTypingLoop();

  el.activeAddress.innerHTML = '';
  const localSpan = document.createElement('span');
  localSpan.className = 'addr-local';
  localSpan.textContent = state.alias;
  const domSpan = document.createElement('span');
  domSpan.className = 'addr-domain';
  domSpan.textContent = `@${state.domain}`;
  el.activeAddress.append(localSpan, domSpan);

  renderTtl();
}

function getFilteredMessages() {
  const q = state.searchQuery.trim().toLowerCase();
  return state.messages.filter((msg) => {
    if (state.inboxFilter === 'unread' && msg.read) return false;
    if (!q) return true;
    return (
      msg.fromName.toLowerCase().includes(q) ||
      msg.fromEmail.toLowerCase().includes(q) ||
      msg.subject.toLowerCase().includes(q) ||
      msg.text.toLowerCase().includes(q)
    );
  });
}

function deleteMessageById(id) {
  const idx = state.messages.findIndex((m) => m.id === id);
  if (idx === -1) return;
  const [removed] = state.messages.splice(idx, 1);
  state.lastDeleted = { msg: removed, index: idx };
  if (state.activeMessageId === id) {
    state.activeMessageId = null;
  }
  renderInbox();
  persistState();

  showToast(`Deleted "${removed.subject.slice(0, 30)}"`, {
    undoAction: () => {
      if (!state.lastDeleted) return;
      state.messages.splice(state.lastDeleted.index, 0, state.lastDeleted.msg);
      state.lastDeleted = null;
      renderInbox();
      persistState();
    },
  });
}

function renderInbox() {
  if (!state.accessCode) {
    el.inboxStage.hidden = true;
    el.readerView.hidden = true;
    return;
  }

  el.inboxStage.hidden = false;

  const unreadCount = state.messages.filter((m) => !m.read).length;
  el.countAll.textContent = String(state.messages.length);
  if (el.countUnread) el.countUnread.textContent = String(unreadCount);
  el.clearInboxBtn.hidden = state.messages.length === 0;

  if (state.activeMessageId) {
    const activeMsg = state.messages.find((m) => m.id === state.activeMessageId);
    if (activeMsg) {
      el.inboxListView.hidden = true;
      el.readerView.hidden = false;
      renderReader(activeMsg);
      return;
    }
    state.activeMessageId = null;
  }

  el.inboxListView.hidden = false;
  el.readerView.hidden = true;

  const visible = getFilteredMessages();
  el.messageRows.innerHTML = '';

  if (visible.length === 0) {
    el.mailSheet.hidden = true;
    el.inboxEmpty.hidden = false;
    el.emptyAddressCode.textContent = getCurrentAddress();
    if (state.messages.length > 0) {
      el.emptyTitle.textContent = state.inboxFilter === 'unread' ? 'All caught up' : 'No matching emails';
      el.emptyCopy.textContent =
        state.inboxFilter === 'unread'
          ? 'Every message in this inbox has been read. Switch to All to review them.'
          : 'Clear your search or switch back to All.';
      el.emptySimulateBtn.hidden = true;
    } else {
      el.emptyTitle.textContent = 'Your inbox is quiet';
      el.emptyCopy.innerHTML = `Send a message to <code>${getCurrentAddress()}</code> and it will show up right here.`;
      el.emptySimulateBtn.hidden = false;
    }
    return;
  }

  el.inboxEmpty.hidden = true;
  el.mailSheet.hidden = false;

  for (const msg of visible) {
    const row = document.createElement('div');
    row.className = `msg-row${msg.read ? ' is-read' : ''}${msg._isNew ? ' is-new' : ''}`;
    row.setAttribute('role', 'listitem');
    row.setAttribute('tabindex', '0');

    // Column 1: Dedicated Sender Column
    const senderCol = document.createElement('div');
    senderCol.className = 'msg-sender-col';

    const avatar = document.createElement('span');
    renderAvatar(avatar, msg.fromName);

    const senderStack = document.createElement('div');
    senderStack.className = 'sender-meta-stack';

    const nameLine = document.createElement('div');
    nameLine.className = 'sender-name-line';
    if (!msg.read) {
      const dot = document.createElement('span');
      dot.className = 'unread-dot';
      dot.setAttribute('aria-label', 'Unread');
      nameLine.appendChild(dot);
    }
    const sender = document.createElement('span');
    sender.className = 'msg-sender';
    sender.textContent = msg.fromName;
    nameLine.appendChild(sender);

    const senderDom = document.createElement('span');
    senderDom.className = 'msg-sender-domain';
    senderDom.textContent = (msg.fromEmail || '').split('@')[1] || '';

    senderStack.append(nameLine, senderDom);
    senderCol.append(avatar, senderStack);

    // Column 2: Clean Subject + Snippet
    const center = document.createElement('div');
    center.className = 'msg-center';

    const subject = document.createElement('span');
    subject.className = 'msg-subject';
    subject.textContent = msg.subject;

    const snippet = document.createElement('span');
    snippet.className = 'msg-snippet';
    snippet.textContent = getSnippet(msg.text);

    center.append(subject, snippet);

    // Column 3: Timestamp + Mobile Chevron + Desktop Hover Actions
    const right = document.createElement('div');
    right.className = 'msg-right';

    const timeActions = document.createElement('div');
    timeActions.className = 'msg-time-actions';

    const time = document.createElement('span');
    time.className = 'msg-time';
    time.textContent = formatRelativeTime(msg.receivedAt);

    const chevron = document.createElement('span');
    chevron.className = 'msg-mobile-chevron';
    chevron.setAttribute('aria-hidden', 'true');
    chevron.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>`;

    const hoverActions = document.createElement('div');
    hoverActions.className = 'row-hover-actions';

    const readBtn = document.createElement('button');
    readBtn.type = 'button';
    readBtn.className = 'row-mini-btn';
    readBtn.title = msg.read ? 'Mark unread' : 'Mark read';
    readBtn.setAttribute('aria-label', msg.read ? 'Mark unread' : 'Mark read');
    readBtn.innerHTML = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>`;
    readBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      msg.read = !msg.read;
      renderInbox();
      persistState();
      showToast(msg.read ? 'Marked as read' : 'Marked as unread');
    });

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'row-mini-btn danger';
    delBtn.title = 'Delete message';
    delBtn.setAttribute('aria-label', 'Delete message');
    delBtn.innerHTML = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/></svg>`;
    delBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      deleteMessageById(msg.id);
    });

    hoverActions.append(readBtn, delBtn);
    timeActions.append(time, chevron, hoverActions);
    right.appendChild(timeActions);

    row.append(senderCol, center, right);

    const openHandler = () => openMessage(msg.id);
    row.addEventListener('click', openHandler);
    row.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        openHandler();
      }
    });

    el.messageRows.appendChild(row);
    delete msg._isNew;
  }
}

async function renderReader(msg) {
  el.readerSubject.textContent = msg.subject;
  renderAvatar(el.readerAvatar, msg.fromName);
  el.readerFromName.textContent = msg.fromName;
  el.readerFromEmail.textContent = `<${msg.fromEmail}>`;
  el.readerTo.textContent = msg.to;
  el.readerTime.textContent = formatFullTime(msg.receivedAt);
  el.readerSpf.textContent = `SPF ${msg.spf.toLowerCase()}`;
  el.readerDkim.textContent = `DKIM ${msg.dkim.toLowerCase()}`;
  el.readerSize.textContent = msg.size;

  el.toggleReadBtn.title = msg.read ? 'Mark unread' : 'Mark read';
  el.toggleReadBtn.setAttribute('aria-label', msg.read ? 'Mark unread' : 'Mark read');

  if (msg.otp) {
    el.readerOtpCard.hidden = false;
    el.readerOtpValue.innerHTML = buildOtpKeycapsHtml(msg.otp);
    el.readerCopyOtpBtn.textContent = 'Copy code';
  } else {
    el.readerOtpCard.hidden = true;
  }

  for (const tab of el.readerTabs) {
    const active = tab.dataset.view === state.readerTab;
    tab.classList.toggle('is-active', active);
    tab.setAttribute('aria-selected', String(active));
  }

  el.paneHtml.hidden = state.readerTab !== 'html';
  el.paneText.hidden = state.readerTab !== 'text';
  el.paneRaw.hidden = state.readerTab !== 'raw';

  if (state.readerTab === 'html') {
    await safeRenderEmailHTML(el.emailHtmlCanvas, msg.html);
  } else if (state.readerTab === 'text') {
    el.emailTextCanvas.textContent = msg.text;
  } else {
    el.emailRawCanvas.textContent = buildRawRfc822(msg);
  }
}

function renderDomainGrid() {
  const list = DOMAIN_POOL.filter((d) => state.poolFilter === 'all' || d.tier === state.poolFilter);
  el.domainGrid.innerHTML = '';

  for (const item of list) {
    const selected = state.accessCode ? item.domain === state.domain : item.domain === draftOnboardDomain;
    const locked = item.tier === 'reserve' && !state.pro.active;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `domain-tile${selected ? ' is-selected' : ''}`;
    btn.innerHTML = `
      <div class="domain-tile-top">
        <span class="domain-tile-name">${item.domain}</span>
        ${
          locked
            ? '<span class="mini-pro-tag subtle">PRO</span>'
            : `<span class="domain-tier-label"><span class="tier-dot ${item.tier}" aria-hidden="true"></span>${item.tier === 'active' ? 'Free' : 'Pro'}</span>`
        }
      </div>
      <div class="domain-tile-sub">
        <span>${item.letters} letters &middot; ${item.style}</span>
        <span class="domain-action-word">${selected ? (state.accessCode ? 'Current' : 'Selected') : locked ? 'Unlock' : 'Use'}</span>
      </div>
    `;
    btn.addEventListener('click', () => {
      if (locked) {
        openProDialog(`Unlock ${item.domain} and all 6 private Pro .com domains with Inbofy Pro.`);
        return;
      }
      if (!state.accessCode) {
        draftOnboardDomain = item.domain;
        renderOnboardingComposer();
        renderDomainGrid();
        window.scrollTo({ top: 0, behavior: 'smooth' });
        flashOnboardingDomainBtn();
        showToast(`Selected @${item.domain} — tap Create inbox`);
        return;
      }
      switchDomain(item.domain);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
    el.domainGrid.appendChild(btn);
  }
}

function renderProUi() {
  const isPro = state.pro.active;
  el.openProBtn.classList.toggle('is-pro-active', isPro);
  el.openProLabel.textContent = 'Pro';
  el.openProBtn.title = isPro ? 'Inbofy Pro active — manage plan' : 'Explore Inbofy Pro';
  el.openProBtn.setAttribute('aria-label', isPro ? 'Inbofy Pro active' : 'Inbofy Pro');
  if (el.openProDot) el.openProDot.hidden = !isPro;
  el.headerPricingBtn.textContent = isPro ? 'Manage plan' : 'Pricing';

  if (el.timerProBadge) {
    el.timerProBadge.textContent = isPro ? 'READY' : 'PRO';
    el.timerProBadge.classList.toggle('unlocked', isPro);
  }

  // Update BDT billing price readouts inside Pro & bKash Checkout views
  const yearly = state.pro.billing === 'yearly';
  for (const tab of el.billingTabs) {
    const active = tab.dataset.billing === state.pro.billing;
    tab.classList.toggle('is-active', active);
    tab.setAttribute('aria-pressed', String(active));
  }
  const totalFormatted = yearly ? '৳799' : '৳99';
  el.proPriceAmount.textContent = yearly ? '৳67' : '৳99';
  el.proPriceCadence.textContent = yearly ? '/ mo · ৳799 billed yearly' : '/ mo · billed monthly';
  el.checkoutPlanLabel.textContent = 'Inbofy Pro';
  if (el.checkoutAccessCode) {
    el.checkoutAccessCode.textContent = state.accessCode || 'Auto-created on payment';
    el.checkoutAccessCode.classList.toggle('is-muted-note', !state.accessCode);
  }
  el.checkoutTotal.textContent = totalFormatted;
  el.checkoutPeriod.textContent = yearly ? 'per year' : 'per month';
  if (el.proBkashPayLabel && !bkashPaymentBusy) {
    el.proBkashPayLabel.textContent = 'Pay now';
  }
}

function renderAll() {
  renderProUi();
  renderStage();
  renderInbox();
  renderDomainGrid();
  persistState();
}

// ============================================================================
// Actions & Access Code Account Management
// ============================================================================
function createNewAccount(options = {}) {
  const activeDomains = DOMAIN_POOL.filter((d) => d.tier === 'active');
  const chosenDomain =
    options.domain && DOMAIN_POOL.some((d) => d.domain === options.domain)
      ? options.domain
      : activeDomains[Math.floor(Math.random() * activeDomains.length)].domain;

  const code = generateAccessCode();
  const alias = sanitizeAliasInput(options.alias) || generateRandomAlias();
  const address = `${alias}@${chosenDomain}`;
  const isPro = Boolean(options.pro?.active);
  const ttlMs = isPro ? MAX_PRO_SESSION_MS : INBOFY_CONFIG.inboxTtlMinutes * 60 * 1000;

  applyAccountRecord({
    accessCode: code,
    alias,
    domain: chosenDomain,
    messages: buildInitialMessages(address),
    expiresAt: Date.now() + ttlMs,
    sessionTotalMs: ttlMs,
    simCursor: 0,
    pro: options.pro || {
      active: false,
      billing: 'yearly',
      email: '',
      paymentMethod: 'card',
    },
  });

  renderAll();
  pingHeaderKeyIcon();
  if (options.showAccessModal) {
    openAccessDialog('manage', { isNewlyCreated: true });
  } else if (!options.silentToast) {
    showToast('Inbox ready — tap the key icon anytime for your Access Code');
  }
  return code;
}

function restoreAccountByCode(rawInput) {
  const code = normalizeAccessCode(rawInput);
  if (!isValidAccessCode(code)) {
    el.accessRestoreError.textContent = 'Enter a valid code like INBOFY-fSXKx6D9og.';
    el.accessRestoreError.hidden = false;
    el.accessCodeInput.focus();
    return false;
  }

  // Save current account first before switching
  if (state.accessCode && state.accessCode !== code) {
    persistState();
  }

  const vault = loadVault();
  const existing = vault[code];

  if (existing && existing.alias && existing.domain) {
    applyAccountRecord({ ...existing, accessCode: code });
  } else {
    const derived = deriveAddressFromAccessCode(code);
    const addr = `${derived.alias}@${derived.domain}`;
    const ttlMs = INBOFY_CONFIG.inboxTtlMinutes * 60 * 1000;
    applyAccountRecord({
      accessCode: code,
      alias: derived.alias,
      domain: derived.domain,
      messages: buildInitialMessages(addr),
      expiresAt: Date.now() + ttlMs,
      sessionTotalMs: ttlMs,
      simCursor: 0,
      pro: { active: false, billing: 'yearly', email: '', paymentMethod: 'card' },
    });
  }

  el.accessRestoreError.hidden = true;
  el.accessDialog.close();
  renderAll();
  showToast(`Signed in · ${code}`);
  return true;
}

function logoutCurrentAccount() {
  if (state.accessCode) {
    persistState();
  }
  const previousCode = state.accessCode;
  state.accessCode = null;
  state.activeMessageId = null;
  state.searchQuery = '';
  state.inboxFilter = 'all';
  state.pro = { active: false, billing: 'yearly', email: '', paymentMethod: 'card' };
  draftOnboardAlias = '';
  draftOnboardDomain = DOMAIN_POOL[0].domain;
  typingWordIdx = 0;
  typingCharIdx = 0;
  typingDeleting = false;
  try {
    localStorage.removeItem(ACTIVE_CODE_KEY);
  } catch {
    // ignore
  }
  el.accessDialog.close();
  renderAll();
  showToast(previousCode ? `Signed out of ${previousCode}` : 'Signed out');
}

function downloadAccessCodeTxt() {
  if (!state.accessCode) return;
  const planStr = state.pro.active ? `Inbofy Pro (${state.pro.billing})` : 'Free';
  const content = [
    'Inbofy Anonymous Account Backup',
    '===============================',
    `Access Code : ${state.accessCode}`,
    `Active Email: ${getCurrentAddress()}`,
    `Plan        : ${planStr}`,
    '',
    'Keep this code safe. Open Inbofy on any browser or device,',
    'choose "Already have an access code?", and enter this key',
    'to restore your inbox and Pro subscription.',
  ].join('\n');
  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${state.accessCode}.txt`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
  showToast(`Saved ${state.accessCode}.txt`);
}

function showAccessDialogStep(mode, options = {}) {
  const showRestore = mode === 'restore' || !state.accessCode;
  el.accessManageView.hidden = showRestore;
  el.accessRestoreView.hidden = !showRestore;

  if (showRestore) {
    el.accessBackBtn.hidden = !state.accessCode;
    el.accessRestoreError.hidden = true;
    el.accessCodeInput.value = '';
    if (!isCoarsePointer()) {
      setTimeout(() => el.accessCodeInput.focus(), 40);
    }
  } else {
    el.accessDialogTitle.textContent = options.isNewlyCreated ? 'Your inbox is ready' : 'Your access code';
    el.accessManageSub.textContent = options.isNewlyCreated
      ? `${getCurrentAddress()} is live. Save this Access Code to reopen your inbox and Pro plan on any device.`
      : 'Save this key to reopen your inbox and Pro plan on any browser or device.';
    el.accessKeyDisplay.textContent = state.accessCode;
    el.accessPlanBadge.textContent = state.pro.active ? 'PRO ACTIVE' : 'FREE';
    el.accessPlanBadge.classList.toggle('is-pro', state.pro.active);
    el.accessCopyLabel.textContent = 'Copy code';
    el.accessDoneBtn.textContent = options.isNewlyCreated ? 'Open my inbox' : 'Done';
  }
}

function openAccessDialog(mode = 'manage', options = {}) {
  showAccessDialogStep(mode, options);
  el.accessDialog.showModal();
}

function rewriteMessagesAddress(oldAddr, newAddr) {
  if (!oldAddr || oldAddr === newAddr) return;
  const oldDomain = oldAddr.split('@')[1] || '';
  const newDomain = newAddr.split('@')[1] || '';
  state.messages = state.messages.map((m) => ({
    ...m,
    to: newAddr,
    text: (m.text || '').replaceAll(oldAddr, newAddr),
    html: (m.html || '')
      .replaceAll(oldAddr, newAddr)
      .replaceAll(`Inbox ready on ${oldDomain}`, `Inbox ready on ${newDomain}`),
  }));
}

function switchDomain(nextDomain) {
  if (!DOMAIN_POOL.some((d) => d.domain === nextDomain)) return;
  if (state.domain === nextDomain) {
    showToast(`Already using ${nextDomain}`);
    return;
  }
  const prevAddr = getCurrentAddress();
  state.domain = nextDomain;
  const addr = getCurrentAddress();
  rewriteMessagesAddress(prevAddr, addr);
  renderAll();
  showToast(`Switched to ${addr}`);
}

function rotateRandomAddress(resetInbox = false) {
  const activeDomains = DOMAIN_POOL.filter((d) => d.tier === 'active');
  const pool = activeDomains.length ? activeDomains : DOMAIN_POOL;
  let nextDomain = state.domain;
  if (pool.length > 1) {
    const others = pool.filter((d) => d.domain !== state.domain);
    nextDomain = others[Math.floor(Math.random() * others.length)].domain;
  }
  state.alias = generateRandomAlias();
  state.domain = nextDomain;
  state.activeMessageId = null;
  state.sessionTotalMs = INBOFY_CONFIG.inboxTtlMinutes * 60 * 1000;
  state.expiresAt = Date.now() + state.sessionTotalMs;
  state.messages = resetInbox ? [] : buildInitialMessages(getCurrentAddress());
  renderAll();
  showToast(resetInbox ? `Burned — fresh inbox ${getCurrentAddress()}` : `New address ${getCurrentAddress()}`);
}

async function copyActiveAddress() {
  const addr = getCurrentAddress();
  await copyToClipboard(addr);
  el.copyAddressBtn.classList.add('is-copied');
  el.copyBtnLabel.textContent = 'Copied';
  showToast(`Copied ${addr}`);
  setTimeout(() => {
    el.copyAddressBtn.classList.remove('is-copied');
    el.copyBtnLabel.textContent = 'Copy address';
  }, 1800);
}

function openMessage(id) {
  const msg = state.messages.find((m) => m.id === id);
  if (!msg) return;
  msg.read = true;
  state.activeMessageId = id;
  state.readerTab = 'html';
  renderInbox();
  persistState();

  if (el.inboxStage) {
    const rect = el.inboxStage.getBoundingClientRect();
    if (rect.top < 66 || rect.top > window.innerHeight * 0.52) {
      el.inboxStage.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }
}

function closeReader() {
  state.activeMessageId = null;
  renderInbox();
}

function simulateIncomingEmail() {
  const tpl = SIMULATED_TEMPLATES[state.simCursor % SIMULATED_TEMPLATES.length];
  state.simCursor += 1;

  const addr = getCurrentAddress();
  const xssPayload = tpl.includeXssTest
    ? `<script>window.__xss=1</script><img src="https://tracker.invalid/px.gif" onerror="alert(1)" width="1" height="1">`
    : '';

  const otpHtmlBlock = tpl.otp
    ? `
        <div class="em-otp-box">
          <span class="em-otp-label">One-time code</span>
          <strong class="em-otp-code">${tpl.otp}</strong>
        </div>
      `
    : '';

  const newMsg = {
    id: `msg-sim-${Date.now()}`,
    fromName: tpl.fromName,
    fromEmail: tpl.fromEmail,
    to: addr,
    subject: tpl.subject,
    otp: tpl.otp || null,
    receivedAt: Date.now(),
    read: false,
    spf: 'PASS',
    dkim: 'PASS',
    size: tpl.size,
    _isNew: true,
    text: tpl.otp
      ? `${tpl.bodyIntro}\n\nVerification code: ${tpl.otp}\n\n${tpl.footnote}`
      : `${tpl.bodyIntro}\n\n${tpl.footnote}`,
    html: `
      ${xssPayload}
      <div class="em-wrap">
        <p class="em-eyebrow">${tpl.fromName.toUpperCase()}</p>
        <h2>${tpl.bodyTitle || tpl.subject}</h2>
        <p>${tpl.bodyIntro}</p>
        ${otpHtmlBlock}
        <p class="em-meta">${tpl.footnote}</p>
      </div>
    `,
  };

  state.messages.unshift(newMsg);
  state.activeMessageId = null;
  renderInbox();
  persistState();
  showToast(`New email from ${tpl.fromName}`);
}

function deleteCurrentMessage() {
  if (!state.activeMessageId) return;
  deleteMessageById(state.activeMessageId);
}

function downloadCurrentEml() {
  const msg = state.messages.find((m) => m.id === state.activeMessageId);
  if (!msg) return;
  const raw = buildRawRfc822(msg);
  const blob = new Blob([raw], { type: 'message/rfc822' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${msg.id}.eml`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
  showToast(`Saved ${msg.id}.eml`);
}

// ============================================================================
// Dialogs (Native <dialog closedby="any"> + pointerdown/up outside-rect fallback)
// ============================================================================
let draftOnboardAlias = '';
let draftOnboardDomain = DOMAIN_POOL[0].domain;
let draftCustomDomain = DOMAIN_POOL[0].domain;
let domainPickerFilter = 'all';
let domainPickerMode = 'customize'; // 'customize' | 'onboarding'

function renderCustomDomainTrigger() {
  const item = DOMAIN_POOL.find((d) => d.domain === draftCustomDomain) || DOMAIN_POOL[0];
  const locked = item.tier === 'reserve' && !state.pro.active;
  el.customDomainTriggerDot.className = `dom-opt-dot ${item.tier}`;
  el.customDomainTriggerName.textContent = item.domain;
  if (locked) {
    el.customDomainTriggerMeta.className = 'dom-opt-pro';
    el.customDomainTriggerMeta.textContent = 'PRO';
  } else {
    el.customDomainTriggerMeta.className = 'dom-opt-meta';
    el.customDomainTriggerMeta.textContent = item.style;
  }
}

function renderDomainPickerList() {
  el.domainPickerList.innerHTML = '';

  const showActive = domainPickerFilter === 'all' || domainPickerFilter === 'active';
  const showReserve = domainPickerFilter === 'all' || domainPickerFilter === 'reserve';

  const appendGroup = (title, pillText, pillCls, items, hasDivider) => {
    const head = document.createElement('div');
    head.className = `domain-picker-group-head${hasDivider ? ' has-divider' : ''}`;
    head.innerHTML = `<span>${title}</span><span class="dom-group-pill ${pillCls}">${pillText}</span>`;
    el.domainPickerList.appendChild(head);

    for (const item of items) {
      const selected = item.domain === draftCustomDomain;
      const locked = item.tier === 'reserve' && !state.pro.active;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `domain-picker-item${selected ? ' is-selected' : ''}`;
      btn.setAttribute('role', 'option');
      btn.setAttribute('aria-selected', String(selected));
      btn.innerHTML = `
        <span class="dom-opt-row">
          <span class="dom-opt-dot ${item.tier}" aria-hidden="true"></span>
          <span class="dom-opt-name">${item.domain}</span>
          ${locked ? '<span class="dom-opt-pro">PRO</span>' : `<span class="dom-opt-meta">${item.style}</span>`}
        </span>
        ${
          selected
            ? `<svg class="domain-picker-check" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>`
            : ''
        }
      `;
      btn.addEventListener('click', () => {
        if (locked) {
          el.customizeDialog.close();
          openProDialog(`Unlock ${item.domain} and all 6 private Pro .com domains with Inbofy Pro.`);
          return;
        }
        if (domainPickerMode === 'onboarding') {
          draftOnboardDomain = item.domain;
          el.customizeDialog.close();
          renderOnboardingComposer();
          renderDomainGrid();
          flashOnboardingDomainBtn();
          showToast(`Domain set to @${item.domain}`);
          return;
        }
        draftCustomDomain = item.domain;
        renderCustomDomainTrigger();
        updateCustomPreview();
        showCustomizeStep('main');
      });
      el.domainPickerList.appendChild(btn);
    }
  };

  if (showActive) {
    appendGroup(
      'Free domains',
      '6 free',
      '',
      DOMAIN_POOL.filter((d) => d.tier === 'active'),
      false,
    );
  }
  if (showReserve) {
    appendGroup(
      'Private Pro',
      state.pro.active ? '6 unlocked' : '6 · Pro',
      state.pro.active ? 'unlocked' : 'pro',
      DOMAIN_POOL.filter((d) => d.tier === 'reserve'),
      showActive,
    );
  }
}

function showCustomizeStep(step) {
  const isPicker = step === 'domains';
  el.customizeForm.hidden = isPicker;
  el.customizeDomainView.hidden = !isPicker;
  if (el.domainPickerBackBtn) {
    el.domainPickerBackBtn.hidden = domainPickerMode === 'onboarding';
  }

  if (isPicker) {
    if (document.activeElement && document.activeElement.tagName === 'INPUT') {
      document.activeElement.blur();
    }
    domainPickerFilter = 'all';
    for (const tab of el.domainPickerTabs) {
      const active = tab.dataset.dpFilter === 'all';
      tab.classList.toggle('is-active', active);
      tab.setAttribute('aria-pressed', String(active));
    }
    renderDomainPickerList();
    el.domainPickerList.scrollTop = 0;
  } else {
    const body = el.customizeForm.querySelector('.dialog-body');
    if (body) body.scrollTop = 0;
  }
}

function updateCustomPreview() {
  const alias = sanitizeAliasInput(el.customAliasInput.value) || 'your.name';
  const dom = draftCustomDomain || state.domain;
  el.customPreview.innerHTML = '';
  const localSpan = document.createElement('span');
  localSpan.textContent = alias;
  const domSpan = document.createElement('span');
  domSpan.className = 'addr-domain';
  domSpan.textContent = `@${dom}`;
  el.customPreview.append(localSpan, domSpan);
}

function isCoarsePointer() {
  return Boolean(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
}

function setupVisualViewportSync() {
  const root = document.documentElement;
  let maxObservedHeight = window.innerHeight || 0;
  let wasKeyboardShrunk = false;
  let scrollAnchorY = Math.max(0, window.scrollY || 0);
  let lastRawY = scrollAnchorY;

  const isEditableField = (node) =>
    Boolean(
      node &&
      (node.tagName === 'INPUT' || node.tagName === 'TEXTAREA') &&
      !['checkbox', 'radio', 'button', 'submit', 'reset', 'range', 'color', 'file'].includes(node.type),
    );

  const resetHeaderVisible = () => {
    root.classList.remove('is-header-hidden');
    scrollAnchorY = Math.max(0, window.scrollY || 0);
    lastRawY = scrollAnchorY;
  };

  const handleScroll = () => {
    const y = Math.max(0, window.scrollY || 0);

    if (!root.classList.contains('is-input-focused')) {
      if (root.classList.contains('is-header-hidden')) {
        root.classList.remove('is-header-hidden');
      }
      scrollAnchorY = y;
      lastRawY = y;
      return;
    }

    // Reset anchor whenever scroll direction reverses for instant, responsive thumb detection
    const step = y - lastRawY;
    if ((step > 0 && lastRawY < scrollAnchorY) || (step < 0 && lastRawY > scrollAnchorY)) {
      scrollAnchorY = lastRawY;
    }
    lastRawY = y;

    const delta = y - scrollAnchorY;
    const maxScroll = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);

    if (y <= 8) {
      root.classList.remove('is-header-hidden');
      scrollAnchorY = y;
    } else if (delta > 6) {
      // Pushing page up (scrolling down) -> hide header cleanly out of the way
      root.classList.add('is-header-hidden');
      scrollAnchorY = y;
    } else if (delta < -6 && y < maxScroll - 4) {
      // Pulling page down (scrolling back up) -> slide sticky header back into view
      root.classList.remove('is-header-hidden');
      scrollAnchorY = y;
    }
  };

  const update = () => {
    const vv = window.visualViewport;
    const vh = Math.round(vv ? vv.height : window.innerHeight);
    const vo = Math.round(vv ? vv.offsetTop : 0);
    if (vh > maxObservedHeight) maxObservedHeight = vh;

    root.style.setProperty('--vvh', `${vh}px`);
    root.style.setProperty('--vvo', `${vo}px`);

    const active = document.activeElement;
    const isTextField = isEditableField(active);
    const heightShrank = maxObservedHeight - vh > 120;
    const compactShort = window.innerWidth <= 640 && vh < 520;

    // If Android soft keyboard was dismissed via system back/hide while input kept focus, blur cleanly
    if (wasKeyboardShrunk && !heightShrank && isTextField && isCoarsePointer() && !active.closest('dialog[open]')) {
      active.blur();
      root.classList.remove('is-input-focused', 'is-keyboard-open', 'is-header-hidden');
      wasKeyboardShrunk = false;
      return;
    }
    wasKeyboardShrunk = heightShrank;

    const kbOpen = Boolean(isTextField && (heightShrank || compactShort));
    root.classList.toggle('is-input-focused', isTextField);
    root.classList.toggle('is-keyboard-open', kbOpen);
    if (!isTextField) {
      root.classList.remove('is-header-hidden');
    }

    if (kbOpen && active && active.closest('dialog[open]')) {
      requestAnimationFrame(() => {
        try {
          active.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        } catch {
          // ignore
        }
      });
    }
  };

  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', update);
    window.visualViewport.addEventListener('scroll', update);
  }
  window.addEventListener('resize', update);
  window.addEventListener('scroll', handleScroll, { passive: true });

  document.addEventListener('focusin', (e) => {
    if (isEditableField(e.target)) {
      root.classList.add('is-input-focused');
      const y = Math.max(0, window.scrollY || 0);
      scrollAnchorY = y;
      lastRawY = y;
      // If already scrolled down past top, immediately tuck header away while typing
      if (y > 24 && !e.target.closest('dialog[open]')) {
        root.classList.add('is-header-hidden');
      }
    }
    update();
    setTimeout(update, 90);
  });

  document.addEventListener('focusout', (e) => {
    if (!isEditableField(e.relatedTarget)) {
      root.classList.remove('is-input-focused');
      resetHeaderVisible();
    }
    update();
    setTimeout(update, 120);
  });
  update();
}

function openOnboardingDomainPicker() {
  domainPickerMode = 'onboarding';
  draftCustomDomain = draftOnboardDomain;
  showCustomizeStep('domains');
  el.customizeDialog.showModal();
}

function openCustomizeDialog() {
  domainPickerMode = 'customize';
  draftCustomDomain = state.domain;
  el.customAliasInput.value = state.alias;
  renderCustomDomainTrigger();
  updateCustomPreview();
  showCustomizeStep('main');
  el.customizeDialog.showModal();
  if (!isCoarsePointer()) {
    el.customAliasInput.focus();
  }
}

function openQrDialog() {
  const addr = getCurrentAddress();
  el.qrContainer.innerHTML = renderQrSvg(`mailto:${addr}`, 192);
  el.qrAddressLabel.textContent = addr;
  el.qrDialog.showModal();
}

function openBurnDialog() {
  el.burnTargetAddress.textContent = getCurrentAddress();
  el.burnDialog.showModal();
}

function showProDialogStep(step) {
  el.proPlansView.hidden = step !== 'plans';
  el.proCheckoutView.hidden = step !== 'checkout';
  el.proActiveView.hidden = step !== 'active';

  el.proDialog.classList.toggle('is-compact', step !== 'plans');
  if (el.proBackPlansBtn) {
    el.proBackPlansBtn.hidden = step !== 'checkout';
  }
  if (el.proDialogTitle) {
    el.proDialogTitle.textContent =
      step === 'checkout' ? 'Checkout' : 'Inbofy Pro';
  }
  if (el.proDialogSub) {
    el.proDialogSub.hidden = step === 'checkout';
  }
  if (step === 'checkout') {
    setBkashCheckoutStatus('');
  }
  if (el.proScrollArea) el.proScrollArea.scrollTop = 0;
  if (step === 'plans' && el.plansTrack) {
    el.plansTrack.scrollTo({ left: 0, behavior: 'instant' });
    syncPlansCarouselUi(0, false);
  }
}

// ============================================================================
// Official bKash PGW v1.2.0-beta Checkout Integration
// ============================================================================
const BKASH_JQUERY_URL = 'https://code.jquery.com/jquery-3.7.1.min.js';
const BKASH_CHECKOUT_JS_URL = 'https://scripts.pay.bka.sh/versions/1.2.0-beta/checkout/bKash-checkout.js';
let bkashScriptsPromise = null;
let bkashSdkInitialized = false;
let bkashPaymentBusy = false;
let activeBkashPaymentId = null;

function setBkashCheckoutStatus(message, type = 'error') {
  if (!el.bkashCheckoutStatus) return;
  if (!message) {
    el.bkashCheckoutStatus.hidden = true;
    el.bkashCheckoutStatus.textContent = '';
    el.bkashCheckoutStatus.classList.remove('is-info');
    return;
  }
  el.bkashCheckoutStatus.textContent = message;
  el.bkashCheckoutStatus.classList.toggle('is-info', type === 'info');
  el.bkashCheckoutStatus.hidden = false;
}

function setBkashPayLoading(loading, labelText = '') {
  bkashPaymentBusy = loading;
  if (!el.proBkashPayBtn) return;
  el.proBkashPayBtn.disabled = loading;
  if (el.bkashBtnSpinner) el.bkashBtnSpinner.hidden = !loading;
  if (el.bkashBtnBird) el.bkashBtnBird.hidden = loading;
  if (el.proBkashPayLabel) {
    el.proBkashPayLabel.textContent = loading ? (labelText || 'Connecting to bKash…') : 'Pay now';
  }
}

function loadExternalScript(src) {
  return new Promise((resolve, reject) => {
    const existing = document.querySelector(`script[src="${src}"]`);
    if (existing) {
      if (existing.dataset.loaded === '1') {
        resolve();
        return;
      }
      existing.addEventListener('load', () => resolve(), { once: true });
      existing.addEventListener('error', () => reject(new Error(`Failed to load ${src}`)), { once: true });
      return;
    }
    const s = document.createElement('script');
    s.src = src;
    s.async = false;
    s.addEventListener('load', () => {
      s.dataset.loaded = '1';
      resolve();
    }, { once: true });
    s.addEventListener('error', () => reject(new Error(`Failed to load ${src}`)), { once: true });
    document.head.appendChild(s);
  });
}

async function ensureBkashSdkLoaded() {
  if (window.bKash && typeof window.bKash.init === 'function') return;
  if (!bkashScriptsPromise) {
    bkashScriptsPromise = (async () => {
      if (!window.jQuery) {
        await loadExternalScript(BKASH_JQUERY_URL);
      }
      await loadExternalScript(BKASH_CHECKOUT_JS_URL);
      if (!window.bKash || typeof window.bKash.init !== 'function') {
        throw new Error('bKash checkout library failed to initialize.');
      }
    })().catch((err) => {
      bkashScriptsPromise = null;
      throw err;
    });
  }
  return bkashScriptsPromise;
}

function activateProFromBkash(txData) {
  const nextPro = {
    active: true,
    billing: state.pro.billing,
    paymentMethod: 'bkash',
    trxID: txData?.trxID || '',
  };

  if (!state.accessCode) {
    const chosenAlias = sanitizeAliasInput(el.onboardAliasInput?.value || draftOnboardAlias) || generateRandomAlias();
    createNewAccount({
      alias: chosenAlias,
      domain: draftOnboardDomain,
      pro: nextPro,
      showAccessModal: false,
      silentToast: true,
    });
  } else {
    state.pro = nextPro;
    renderAll();
  }

  setBkashPayLoading(false);
  openProDialog();
  showToast(
    nextPro.trxID
      ? `Inbofy Pro active via bKash (${nextPro.trxID})`
      : 'Inbofy Pro activated via bKash',
  );
}

function initOrUpdateBkashSdk(amountStr) {
  const paymentRequest = { amount: amountStr, intent: 'sale' };

  if (bkashSdkInitialized && typeof window.bKash.reconfigure === 'function') {
    window.bKash.reconfigure({ paymentRequest });
    return;
  }

  window.bKash.init({
    paymentMode: 'checkout',
    paymentRequest,
    createRequest: async () => {
      try {
        const res = await fetch('/api/bkash/create', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            billing: state.pro.billing,
            accessCode: state.accessCode || null,
          }),
        });
        const payload = await res.json().catch(() => ({}));
        if (!res.ok || !payload.ok || !payload.data?.paymentID) {
          const msg = payload.error || 'Could not initialize bKash payment. Please try again.';
          try {
            window.bKash.create().onError();
          } catch {
            // ignore
          }
          setBkashPayLoading(false);
          setBkashCheckoutStatus(msg, 'error');
          return;
        }

        activeBkashPaymentId = payload.data.paymentID;
        // Close native top-layer <dialog> so bKash payment iframe renders completely unobstructed
        if (el.proDialog.open) {
          el.proDialog.close();
        }
        window.bKash.create().onSuccess(payload.data);
      } catch {
        try {
          window.bKash.create().onError();
        } catch {
          // ignore
        }
        setBkashPayLoading(false);
        setBkashCheckoutStatus('Network error while connecting to bKash. Please try again.', 'error');
      }
    },
    executeRequestOnAuthorization: async () => {
      try {
        const res = await fetch('/api/bkash/execute', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            paymentID: activeBkashPaymentId,
            billing: state.pro.billing,
            accessCode: state.accessCode || null,
          }),
        });
        const payload = await res.json().catch(() => ({}));
        if (!res.ok || !payload.ok || !payload.data?.paymentID) {
          const msg = payload.error || 'bKash payment execution failed. No charge was finalized.';
          try {
            window.bKash.execute().onError();
          } catch {
            // ignore
          }
          setBkashPayLoading(false);
          if (!el.proDialog.open) {
            renderProUi();
            showProDialogStep('checkout');
            el.proDialog.showModal();
          }
          setBkashCheckoutStatus(msg, 'error');
          return;
        }

        activeBkashPaymentId = null;
        activateProFromBkash(payload.data);
      } catch {
        try {
          window.bKash.execute().onError();
        } catch {
          // ignore
        }
        setBkashPayLoading(false);
        if (!el.proDialog.open) {
          renderProUi();
          showProDialogStep('checkout');
          el.proDialog.showModal();
        }
        setBkashCheckoutStatus('Could not verify bKash payment. Please retry.', 'error');
      }
    },
    onClose: () => {
      activeBkashPaymentId = null;
      setBkashPayLoading(false);
      if (!state.pro.active && !el.proDialog.open) {
        renderProUi();
        showProDialogStep('checkout');
        el.proDialog.showModal();
        setBkashCheckoutStatus('bKash checkout was closed before payment completed.', 'info');
      }
    },
  });

  bkashSdkInitialized = true;
}

async function startBkashCheckout() {
  if (bkashPaymentBusy) return;
  setBkashCheckoutStatus('');
  setBkashPayLoading(true, 'Connecting to bKash…');

  try {
    await ensureBkashSdkLoaded();
    const amountStr = state.pro.billing === 'monthly' ? '99' : '799';
    initOrUpdateBkashSdk(amountStr);
    if (!el.bkashSdkBtn) {
      throw new Error('bKash trigger unavailable.');
    }
    el.bkashSdkBtn.click();
  } catch (err) {
    setBkashPayLoading(false);
    setBkashCheckoutStatus(err.message || 'Unable to load bKash Checkout right now.', 'error');
  }
}

let plansSettledIndex = 0;
let plansPendingIndex = null;

function getNearestPlanSlideIndex() {
  if (!el.plansTrack) return 0;
  const slides = Array.from(el.plansTrack.children);
  if (!slides.length) return 0;
  const trackRect = el.plansTrack.getBoundingClientRect();
  const trackCenter = trackRect.left + trackRect.width / 2;
  let nearestIdx = 0;
  let minDist = Infinity;
  slides.forEach((slide, idx) => {
    const r = slide.getBoundingClientRect();
    const dist = Math.abs(r.left + r.width / 2 - trackCenter);
    if (dist < minDist) {
      minDist = dist;
      nearestIdx = idx;
    }
  });
  return nearestIdx;
}

function updatePlanMarkers(activeIndex) {
  for (const btn of el.planMarkerBtns) {
    const isActive = Number(btn.dataset.slideIndex) === activeIndex;
    if (isActive) btn.setAttribute('aria-current', 'true');
    else btn.removeAttribute('aria-current');
  }
}

function syncPlansCarouselUi(activeIndex, announce = false) {
  const slideCount = el.plansTrack ? el.plansTrack.children.length : 2;
  updatePlanMarkers(activeIndex);

  if (el.planPrevBtn && el.planNextBtn) {
    const prevWasDisabled = el.planPrevBtn.disabled;
    const nextWasDisabled = el.planNextBtn.disabled;
    const prevDisabled = activeIndex <= 0;
    const nextDisabled = activeIndex >= slideCount - 1;

    if (!prevWasDisabled && prevDisabled && document.activeElement === el.planPrevBtn) {
      el.planNextBtn.focus();
    } else if (!nextWasDisabled && nextDisabled && document.activeElement === el.planNextBtn) {
      el.planPrevBtn.focus();
    }

    el.planPrevBtn.disabled = prevDisabled;
    el.planNextBtn.disabled = nextDisabled;
  }

  if (announce && activeIndex !== plansSettledIndex && el.plansCarouselStatus && el.plansTrack) {
    const slide = el.plansTrack.children[activeIndex];
    const name = slide?.dataset.planName || 'Plan';
    el.plansCarouselStatus.textContent = `${name} plan, slide ${activeIndex + 1} of ${slideCount}`;
  }
  plansSettledIndex = activeIndex;
}

function scrollToPlanSlide(targetIndex) {
  if (!el.plansTrack) return;
  const slides = Array.from(el.plansTrack.children);
  const clamped = Math.max(0, Math.min(slides.length - 1, targetIndex));
  const slide = slides[clamped];
  if (!slide) return;

  plansPendingIndex = clamped;
  updatePlanMarkers(clamped);

  const trackRect = el.plansTrack.getBoundingClientRect();
  const slideRect = slide.getBoundingClientRect();
  const delta = (slideRect.left + slideRect.width / 2) - (trackRect.left + trackRect.width / 2);
  const reducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  el.plansTrack.scrollBy({ left: delta, behavior: reducedMotion ? 'instant' : 'smooth' });
  if (reducedMotion || Math.abs(delta) < 1) {
    plansPendingIndex = null;
    syncPlansCarouselUi(clamped, true);
  }
}

function setupPlansCarousel() {
  if (!el.plansTrack) return;

  let rafId = 0;
  let fallbackTimer = 0;
  const hasScrollEnd = 'onscrollend' in window;

  const onSettle = () => {
    const idx = getNearestPlanSlideIndex();
    plansPendingIndex = null;
    syncPlansCarouselUi(idx, true);
  };

  el.plansTrack.addEventListener(
    'scroll',
    () => {
      if (plansPendingIndex === null && !rafId) {
        rafId = requestAnimationFrame(() => {
          rafId = 0;
          updatePlanMarkers(getNearestPlanSlideIndex());
        });
      }
      if (!hasScrollEnd) {
        clearTimeout(fallbackTimer);
        fallbackTimer = setTimeout(onSettle, 140);
      }
    },
    { passive: true },
  );

  if (hasScrollEnd) {
    el.plansTrack.addEventListener('scrollend', onSettle);
  }

  el.planPrevBtn?.addEventListener('click', () => {
    const base = plansPendingIndex !== null ? plansPendingIndex : getNearestPlanSlideIndex();
    scrollToPlanSlide(base - 1);
  });

  el.planNextBtn?.addEventListener('click', () => {
    const base = plansPendingIndex !== null ? plansPendingIndex : getNearestPlanSlideIndex();
    scrollToPlanSlide(base + 1);
  });

  for (const btn of el.planMarkerBtns) {
    btn.addEventListener('click', () => {
      scrollToPlanSlide(Number(btn.dataset.slideIndex || 0));
    });
  }
}

function openProDialog(customSub = '') {
  renderProUi();
  if (state.pro.active && state.accessCode) {
    const cycleLabel = state.pro.billing === 'yearly' ? 'Yearly plan (৳799/yr)' : 'Monthly plan (৳99/mo)';
    const trxPart = state.pro.trxID ? ` · bKash ${state.pro.trxID}` : ' · bKash';
    el.proDialogSub.textContent = 'Manage your active Inbofy Pro subscription.';
    el.proActiveMeta.textContent = `${cycleLabel}${trxPart} · Linked to ${state.accessCode}`;
    showProDialogStep('active');
  } else {
    el.proDialogSub.textContent =
      customSub || 'Private low-traffic .com domains and 24-hour sticky inboxes.';
    showProDialogStep('plans');
  }
  el.proDialog.showModal();
  if (el.proScrollArea) el.proScrollArea.scrollTop = 0;
  if ((!state.pro.active || !state.accessCode) && el.plansTrack) {
    el.plansTrack.scrollLeft = 0;
    syncPlansCarouselUi(0, false);
  }
}

function setupDialogLightDismissFallback() {
  if ('closedBy' in HTMLDialogElement.prototype) return;

  const isOutside = (e, dialog) => {
    const r = dialog.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };

  for (const dialog of document.querySelectorAll('dialog[closedby="any"]')) {
    let pointerDownOutside = false;
    dialog.addEventListener('pointerdown', (e) => {
      pointerDownOutside = isOutside(e, dialog);
    });
    dialog.addEventListener('pointerup', (e) => {
      if (pointerDownOutside && isOutside(e, dialog)) {
        dialog.close();
      }
      pointerDownOutside = false;
    });
  }
}

// ============================================================================
// Events
// ============================================================================
function wireEvents() {
  el.copyAddressBtn.addEventListener('click', copyActiveAddress);
  el.addressClickCopy.addEventListener('click', copyActiveAddress);

  el.extendTtlBtn.addEventListener('click', () => extendSessionBy(15));

  for (const btn of el.timerBoostBtns) {
    btn.addEventListener('click', () => {
      const mins = Number(btn.dataset.addMins || 15);
      extendSessionBy(mins);
      if (typeof el.timerPopover?.hidePopover === 'function') {
        try {
          el.timerPopover.hidePopover();
        } catch {
          // ignore
        }
      }
    });
  }

  el.timerProBoostBtn.addEventListener('click', () => {
    if (typeof el.timerPopover?.hidePopover === 'function') {
      try {
        el.timerPopover.hidePopover();
      } catch {
        // ignore
      }
    }
    if (!state.pro.active) {
      openProDialog('Keep your temporary inbox alive for 24 hours with Inbofy Pro.');
      return;
    }
    extendSessionBy(24 * 60);
  });

  el.headerPricingBtn.addEventListener('click', () => openProDialog());
  if (el.footerPricingBtn) {
    el.footerPricingBtn.addEventListener('click', () => openProDialog());
  }
  el.openProBtn.addEventListener('click', () => openProDialog());

  el.customizeBtn.addEventListener('click', openCustomizeDialog);
  el.randomBtn.addEventListener('click', () => rotateRandomAddress(false));
  el.qrBtn.addEventListener('click', openQrDialog);
  el.burnBtn.addEventListener('click', openBurnDialog);

  for (const tab of el.filterTabs) {
    tab.addEventListener('click', () => {
      state.inboxFilter = tab.dataset.filter;
      for (const t of el.filterTabs) {
        const active = t === tab;
        t.classList.toggle('is-active', active);
        t.setAttribute('aria-pressed', String(active));
      }
      renderInbox();
    });
  }

  el.inboxSearch.addEventListener('input', () => {
    state.searchQuery = el.inboxSearch.value;
    renderInbox();
  });

  el.refreshBtn.addEventListener('click', () => {
    el.refreshBtn.classList.remove('is-spinning');
    void el.refreshBtn.offsetWidth;
    el.refreshBtn.classList.add('is-spinning');
    renderInbox();
    showToast('Up to date');
  });

  el.simulateBtn.addEventListener('click', simulateIncomingEmail);
  el.emptySimulateBtn.addEventListener('click', simulateIncomingEmail);

  el.clearInboxBtn.addEventListener('click', () => {
    state.messages = [];
    state.activeMessageId = null;
    renderInbox();
    persistState();
    showToast('Inbox cleared');
  });

  el.readerBackBtn.addEventListener('click', closeReader);

  for (const tab of el.readerTabs) {
    tab.addEventListener('click', () => {
      state.readerTab = tab.dataset.view;
      const msg = state.messages.find((m) => m.id === state.activeMessageId);
      if (msg) renderReader(msg);
    });
  }

  el.readerCopyOtpBtn.addEventListener('click', async () => {
    const msg = state.messages.find((m) => m.id === state.activeMessageId);
    if (!msg || !msg.otp) return;
    await copyToClipboard(msg.otp);
    el.readerCopyOtpBtn.textContent = 'Copied';
    showToast(`Code ${formatOtp(msg.otp)} copied`);
    setTimeout(() => {
      el.readerCopyOtpBtn.textContent = 'Copy code';
    }, 1800);
  });

  el.toggleReadBtn.addEventListener('click', () => {
    const msg = state.messages.find((m) => m.id === state.activeMessageId);
    if (!msg) return;
    msg.read = !msg.read;
    persistState();
    if (!msg.read) {
      closeReader();
      showToast('Marked as unread');
    } else {
      renderReader(msg);
    }
  });

  el.downloadEmlBtn.addEventListener('click', downloadCurrentEml);
  el.deleteMsgBtn.addEventListener('click', deleteCurrentMessage);

  for (const btn of el.poolFilterBtns) {
    btn.addEventListener('click', () => {
      state.poolFilter = btn.dataset.poolFilter;
      for (const b of el.poolFilterBtns) {
        const active = b === btn;
        b.classList.toggle('is-active', active);
        b.setAttribute('aria-pressed', String(active));
      }
      renderDomainGrid();
    });
  }

  el.customAliasInput.addEventListener('input', updateCustomPreview);
  el.customDomainTrigger.addEventListener('click', () => showCustomizeStep('domains'));
  el.domainPickerBackBtn.addEventListener('click', () => showCustomizeStep('main'));
  el.domainPickerCloseBtn.addEventListener('click', () => el.customizeDialog.close());

  for (const tab of el.domainPickerTabs) {
    tab.addEventListener('click', () => {
      domainPickerFilter = tab.dataset.dpFilter || 'all';
      for (const t of el.domainPickerTabs) {
        const active = t === tab;
        t.classList.toggle('is-active', active);
        t.setAttribute('aria-pressed', String(active));
      }
      renderDomainPickerList();
      el.domainPickerList.scrollTop = 0;
    });
  }

  for (const chip of el.aliasChips) {
    chip.addEventListener('click', () => {
      el.customAliasInput.value = chip.dataset.alias;
      updateCustomPreview();
    });
  }

  el.customizeDialog.addEventListener('close', () => {
    const choice = el.customizeDialog.returnValue;
    el.customizeDialog.returnValue = '';
    const prevMode = domainPickerMode;
    domainPickerMode = 'customize';
    showCustomizeStep('main');
    if (prevMode === 'onboarding' || choice !== 'apply') return;
    const clean = sanitizeAliasInput(el.customAliasInput.value);
    if (!clean) {
      showToast('Enter a valid username');
      return;
    }
    const chosenDomain = draftCustomDomain;
    const chosenMeta = DOMAIN_POOL.find((d) => d.domain === chosenDomain);
    if (chosenMeta && chosenMeta.tier === 'reserve' && !state.pro.active) {
      openProDialog(`Unlock ${chosenDomain} and all 6 private Pro .com domains with Inbofy Pro.`);
      return;
    }
    const prevAddr = getCurrentAddress();
    state.alias = clean;
    state.domain = chosenDomain;
    const addr = getCurrentAddress();
    rewriteMessagesAddress(prevAddr, addr);
    renderAll();
    showToast(`Address set to ${addr}`);
  });

  el.qrCopyBtn.addEventListener('click', copyActiveAddress);
  el.qrDialog.addEventListener('close', () => {
    el.qrDialog.returnValue = '';
  });

  el.burnDialog.addEventListener('close', () => {
    const choice = el.burnDialog.returnValue;
    el.burnDialog.returnValue = '';
    if (choice === 'confirm') {
      rotateRandomAddress(true);
    }
  });

  // Interactive First-Visit Creator, Writing Hint, Header Key & Restore Dialog Events
  el.onboardAliasWrap?.addEventListener('click', (e) => {
    if (e.target.closest('button')) return;
    el.onboardAliasInput.focus();
  });

  el.onboardAliasInput.addEventListener('focus', syncOnboardingGhostVisibility);
  el.onboardAliasInput.addEventListener('blur', syncOnboardingGhostVisibility);

  el.onboardAliasInput.addEventListener('input', () => {
    draftOnboardAlias = el.onboardAliasInput.value;
    syncOnboardingGhostVisibility();
  });

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) syncOnboardingGhostVisibility();
    else stopOnboardingTypingLoop();
  });

  el.onboardRandomBtn.addEventListener('click', () => {
    draftOnboardAlias = generateRandomAlias();
    el.onboardAliasInput.value = draftOnboardAlias;
    syncOnboardingGhostVisibility();
    el.onboardRandomBtn.classList.remove('is-rolling');
    void el.onboardRandomBtn.offsetWidth;
    el.onboardRandomBtn.classList.add('is-rolling');
  });

  el.onboardDomainBtn.addEventListener('click', openOnboardingDomainPicker);

  el.stageOnboarding.addEventListener('submit', (e) => {
    e.preventDefault();
    const raw = (el.onboardAliasInput.value || '').trim();
    const clean = sanitizeAliasInput(raw);
    if (raw && !clean) {
      el.onboardAliasInput.focus();
      showToast('Use letters, numbers, dots, or hyphens');
      return;
    }
    const chosenAlias = clean || generateRandomAlias();
    draftOnboardAlias = chosenAlias;
    el.onboardAliasInput.blur();
    document.documentElement.classList.remove('is-input-focused', 'is-keyboard-open', 'is-header-hidden');
    createNewAccount({
      alias: chosenAlias,
      domain: draftOnboardDomain,
      showAccessModal: true,
    });
  });

  el.stageRestoreBtn.addEventListener('click', () => openAccessDialog('restore'));

  for (const link of document.querySelectorAll('a[href="#inbox-stage"]')) {
    link.addEventListener('click', (e) => {
      if (!state.accessCode) {
        e.preventDefault();
        window.scrollTo({ top: 0, behavior: 'smooth' });
        el.onboardAliasInput.focus({ preventScroll: true });
      }
    });
  }

  el.headerAccessBtn.addEventListener('click', () => {
    openAccessDialog(state.accessCode ? 'manage' : 'restore');
  });

  el.accessCloseBtn.addEventListener('click', () => el.accessDialog.close());
  el.accessDoneBtn.addEventListener('click', () => el.accessDialog.close());
  el.accessRestoreCloseBtn.addEventListener('click', () => el.accessDialog.close());
  el.accessRestoreCancelBtn.addEventListener('click', () => el.accessDialog.close());
  el.accessGoRestoreBtn.addEventListener('click', () => showAccessDialogStep('restore'));
  el.accessBackBtn.addEventListener('click', () => showAccessDialogStep('manage'));
  el.accessLogoutBtn.addEventListener('click', logoutCurrentAccount);
  el.accessDownloadBtn.addEventListener('click', downloadAccessCodeTxt);

  el.accessCopyBtn.addEventListener('click', async () => {
    if (!state.accessCode) return;
    await copyToClipboard(state.accessCode);
    el.accessCopyLabel.textContent = 'Copied!';
    showToast(`Copied ${state.accessCode}`);
    setTimeout(() => {
      el.accessCopyLabel.textContent = 'Copy code';
    }, 1800);
  });

  el.accessCodeInput.addEventListener('input', () => {
    el.accessRestoreError.hidden = true;
  });

  el.accessRestoreView.addEventListener('submit', (e) => {
    e.preventDefault();
    restoreAccountByCode(el.accessCodeInput.value);
  });

  // Inbofy Pro Subscription Dialog Events
  el.proCloseBtn.addEventListener('click', () => el.proDialog.close());
  el.proViewKeyBtn.addEventListener('click', () => {
    el.proDialog.close();
    openAccessDialog('manage');
  });

  for (const tab of el.billingTabs) {
    tab.addEventListener('click', () => {
      state.pro.billing = tab.dataset.billing;
      renderProUi();
    });
  }

  el.proGoCheckoutBtn.addEventListener('click', () => {
    renderProUi();
    showProDialogStep('checkout');
    // Warm up bKash checkout script in the background for instant Pay button response
    ensureBkashSdkLoaded().catch(() => {});
  });

  el.proBackPlansBtn.addEventListener('click', () => {
    setBkashPayLoading(false);
    showProDialogStep('plans');
  });

  el.proBkashPayBtn.addEventListener('click', startBkashCheckout);

  el.proDowngradeBtn.addEventListener('click', () => {
    state.pro.active = false;
    // If currently on a reserve domain, move gracefully back to active pool
    const currentMeta = DOMAIN_POOL.find((d) => d.domain === state.domain);
    if (currentMeta && currentMeta.tier === 'reserve') {
      const prevAddr = getCurrentAddress();
      state.domain = DOMAIN_POOL[0].domain;
      rewriteMessagesAddress(prevAddr, getCurrentAddress());
    }
    el.proDialog.close();
    renderAll();
    showToast('Switched back to Free plan');
  });

  el.proDialog.addEventListener('close', () => {
    el.proDialog.returnValue = '';
  });

  setupDialogLightDismissFallback();
  setupPlansCarousel();
  setupVisualViewportSync();

  document.addEventListener('keydown', (e) => {
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (document.querySelector('dialog[open]')) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;

    const k = e.key.toLowerCase();
    if (!state.accessCode) return;
    if (k === 'c') copyActiveAddress();
    else if (k === 'r') rotateRandomAddress(false);
    else if (k === 't') simulateIncomingEmail();
    else if (e.key === 'Escape' && state.activeMessageId) closeReader();
  });
}

// ============================================================================
// Bootstrap
// ============================================================================
hydrateState();
wireEvents();
renderAll();
setInterval(renderTtl, 1000);
