/**
 * Manaba Custom Assignments - Options Page Script
 */

(function () {
    'use strict';

    // DOM Elements
    const domainInput = document.getElementById('domain-input');
    const addDomainBtn = document.getElementById('add-domain-btn');
    const domainList = document.getElementById('domain-list');
    const statusEl = document.getElementById('status');
    const debugModeCheckbox = document.getElementById('debug-mode');
    const assignmentCount = document.getElementById('assignment-count');

    // ============================================================================
    // Status Messages
    // ============================================================================

    function showStatus(message, isError = false) {
        statusEl.textContent = message;
        statusEl.className = 'status ' + (isError ? 'error' : 'success');
        setTimeout(() => {
            statusEl.className = 'status';
        }, 3000);
    }

    // ============================================================================
    // Domain Management
    // ============================================================================

    async function loadDomains() {
        const response = await sendMessage({ action: 'getRegisteredDomains' });
        if (response && response.success) {
            renderDomainList(response.data);
        }
    }

    function renderDomainList(domains) {
        if (domains.length === 0) {
            domainList.innerHTML = '<li class="empty-message">ドメインが登録されていません</li>';
            return;
        }

        domainList.innerHTML = domains.map(domain => `
      <li class="domain-item">
        <span class="domain-name">${escapeHtml(domain)}</span>
        <button class="btn-danger" data-domain="${escapeHtml(domain)}">削除</button>
      </li>
    `).join('');

        // Add delete handlers
        domainList.querySelectorAll('.btn-danger').forEach(btn => {
            btn.addEventListener('click', () => removeDomain(btn.dataset.domain));
        });
    }

    async function addDomain() {
        const domain = domainInput.value.trim().toLowerCase();

        if (!domain) {
            showStatus('ドメインを入力してください', true);
            return;
        }

        // Basic validation
        if (!/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(domain)) {
            showStatus('有効なドメイン形式を入力してください（例: manaba.example.ac.jp）', true);
            return;
        }

        // Request permission for this domain
        const origin = `https://${domain}/*`;

        try {
            const granted = await new Promise((resolve) => {
                chrome.permissions.request({ origins: [origin] }, resolve);
            });

            if (!granted) {
                showStatus('権限が許可されませんでした', true);
                return;
            }

            // Also request HTTP version
            try {
                await new Promise((resolve) => {
                    chrome.permissions.request({ origins: [`http://${domain}/*`] }, resolve);
                });
            } catch (e) {
                // HTTP permission is optional
            }

            // Save domain
            const response = await sendMessage({ action: 'addDomain', domain });
            if (response && response.success) {
                showStatus(`${domain} を追加しました`);
                domainInput.value = '';
                loadDomains();
            } else {
                showStatus('ドメインの追加に失敗しました', true);
            }
        } catch (error) {
            showStatus('エラーが発生しました: ' + error.message, true);
        }
    }

    async function removeDomain(domain) {
        if (!confirm(`${domain} を削除しますか？`)) {
            return;
        }

        const response = await sendMessage({ action: 'removeDomain', domain });
        if (response && response.success) {
            showStatus(`${domain} を削除しました`);
            loadDomains();

            // Also revoke permission
            try {
                await chrome.permissions.remove({
                    origins: [`https://${domain}/*`, `http://${domain}/*`]
                });
            } catch (e) {
                // Permission removal is optional
            }
        } else {
            showStatus('削除に失敗しました', true);
        }
    }

    // ============================================================================
    // Debug Mode
    // ============================================================================

    async function loadDebugMode() {
        const result = await chrome.storage.sync.get('debugMode');
        debugModeCheckbox.checked = result.debugMode || false;
    }

    async function saveDebugMode() {
        await chrome.storage.sync.set({ debugMode: debugModeCheckbox.checked });
        showStatus(`デバッグモードを${debugModeCheckbox.checked ? '有効' : '無効'}にしました`);
    }

    // ============================================================================
    // Assignment Count
    // ============================================================================

    async function loadAssignmentCount() {
        const response = await sendMessage({ action: 'getAssignments' });
        if (response && response.success) {
            assignmentCount.textContent = response.data.length + ' 件';
        } else {
            assignmentCount.textContent = '取得できませんでした';
        }
    }


    // ============================================================================
    // Utilities
    // ============================================================================

    function sendMessage(message) {
        return new Promise(resolve => {
            chrome.runtime.sendMessage(message, resolve);
        });
    }

    function escapeHtml(text) {
        const div = document.createElement('div');
        div.textContent = text;
        return div.innerHTML;
    }

    // ============================================================================
    // Event Listeners
    // ============================================================================

    addDomainBtn.addEventListener('click', addDomain);
    domainInput.addEventListener('keypress', (e) => {
        if (e.key === 'Enter') addDomain();
    });

    debugModeCheckbox.addEventListener('change', saveDebugMode);

    // ============================================================================
    // Initialization
    // ============================================================================

    loadDomains();
    loadDebugMode();
    loadAssignmentCount();

})();
