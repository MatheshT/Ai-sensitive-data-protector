const REDACTION_RULES = [
  {
    regex: /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi,
    replacement: '[REDACTED:EMAIL]'
  },
  {
    regex: /(?<!\w)(?:\+?\d{1,3}[-.\s]?)?(?:\(?\d{2,4}\)?[-.\s]?){2,3}\d{2,4}(?!\w)/g,
    replacement: '[REDACTED:PHONE]'
  },
  {
    regex: /\b\d{3}-\d{2}-\d{4}\b/g,
    replacement: '[REDACTED:SSN]'
  },
  {
    regex: /\b(?:\d[ -]?){12,19}\b/g,
    replacement: '[REDACTED:CARD]'
  },
  {
    regex: /\b(?:sk-[A-Za-z0-9]{8,}|ghp_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z\-_]{20,})\b/g,
    replacement: '[REDACTED:APIKEY]'
  },
  {
    regex: /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g,
    replacement: '[REDACTED:JWT]'
  },
  {
    regex: /(password\s*[:=]\s*)(\S+)/gi,
    replacement: '$1[REDACTED:PASSWORD]'
  }
];

const PROMPT_SELECTORS = [
  'textarea',
  '[role="textbox"]',
  '[contenteditable="true"]',
  '[contenteditable="plaintext-only"]',
  'div[contenteditable="true"]',
  'div[contenteditable="plaintext-only"]',
  'input[type="text"]',
  'input[type="search"]',
  'input:not([type])',
  'div[aria-label*="Prompt"]',
  'div[aria-label*="Message"]',
  'div[aria-label*="Ask"]',
  'div[data-testid*="prompt"]',
  'div[data-testid*="composer"]',
  'div[class*="composer"]',
  'div[class*="prompt"]'
].join(', ');

let isApplyingProtection = false;
let settings = {
  autoProtect: true,
  imageMaskingEnabled: true,
  customTerms: []
};
let activeMask = null;
let maskStylesInjected = false;
let maskElements = [];

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function getCurrentSettings() {
  return {
    autoProtect: settings.autoProtect !== false,
    imageMaskingEnabled: settings.imageMaskingEnabled !== false,
    customTerms: Array.isArray(settings.customTerms) ? settings.customTerms.filter(Boolean) : []
  };
}

function loadSettings() {
  chrome.storage.sync.get({ autoProtect: true, imageMaskingEnabled: true, customTerms: [] }, (items) => {
    settings = {
      autoProtect: items.autoProtect !== false,
      imageMaskingEnabled: items.imageMaskingEnabled !== false,
      customTerms: Array.isArray(items.customTerms) ? items.customTerms.filter(Boolean) : []
    };
  });
}

function saveSettings(nextSettings) {
  settings = {
    ...getCurrentSettings(),
    ...nextSettings,
    customTerms: Array.isArray(nextSettings?.customTerms) ? nextSettings.customTerms.filter(Boolean) : getCurrentSettings().customTerms
  };
  chrome.storage.sync.set(settings);
}

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== 'sync') {
    return;
  }

  if (changes.autoProtect) {
    settings.autoProtect = changes.autoProtect.newValue !== false;
  }
  if (changes.imageMaskingEnabled) {
    settings.imageMaskingEnabled = changes.imageMaskingEnabled.newValue !== false;
  }
  if (changes.customTerms) {
    settings.customTerms = Array.isArray(changes.customTerms.newValue) ? changes.customTerms.newValue.filter(Boolean) : [];
  }
});

loadSettings();

function collectPromptTargets(root = document) {
  const targets = [];
  const seen = new WeakSet();

  const visit = (node) => {
    if (!node || seen.has(node)) {
      return;
    }

    seen.add(node);

    if (node.nodeType === Node.ELEMENT_NODE) {
      const element = node;
      if (element.matches?.(PROMPT_SELECTORS)) {
        targets.push(element);
      }

      if (element.shadowRoot) {
        visit(element.shadowRoot);
      }

      if (element.querySelectorAll) {
        element.querySelectorAll('*').forEach((child) => visit(child));
      }
    } else if (node.nodeType === Node.DOCUMENT_FRAGMENT_NODE) {
      Array.from(node.children || []).forEach((child) => visit(child));
    }
  };

  visit(root);
  return targets;
}

