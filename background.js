/**
 * Manaba Custom Assignments - Background Service Worker
 * 
 * Responsibilities:
 * - Manage chrome.storage.sync for custom assignments
 * - Handle permission requests for domains
 * - Inject content scripts dynamically
 */

let debugEnabled = false;

function log(...args) {
  if (debugEnabled) {
    console.log('[MCA Background]', ...args);
  }
}

chrome.storage.sync.get('debugMode', (result) => {
  debugEnabled = !!result.debugMode;
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'sync' && Object.prototype.hasOwnProperty.call(changes, 'debugMode')) {
    debugEnabled = !!changes.debugMode.newValue;
  }
});

// ============================================================================
// Storage Operations
// ============================================================================

/**
 * Get all custom assignments from storage
 * @returns {Promise<Array>} Array of custom assignments
 */
async function getAssignments() {
  try {
    const result = await chrome.storage.sync.get('customAssignments');
    return result.customAssignments || [];
  } catch (error) {
    log('Error getting assignments:', error);
    return [];
  }
}

/**
 * Save all custom assignments to storage
 * @param {Array} assignments - Array of custom assignments
 */
async function saveAssignments(assignments) {
  try {
    await chrome.storage.sync.set({ customAssignments: assignments });
    log('Saved assignments:', assignments.length);
  } catch (error) {
    log('Error saving assignments:', error);
    throw error;
  }
}

/**
 * Add a new custom assignment
 * @param {Object} assignment - Assignment data (type, title, dueAt, courseKey, courseName)
 * @returns {Promise<Object>} The created assignment with generated fields
 */
async function addAssignment(assignment) {
  log('addAssignment received:', assignment);
  log('addAssignment courseName:', assignment.courseName);

  const now = new Date().toISOString();
  const newAssignment = {
    id: crypto.randomUUID(),
    type: assignment.type,
    title: assignment.title,
    dueAt: assignment.dueAt,

    courseKey: assignment.courseKey || null,
    courseName: assignment.courseName || null,
    createdAt: now,
    updatedAt: now
  };

  const assignments = await getAssignments();
  assignments.push(newAssignment);
  await saveAssignments(assignments);

  log('Added assignment with courseName:', newAssignment.courseName);
  return newAssignment;
}

/**
 * Delete a custom assignment by ID
 * @param {string} id - Assignment ID
 * @returns {Promise<boolean>} Success status
 */
async function deleteAssignment(id) {
  const assignments = await getAssignments();
  const filtered = assignments.filter(a => a.id !== id);

  if (filtered.length === assignments.length) {
    log('Assignment not found:', id);
    return false;
  }

  await saveAssignments(filtered);
  log('Deleted assignment:', id);
  return true;
}

/**
 * Update a custom assignment
 * @param {string} id - Assignment ID
 * @param {Object} updates - Fields to update
 * @returns {Promise<Object|null>} Updated assignment or null if not found
 */
async function updateAssignment(id, updates) {
  const assignments = await getAssignments();
  const index = assignments.findIndex(a => a.id === id);

  if (index === -1) {
    log('Assignment not found for update:', id);
    return null;
  }

  assignments[index] = {
    ...assignments[index],
    ...updates,
    id: assignments[index].id, // Prevent ID change
    createdAt: assignments[index].createdAt, // Prevent createdAt change
    updatedAt: new Date().toISOString()
  };

  await saveAssignments(assignments);
  log('Updated assignment:', assignments[index]);
  return assignments[index];
}

// ============================================================================
// Domain/Permission Management
// ============================================================================

/**
 * Get registered domains from storage
 * @returns {Promise<Array>} Array of domain patterns
 */
async function getRegisteredDomains() {
  try {
    const result = await chrome.storage.sync.get('registeredDomains');
    return result.registeredDomains || [];
  } catch (error) {
    log('Error getting domains:', error);
    return [];
  }
}

/**
 * Save registered domains to storage
 * @param {Array} domains - Array of domain patterns
 */
async function saveRegisteredDomains(domains) {
  try {
    await chrome.storage.sync.set({ registeredDomains: domains });
    log('Saved domains:', domains);
  } catch (error) {
    log('Error saving domains:', error);
    throw error;
  }
}

/**
 * Check if a URL matches any registered domain
 * @param {string} url - URL to check
 * @returns {Promise<boolean>}
 */
