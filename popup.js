/**
 * Manaba Custom Assignments - Popup Script
 */

(function () {
    'use strict';

    const assignmentCount = document.getElementById('assignment-count');
    const domainStatus = document.getElementById('domain-status');
    const openOptionsBtn = document.getElementById('open-options');
    const refreshPageBtn = document.getElementById('refresh-page');

    // Load assignment count
    chrome.runtime.sendMessage({ action: 'getAssignments' }, (response) => {
        if (response && response.success) {
            assignmentCount.textContent = response.data.length + ' 件';
        } else {
            assignmentCount.textContent = '取得エラー';
        }
    });

    // Check current tab's domain status
    chrome.tabs.query({ active: true, currentWindow: true }, async (tabs) => {
        const tab = tabs[0];
        if (!tab) {
            updateDomainStatus(false, '不明');
            return;
        }
        if (!tab.url) {
            updateDomainStatus(false, '権限がないためURLを取得できません');
            return;
        }

        try {
            const url = new URL(tab.url);
            const hostname = url.hostname;

            // Check if this domain is registered
            chrome.runtime.sendMessage({ action: 'getRegisteredDomains' }, (response) => {
                if (response && response.success) {
                    const isRegistered = response.data.some(d => hostname.includes(d));
                    if (isRegistered) {
                        updateDomainStatus(true, hostname);
                    } else {
                        updateDomainStatus(false, '未登録のドメイン');
                    }
                }
            });
        } catch (e) {
            updateDomainStatus(false, '無効なURL');
        }
    });

    function updateDomainStatus(isActive, text) {
        const dot = domainStatus.querySelector('.dot');
        const textEl = domainStatus.querySelector('.domain-text');

        if (isActive) {
            domainStatus.className = 'domain-status active';
            dot.className = 'dot active';
            textEl.textContent = '✓ ' + text;
        } else {
            domainStatus.className = 'domain-status inactive';
            dot.className = 'dot inactive';
            textEl.textContent = text;
        }
    }

    // Open options page
    openOptionsBtn.addEventListener('click', () => {
        chrome.runtime.openOptionsPage();
    });

    // Refresh current page
    refreshPageBtn.addEventListener('click', async () => {
        const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
        if (tabs[0]) {
            chrome.tabs.reload(tabs[0].id);
            window.close();
        }
    });

})();