function redactText(text, overrideSettings = null) {
  if (!text) {
    return text;
  }

  const activeSettings = overrideSettings || getCurrentSettings();
  let safeText = text;
  REDACTION_RULES.forEach((rule) => {
    safeText = safeText.replace(rule.regex, rule.replacement);
  });

  if (activeSettings.customTerms?.length) {
    activeSettings.customTerms.forEach((term) => {
      const normalizedTerm = String(term || '').trim();
      if (!normalizedTerm) {
        return;
      }
      safeText = safeText.replace(new RegExp(escapeRegex(normalizedTerm), 'gi'), '[REDACTED:CUSTOM]');
    });
  }

  return safeText;
}

function getFieldValue(target) {
  if (!target) {
    return '';
  }

  if (target.tagName === 'TEXTAREA' || (target.tagName === 'INPUT' && !['button', 'checkbox', 'radio', 'submit', 'reset'].includes(target.type))) {
    return target.value || '';
  }

  if (target.isContentEditable) {
    return target.innerText || target.textContent || '';
  }

  return '';
}

function setFieldValue(target, value) {
  if (!target) {
    return false;
  }

  if (target.tagName === 'TEXTAREA' || (target.tagName === 'INPUT' && !['button', 'checkbox', 'radio', 'submit', 'reset'].includes(target.type))) {
    target.value = value;
    target.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  }

  if (target.isContentEditable) {
    target.textContent = value;
    target.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  }

  return false;
}

function resolveTarget(target) {
  if (!(target instanceof HTMLElement)) {
    return null;
  }

  if (target.matches?.(PROMPT_SELECTORS)) {
    return target;
  }

  const editable = target.closest?.('[contenteditable="true"], [contenteditable="plaintext-only"], [role="textbox"]');
  if (editable) {
    return editable;
  }

  return target.isContentEditable ? target : null;
}

function protectTarget(target) {
  if (!getCurrentSettings().autoProtect) {
    return false;
  }

  const resolvedTarget = resolveTarget(target);
  if (!resolvedTarget || isApplyingProtection) {
    return false;
  }

  const originalValue = getFieldValue(resolvedTarget);
  if (!originalValue) {
    return false;
  }

  const safeValue = redactText(originalValue);
  if (safeValue === originalValue) {
    return false;
  }

  isApplyingProtection = true;
  const ok = setFieldValue(resolvedTarget, safeValue);
  isApplyingProtection = false;
  return ok;
}

function protectAllPromptTargets() {
  return collectPromptTargets().reduce((count, target) => count + (protectTarget(target) ? 1 : 0), 0);
}

function redactSelection() {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0) {
    return false;
  }

  const selectedText = selection.toString();
  if (!selectedText) {
    return false;
  }

  const range = selection.getRangeAt(0);
  const safeText = redactText(selectedText);
  range.deleteContents();
  range.insertNode(document.createTextNode(safeText));
  selection.removeAllRanges();
  return true;
}

function addQuickButton(target) {
  const resolvedTarget = resolveTarget(target);
  if (!resolvedTarget || resolvedTarget.dataset.aiProtectorInjected || !(resolvedTarget instanceof HTMLElement)) {
    return;
  }

  const button = document.createElement('button');
  button.textContent = '🛡';
  button.title = 'Protect this prompt';
  button.className = 'ai-protector-quick-button';
  button.style.cssText = 'margin-left:6px; padding:2px 6px; font-size:12px; cursor:pointer;';
  button.addEventListener('click', (event) => {
    event.preventDefault();
    protectTarget(resolvedTarget);
  });

  resolvedTarget.insertAdjacentElement('afterend', button);
  resolvedTarget.dataset.aiProtectorInjected = 'true';
}

function scanForFields() {
  collectPromptTargets().forEach((target) => addQuickButton(target));
}

function handleSubmitProtection(event) {
  const form = event.target instanceof HTMLFormElement ? event.target : null;
  if (!form) {
    return;
  }

  const candidate = collectPromptTargets(form)[0];
  if (candidate) {
    window.setTimeout(() => protectTarget(candidate), 0);
  }
}