async function isRegisteredDomain(url) {
  const domains = await getRegisteredDomains();
  try {
    const urlObj = new URL(url);
    return domains.some(domain => {
      // Simple matching: check if the hostname contains the domain pattern
      return urlObj.hostname.includes(domain) || urlObj.origin.includes(domain);
    });
  } catch (error) {
    return false;
  }
}

// ============================================================================
// Content Script Injection
// ============================================================================

/**
 * Inject content script into a tab
 * @param {number} tabId - Tab ID
 */
async function injectContentScript(tabId) {
  try {
    // First, inject the fetch hook as early as possible
    // This needs to run before other extensions like manaba-plus
    try {
      await chrome.scripting.executeScript({
        target: { tabId },
        files: ['fetchHook.js'],
        world: 'MAIN' // Inject into page context, not isolated world
      });
      log('Injected fetch hook into page context in tab:', tabId);
    } catch (hookError) {
      log('Error injecting fetch hook:', hookError);
    }

    // Check if content script already injected
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => window.__manabaCustomAssignmentsInjected
    });

    if (results[0]?.result) {
      log('Content script already injected in tab:', tabId);
      return;
    }

    // Inject CSS
    await chrome.scripting.insertCSS({
      target: { tabId },
      files: ['styles.css']
    });

    // Inject content script
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ['content.js']
    });

    log('Injected content script into tab:', tabId);
  } catch (error) {
    log('Error injecting content script:', error);
  }
}

// ============================================================================
// Message Handling
// ============================================================================

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  log('Received message:', message.action);

  (async () => {
    try {
      switch (message.action) {
        case 'getAssignments':
          const assignments = await getAssignments();
          sendResponse({ success: true, data: assignments });
          break;

        case 'addAssignment':
          const newAssignment = await addAssignment(message.data);
          sendResponse({ success: true, data: newAssignment });
          break;

        case 'deleteAssignment':
          const deleted = await deleteAssignment(message.id);
          sendResponse({ success: deleted });
          break;

        case 'updateAssignment':
          const updated = await updateAssignment(message.id, message.data);
          sendResponse({ success: !!updated, data: updated });
          break;

        case 'getRegisteredDomains':
          const domains = await getRegisteredDomains();
          sendResponse({ success: true, data: domains });
          break;

        case 'addDomain':
          const currentDomains = await getRegisteredDomains();
          if (!currentDomains.includes(message.domain)) {
            currentDomains.push(message.domain);
            await saveRegisteredDomains(currentDomains);
          }
          sendResponse({ success: true, data: currentDomains });
          break;

        case 'removeDomain':
          const existingDomains = await getRegisteredDomains();
          const filteredDomains = existingDomains.filter(d => d !== message.domain);
          await saveRegisteredDomains(filteredDomains);
          sendResponse({ success: true, data: filteredDomains });
          break;

        default:
          sendResponse({ success: false, error: 'Unknown action' });
      }
    } catch (error) {
      log('Error handling message:', error);
      sendResponse({ success: false, error: error.message });
    }
  })();

  return true; // Keep the message channel open for async response
});

// ============================================================================
// Tab Navigation Handling
// ============================================================================

chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  if (!tab.url) return;

  // Check if this URL matches a registered domain
  if (await isRegisteredDomain(tab.url)) {
    try {
      const url = new URL(tab.url);
      const origin = `${url.origin}/*`;

      const hasPermission = await chrome.permissions.contains({
        origins: [origin]
      });

      if (!hasPermission) {
        log('No permission for:', origin);
        return;
      }

      // Inject fetch hook early when page starts loading
      if (changeInfo.status === 'loading') {
        try {
          await chrome.scripting.executeScript({
            target: { tabId },
            files: ['fetchHook.js'],
            world: 'MAIN' // Inject into page context
          });
          log('Injected fetch hook early in tab:', tabId);
        } catch (hookError) {
          // May fail if page not ready yet, that's OK
          log('Early fetch hook injection failed (will retry):', hookError.message);
        }
      }

      // Inject full content script when page is complete
      if (changeInfo.status === 'complete') {
        await injectContentScript(tabId);
      }
    } catch (error) {
      log('Error checking permission:', error);
    }
  }
});

// ============================================================================
// Installation Handler
// ============================================================================

chrome.runtime.onInstalled.addListener((details) => {
  log('Extension installed/updated:', details.reason);

  if (details.reason === 'install') {
    // Open options page on first install
    chrome.runtime.openOptionsPage();
  }
});

log('Background service worker initialized');
