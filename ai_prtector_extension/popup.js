const protectButton = document.getElementById('protectButton');
const redactSelectionButton = document.getElementById('redactSelectionButton');
const protectAllButton = document.getElementById('protectAllButton');
const toggleMaskButton = document.getElementById('toggleMaskButton');
const removeMaskButton = document.getElementById('removeMaskButton');
const clearMasksButton = document.getElementById('clearMasksButton');
const exportScreenshotButton = document.getElementById('exportScreenshotButton');
const saveSettingsButton = document.getElementById('saveSettingsButton');
const autoProtectInput = document.getElementById('autoProtect');
const imageMaskingInput = document.getElementById('imageMasking');
const customTermsInput = document.getElementById('customTerms');
const status = document.getElementById('status');

function setStatus(message, isError = false) {
  status.textContent = message;
  status.classList.toggle('error', isError);
}

async function getActiveTabId() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab?.id || null;
}

async function sendToActiveTab(action, payload = {}) {
  const tabId = await getActiveTabId();
  if (!tabId) {
    throw new Error('No active tab');
  }

  return chrome.tabs.sendMessage(tabId, { action, ...payload });
}

async function loadSettings() {
  const stored = await chrome.storage.sync.get({ autoProtect: true, imageMaskingEnabled: true, customTerms: [] });
  autoProtectInput.checked = stored.autoProtect !== false;
  imageMaskingInput.checked = stored.imageMaskingEnabled !== false;
  customTermsInput.value = (stored.customTerms || []).join('\n');
}

async function saveCurrentSettings() {
  const settings = {
    autoProtect: autoProtectInput.checked,
    imageMaskingEnabled: imageMaskingInput.checked,
    customTerms: customTermsInput.value.split('\n').map((entry) => entry.trim()).filter(Boolean)
  };

  await chrome.storage.sync.set(settings);
  const tabId = await getActiveTabId();
  if (tabId) {
    await chrome.tabs.sendMessage(tabId, { action: 'setSettings', settings });
  }
  setStatus('Settings saved.');
}

protectButton.addEventListener('click', async () => {
  try {
    const result = await sendToActiveTab('protectCurrentField');
    setStatus(result?.ok ? 'Current prompt protected.' : 'No editable field was found.');
  } catch (error) {
    setStatus('Could not reach the active page.', true);
  }
});

redactSelectionButton.addEventListener('click', async () => {
  try {
    const result = await sendToActiveTab('redactSelection');
    setStatus(result?.ok ? 'Selection protected.' : 'No text was selected.');
  } catch (error) {
    setStatus('Could not reach the active page.', true);
  }
});

protectAllButton.addEventListener('click', async () => {
  try {
    const result = await sendToActiveTab('protectAllPrompts');
    setStatus(result?.protectedCount ? `Protected ${result.protectedCount} prompt field(s).` : 'No prompt fields were updated.');
  } catch (error) {
    setStatus('Could not reach the active page.', true);
  }
});

toggleMaskButton.addEventListener('click', async () => {
  try {
    const result = await sendToActiveTab('toggleImageMaskMode');
    setStatus(result?.imageMaskingEnabled ? 'Image masking enabled. Drag over an image to hide sensitive regions.' : 'Image masking disabled.');
  } catch (error) {
    setStatus('Could not reach the active page.', true);
  }
});

removeMaskButton.addEventListener('click', async () => {
  try {
    const result = await sendToActiveTab('removeLastMask');
    setStatus(result?.removed ? 'Removed the most recent mask.' : 'No masks to remove.');
  } catch (error) {
    setStatus('Could not reach the active page.', true);
  }
});

clearMasksButton.addEventListener('click', async () => {
  try {
    const result = await sendToActiveTab('clearAllMasks');
    setStatus(result?.cleared ? 'All masks were removed.' : 'No masks to clear.');
  } catch (error) {
    setStatus('Could not reach the active page.', true);
  }
});

exportScreenshotButton.addEventListener('click', async () => {
  try {
    const tabId = await getActiveTabId();
    if (!tabId) {
      throw new Error('No active tab');
    }

    const dataUrl = await chrome.tabs.captureVisibleTab(tabId, { format: 'png' });
    await chrome.downloads.download({
      url: dataUrl,
      filename: `ai-protector-masked-${Date.now()}.png`,
      saveAs: false
    });
    setStatus('Masked screenshot exported.');
  } catch (error) {
    setStatus('Could not export the screenshot.', true);
  }
});

saveSettingsButton.addEventListener('click', async () => {
  try {
    await saveCurrentSettings();
  } catch (error) {
    setStatus('Unable to save settings.', true);
  }
});

document.addEventListener('DOMContentLoaded', () => {
  loadSettings().catch(() => {
    setStatus('Unable to load settings.', true);
  });
});