function ensureMaskStyles() {
  if (maskStylesInjected) {
    return;
  }

  const style = document.createElement('style');
  style.textContent = `
    .ai-protector-image-shell { position: relative; display: inline-block; max-width: 100%; }
    .ai-protector-mask {
      position: absolute;
      background: rgba(15, 23, 42, 0.25);
      border: 2px solid rgba(248, 113, 113, 0.95);
      box-sizing: border-box;
      box-shadow: inset 0 0 0 9999px rgba(2, 6, 23, 0.18);
      backdrop-filter: blur(18px) saturate(1.1);
      -webkit-backdrop-filter: blur(18px) saturate(1.1);
      z-index: 2147483647;
      pointer-events: auto;
      cursor: pointer;
      transition: transform 0.15s ease;
    }
    .ai-protector-mask:hover {
      transform: scale(1.01);
    }
    .ai-protector-mask-preview {
      pointer-events: none;
    }
    .ai-protector-mask-badge {
      position: absolute;
      top: 4px;
      left: 4px;
      padding: 2px 6px;
      font-size: 10px;
      font-weight: 700;
      color: #fff;
      background: rgba(239, 68, 68, 0.95);
      border-radius: 999px;
      letter-spacing: 0.04em;
      text-transform: uppercase;
    }
  `;
  document.head.appendChild(style);
  maskStylesInjected = true;
}

function wrapImageForMasking(image) {
  if (!image || !(image instanceof HTMLElement)) {
    return null;
  }

  const parent = image.parentElement;
  if (!parent) {
    return null;
  }

  if (parent.classList.contains('ai-protector-image-shell')) {
    return parent;
  }

  const shell = document.createElement('div');
  shell.className = 'ai-protector-image-shell';
  parent.insertBefore(shell, image);
  shell.appendChild(image);
  return shell;
}

function beginMaskSelection(event) {
  if (!getCurrentSettings().imageMaskingEnabled) {
    return;
  }

  const image = event.target.closest?.('img, canvas');
  if (!(image instanceof HTMLElement)) {
    return;
  }

  if (event.button !== 0) {
    return;
  }

  event.preventDefault();
  event.stopPropagation();

  const rect = image.getBoundingClientRect();
  const shell = wrapImageForMasking(image);
  if (!shell) {
    return;
  }

  ensureMaskStyles();
  activeMask = {
    shell,
    image,
    startX: event.clientX - rect.left,
    startY: event.clientY - rect.top,
    currentX: event.clientX - rect.left,
    currentY: event.clientY - rect.top,
    preview: null
  };

  if (activeMask.preview) {
    activeMask.preview.remove();
  }

  activeMask.preview = document.createElement('div');
  activeMask.preview.className = 'ai-protector-mask ai-protector-mask-preview';
  activeMask.preview.style.left = `${Math.min(activeMask.startX, activeMask.currentX)}px`;
  activeMask.preview.style.top = `${Math.min(activeMask.startY, activeMask.currentY)}px`;
  activeMask.preview.style.width = `${Math.abs(activeMask.currentX - activeMask.startX)}px`;
  activeMask.preview.style.height = `${Math.abs(activeMask.currentY - activeMask.startY)}px`;
  shell.appendChild(activeMask.preview);
}

function updateMaskSelection(event) {
  if (!activeMask) {
    return;
  }

  const rect = activeMask.image.getBoundingClientRect();
  const currentX = event.clientX - rect.left;
  const currentY = event.clientY - rect.top;
  activeMask.currentX = currentX;
  activeMask.currentY = currentY;

  if (!activeMask.preview) {
    return;
  }

  activeMask.preview.style.left = `${Math.min(activeMask.startX, currentX)}px`;
  activeMask.preview.style.top = `${Math.min(activeMask.startY, currentY)}px`;
  activeMask.preview.style.width = `${Math.abs(currentX - activeMask.startX)}px`;
  activeMask.preview.style.height = `${Math.abs(currentY - activeMask.startY)}px`;
}

function finalizeMaskSelection() {
  if (!activeMask || !activeMask.preview) {
    return;
  }

  const width = parseFloat(activeMask.preview.style.width) || 0;
  const height = parseFloat(activeMask.preview.style.height) || 0;
  if (width < 8 || height < 8) {
    activeMask.preview.remove();
    activeMask = null;
    return;
  }

  const badge = document.createElement('div');
  badge.className = 'ai-protector-mask-badge';
  badge.textContent = 'Masked';
  activeMask.preview.appendChild(badge);
  activeMask.preview.setAttribute('data-ai-protector-masked', 'true');
  activeMask.preview.addEventListener('click', (event) => {
    event.stopPropagation();
    activeMask.preview.remove();
    maskElements = maskElements.filter((mask) => mask !== activeMask.preview);
  });
  activeMask.preview.setAttribute('data-ai-protector-mask-id', `${maskElements.length + 1}`);
  maskElements.push(activeMask.preview);
  activeMask = null;
}

function removeLastMask() {
  const lastMask = maskElements.pop();
  if (lastMask) {
    lastMask.remove();
    return true;
  }
  return false;
}

function clearAllMasks() {
  maskElements.forEach((mask) => mask.remove());
  maskElements = [];
  return true;
}

function cancelMaskSelection() {
  if (activeMask?.preview) {
    activeMask.preview.remove();
  }
  activeMask = null;
}

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === 'protectCurrentField') {
    const ok = protectTarget(document.activeElement);
    sendResponse({ ok, protectedCount: ok ? 1 : 0 });
    return true;
  }

  if (request.action === 'redactSelection') {
    const ok = redactSelection();
    sendResponse({ ok });
    return true;
  }

  if (request.action === 'toggleImageMaskMode') {
    const nextValue = !getCurrentSettings().imageMaskingEnabled;
    saveSettings({ imageMaskingEnabled: nextValue });
    sendResponse({ ok: true, imageMaskingEnabled: nextValue });
    return true;
  }

  if (request.action === 'setSettings') {
    saveSettings(request.settings || {});
    sendResponse({ ok: true, settings: getCurrentSettings() });
    return true;
  }

  if (request.action === 'getSettings') {
    sendResponse({ ok: true, settings: getCurrentSettings() });
    return true;
  }

  if (request.action === 'protectAllPrompts') {
    const protectedCount = protectAllPromptTargets();
    sendResponse({ ok: true, protectedCount });
    return true;
  }

  if (request.action === 'removeLastMask') {
    const removed = removeLastMask();
    sendResponse({ ok: true, removed });
    return true;
  }

  if (request.action === 'clearAllMasks') {
    const cleared = clearAllMasks();
    sendResponse({ ok: true, cleared });
    return true;
  }

  return true;
});

window.addEventListener('load', scanForFields);
window.addEventListener('DOMContentLoaded', scanForFields);
const observer = new MutationObserver(() => {
  scanForFields();
});
observer.observe(document.body || document.documentElement, { childList: true, subtree: true });
document.addEventListener('focusin', (event) => {
  const target = resolveTarget(event.target);
  if (target) {
    addQuickButton(target);
    window.setTimeout(() => protectTarget(target), 0);
  }
});
document.addEventListener('input', (event) => {
  const target = resolveTarget(event.target);
  if (target) {
    window.setTimeout(() => protectTarget(target), 0);
  }
}, true);
document.addEventListener('beforeinput', (event) => {
  const target = resolveTarget(event.target);
  if (target) {
    window.setTimeout(() => protectTarget(target), 0);
  }
}, true);
document.addEventListener('paste', (event) => {
  const target = resolveTarget(event.target);
  if (target) {
    window.setTimeout(() => protectTarget(target), 0);
  }
}, true);
document.addEventListener('keydown', (event) => {
  const target = resolveTarget(event.target);
  if (target && event.key === 'Enter' && !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey) {
    window.setTimeout(() => protectTarget(target), 0);
  }
}, true);
document.addEventListener('submit', handleSubmitProtection, true);
document.addEventListener('click', (event) => {
  const target = event.target;
  if (target instanceof HTMLElement && target.closest('form')) {
    const prompt = collectPromptTargets(target.closest('form'))[0];
    if (prompt) {
      window.setTimeout(() => protectTarget(prompt), 0);
    }
  }
}, true);
document.addEventListener('mousedown', (event) => {
  beginMaskSelection(event);
}, true);
document.addEventListener('mousemove', (event) => {
  updateMaskSelection(event);
}, true);
document.addEventListener('mouseup', () => {
  finalizeMaskSelection();
}, true);
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    cancelMaskSelection();
  }
}, true);
