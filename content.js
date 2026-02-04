/**
 * Manaba Custom Assignments - Content Script
 * 
 * Responsibilities:
 * - Detect assignment list pages on manaba
 * - Inject custom assignments into the list
 * - Provide UI for adding/deleting custom assignments
 * - Use MutationObserver for SPA-like behavior
 */

(function () {
    'use strict';

    // Prevent double injection
    if (window.__manabaCustomAssignmentsInjected) {
        return;
    }
    window.__manabaCustomAssignmentsInjected = true;

    let debugEnabled = false;

    function log(...args) {
        if (debugEnabled) {
            console.log('[MCA Content]', ...args);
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

    log('Content script loaded');

    // Flag to prevent MutationObserver from triggering during our own DOM modifications
    let isInjecting = false;

    // ============================================================================
    // Course Key Detection
    // ============================================================================

    /**
     * Extract course key from current page URL or DOM
     * @returns {string|null} Course key or null if not on a course page
     */
    function detectCourseKey(options = {}) {
        const allowDomFallback = options.allowDomFallback !== false;
        const url = window.location.href;

        // Pattern 1: /course_XXXXXXX or /course/XXXXXXX
        const courseMatch = url.match(/\/course[_\/](\d+)/);
        if (courseMatch) {
            log('Detected course key from URL:', courseMatch[1]);
            return courseMatch[1];
        }

        // Pattern 2: course_id parameter
        const urlParams = new URLSearchParams(window.location.search);
        const courseId = urlParams.get('course_id') || urlParams.get('courseid');
        if (courseId) {
            log('Detected course key from params:', courseId);
            return courseId;
        }

        if (!allowDomFallback) {
            log('DOM fallback disabled for course key detection');
            return null;
        }

        // Pattern 3: Try to find course info in DOM (fallback only)
        const courseLink = document.querySelector('a[href*="course_"]');
        if (courseLink) {
            const linkMatch = courseLink.href.match(/course[_\/](\d+)/);
            if (linkMatch) {
                log('Detected course key from DOM:', linkMatch[1]);
                return linkMatch[1];
            }
        }

        log('Could not detect course key');
        return null;
    }

    // ============================================================================
    // Assignment List Detection
    // ============================================================================

    /**
     * Determine page context (global list vs course page)
     * @returns {{type: 'global'|'course'|'unknown', courseKey?: string}}
     */
    function getPageContext() {
        const url = window.location.href;
        const isGlobalList = /home_(course|library|report|test|quiz|survey|query)/i.test(url);
        if (isGlobalList) {
            return { type: 'global' };
        }

        const courseKey = detectCourseKey({ allowDomFallback: false });
        if (courseKey) {
            return { type: 'course', courseKey };
        }

        return { type: 'unknown' };
    }

    /**
     * Get the header row for a table (prefers title row or row with th)
     * @param {HTMLTableElement} table
     * @returns {HTMLTableRowElement|null}
     */
    function getHeaderRow(table) {
        const titleRow = table.querySelector('tr.title');
        if (titleRow) {
            return titleRow;
        }

        const rows = table.querySelectorAll('tr');
        for (const row of rows) {
            if (row.querySelector('th')) {
                return row;
            }
        }

        return rows[0] || null;
    }

    /**
     * Get header labels from a header row
     * @param {HTMLTableRowElement|null} headerRow
     * @returns {string[]} Header labels
     */
    function getHeaderLabels(headerRow) {
        if (!headerRow) return [];
        const cells = headerRow.querySelectorAll('th, td');
        return Array.from(cells)
            .map(cell => cell.textContent.replace(/\s+/g, ' ').trim())
            .filter(Boolean);
    }

    /**
     * Check if the table header looks like an assignment list
     * @param {string[]} headerLabels
     * @returns {boolean}
     */
    function isLikelyAssignmentTable(headerLabels) {
        if (!headerLabels || headerLabels.length === 0) {
            return false;
        }

        const headerText = headerLabels.join(' ');
        const negativeKeywords = ['ニュース', 'お知らせ', '掲示板', '成績', '評価', '得点', '点数', '出席', '出欠'];
        if (negativeKeywords.some(keyword => headerText.includes(keyword))) {
            return false;
        }

        const hasTitle = headerLabels.some(label => label.includes('タイトル') || label.includes('課題') || label.includes('課題名'));
        const hasType = headerLabels.some(label => label.includes('タイプ') || label.includes('種別'));
        const hasDeadline = headerLabels.some(label =>
            label.includes('受付') ||
            label.includes('提出') ||
            label.includes('期限') ||
            label.includes('締切') ||
            label.includes('締め切り')
        );
        const hasStatus = headerLabels.some(label => label.includes('提出状況') || label.includes('状態') || label.includes('状況'));

        return hasTitle && (hasType || hasDeadline || hasStatus);
    }

    /**
     * Find the assignment list container on the page
     * @returns {Object|null} { container, rows, type, headerRow } or null
     */
    function findAssignmentList() {
        // Try to find tables that look like assignment lists
        const tables = document.querySelectorAll('table');
        log('Found', tables.length, 'tables on page');

        for (const table of tables) {
            // Look for tables with multiple rows containing td elements
            const allRows = table.querySelectorAll('tr');
            const dataRows = Array.from(allRows).filter(row => {
                // Skip our own injected rows
                if (row.classList.contains('mca-custom-assignment')) return false;
                // Must have td cells (not just th)
                const cells = row.querySelectorAll('td');
                return cells.length >= 3; // At least 3 columns to be an assignment list
            });

            log('Table has', dataRows.length, 'data rows');

            if (dataRows.length > 0) {
                const headerRow = getHeaderRow(table);
                const headerLabels = getHeaderLabels(headerRow);
                const isAssignmentTable = isLikelyAssignmentTable(headerLabels);

                if (isAssignmentTable) {
                    log('Found assignment table with', dataRows.length, 'rows');
                    return {
                        container: table,
                        rows: dataRows,
                        type: 'table',
                        headerRow
                    };
                }
            }
        }

        log('No assignment list found');
        return null;
    }

    // ============================================================================
    // Style and Structure Extraction
    // ============================================================================

    /**
     * Extract structure information from an existing row element
     * @param {Element} row - Existing row element
     * @param {Element} headerRow - Header row element (optional)
     * @returns {Object} Extracted style and structure information
     */
    function extractRowStructure(row, headerRow) {
        if (!row) {
            return { rowClass: '', cells: [], columnCount: 5 };
        }

        const rowClass = row.className || '';
        const cells = row.querySelectorAll('td');
        const cellInfo = Array.from(cells).map(cell => ({
            className: cell.className || '',
            style: cell.getAttribute('style') || ''
        }));

        // Detect column structure from header if available
        let columnHeaders = [];
        if (headerRow) {
            const headerCells = headerRow.querySelectorAll('th, td');
            columnHeaders = Array.from(headerCells).map(cell => cell.textContent.trim());
        }

        log('Row structure:', cellInfo.length, 'cells, headers:', columnHeaders);

        return {
            rowClass,
            cells: cellInfo,
            columnCount: cells.length,
            columnHeaders
        };
    }

    /**
     * Determine column role from header label
     * @param {string} headerLabel
     * @returns {string|null}
     */
    function getColumnRole(headerLabel) {
        if (!headerLabel) return null;
        const label = headerLabel.replace(/\s+/g, '');

        if (label.includes('タイプ') || label.includes('種別')) return 'type';
        if (label.includes('タイトル') || label.includes('課題')) return 'title';
        if (label.includes('コース')) return 'course';
        if (label.includes('受付開始') || label.includes('開始日時') || label.includes('開始')) return 'start';
        if (label.includes('受付終了') || label.includes('提出期限') || label.includes('期限') || label.includes('締切') || label.includes('締め切り')) return 'deadline';
        if (label.includes('状態') || label.includes('提出状況') || label.includes('状況') || label.includes('ステータス')) return 'status';
        if (label.includes('操作') || label.includes('削除')) return 'actions';

        return null;
    }

    // ============================================================================
    // Custom Assignment Rendering
    // ============================================================================

    /**
     * Format date for display
     * @param {string} isoDate - ISO date string
     * @returns {string} Formatted date
     */
    function formatDate(isoDate) {
        try {
            const date = new Date(isoDate);
            const now = new Date();
            const diffMs = date - now;
            const diffDays = Math.ceil(diffMs / (1000 * 60 * 60 * 24));

            const formatted = date.toLocaleDateString('ja-JP', {
                year: 'numeric',
                month: '2-digit',
                day: '2-digit',
                hour: '2-digit',
                minute: '2-digit'
            }).replace(/\//g, '-');

            if (diffDays < 0) {
                return `${formatted}`;
            } else if (diffDays === 0) {
                return `${formatted}`;
            } else if (diffDays === 1) {
                return `${formatted}`;
            }

            return formatted;
        } catch {
            return isoDate;
        }
    }

    /**
     * Create a custom assignment row element that matches existing table structure
     * @param {Object} assignment - Assignment data
     * @param {Object} structure - Structure information from existing rows
     * @returns {Element} Row element
     */
    function createAssignmentRow(assignment, structure) {
        const row = document.createElement('tr');

        // Apply classes from existing rows
        if (structure.rowClass) {
            row.className = structure.rowClass;
        }

        // Add custom identifier
        row.dataset.customAssignmentId = assignment.id;
        row.classList.add('mca-custom-assignment');

        // Create cells to match the column count of existing rows
        const columnCount = structure.columnCount || 5;
        log('Creating row with', columnCount, 'columns');

        for (let i = 0; i < columnCount; i++) {
            const cell = document.createElement('td');
            const headerLabel = structure.columnHeaders && structure.columnHeaders[i] ? structure.columnHeaders[i] : '';
            const role = getColumnRole(headerLabel);

            // Apply class from corresponding cell if available
            if (structure.cells[i]) {
                if (structure.cells[i].className) {
                    cell.className = structure.cells[i].className;
                }
            }

            // Fill cell content based on header role when available
            if (role) {
                switch (role) {
                    case 'type':
                        cell.textContent = assignment.type;
                        break;
                    case 'title':
                        cell.innerHTML = `<span class="mca-custom-badge">自分用</span> <a href="#" class="mca-assignment-title" data-assignment-id="${assignment.id}">${escapeHtml(assignment.title)}</a>`;
                        break;
                    case 'course':
                        log('Assignment course data - courseName:', assignment.courseName);
                        if (assignment.courseKey) {
                            const courseLabel = assignment.courseName || 'コース';
                            const courseUrl = buildCourseUrl(assignment.courseKey);
                            cell.innerHTML = `<a href="${courseUrl}">${escapeHtml(courseLabel)}</a>`;
                        } else {
                            cell.textContent = assignment.courseName || '-';
                        }
                        cell.style.color = '#666';
                        cell.style.fontSize = '0.9em';
                        break;
                    case 'start':
                        cell.textContent = '—';
                        cell.style.color = '#999';
                        break;
                    case 'deadline':
                        cell.textContent = formatDate(assignment.dueAt);
                        break;
                    case 'actions':
                        cell.innerHTML = `<button class="mca-delete-btn" data-id="${assignment.id}" title="削除">×</button>`;
                        break;
                    case 'status':
                    default:
                        cell.textContent = '';
                        break;
                }
            } else if (!structure.columnHeaders || structure.columnHeaders.length === 0) {
                // Fallback to position-based mapping when header info is unavailable
                // Typical manaba structure: タイプ | タイトル | コース | 受付開始日時 | 受付終了日時 | (操作など)
                switch (i) {
                    case 0: // タイプ
                        cell.textContent = assignment.type;
                        break;
                    case 1: // タイトル
                        cell.innerHTML = `<span class="mca-custom-badge">自分用</span> <a href="#" class="mca-assignment-title" data-assignment-id="${assignment.id}">${escapeHtml(assignment.title)}</a>`;
                        break;
                    case 2: // コース
                        log('Assignment course data - courseName:', assignment.courseName);
                        if (assignment.courseKey) {
                            const courseLabel = assignment.courseName || 'コース';
                            const courseUrl = buildCourseUrl(assignment.courseKey);
                            cell.innerHTML = `<a href="${courseUrl}">${escapeHtml(courseLabel)}</a>`;
                        } else {
                            cell.textContent = assignment.courseName || '-';
                        }
                        cell.style.color = '#666';
                        cell.style.fontSize = '0.9em';
                        break;
                    case 3: // 受付開始日時
                        cell.textContent = '—';
                        cell.style.color = '#999';
                        break;
                    case 4: // 受付終了日時
                        cell.textContent = formatDate(assignment.dueAt);
                        break;
                    case 5: // 操作列（削除ボタン）
                        cell.innerHTML = `<button class="mca-delete-btn" data-id="${assignment.id}" title="削除">×</button>`;
                        break;
                    default:
                        cell.textContent = '';
                }
            } else {
                cell.textContent = '';
            }

            row.appendChild(cell);
        }

        return row;
    }

    /**
     * Escape HTML special characters
     * @param {string} text - Text to escape
     * @returns {string} Escaped text
     */
    function escapeHtml(text) {
        const div = document.createElement('div');
        div.textContent = text;
        return div.innerHTML;
    }

    /**
     * Build a course page URL for a given course key
     * @param {string} courseKey
     * @returns {string}
     */
    function buildCourseUrl(courseKey) {
        const origin = window.location.origin;
        const sampleLink = document.querySelector('a[href*="/ct/course_"], a[href*="/ct/course/"]');
        if (sampleLink) {
            const href = sampleLink.getAttribute('href') || sampleLink.href;
            try {
                const absolute = new URL(href, origin);
                const path = absolute.pathname || '';
                const match = path.match(/^(.*\/ct\/)(?:course[_\/])\d+/);
                if (match) {
                    return `${origin}${match[1]}course_${courseKey}`;
                }
            } catch {
                // fall through to default
            }
        }
        return `${origin}/ct/course_${courseKey}`;
    }

    // ============================================================================
    // Assignment Injection
    // ============================================================================

    /**
     * Get assignments from background
     * @returns {Promise<Array>} All assignments sorted by due date
     */
    async function getFilteredAssignments() {
        return new Promise((resolve) => {
            chrome.runtime.sendMessage({ action: 'getAssignments' }, (response) => {
                if (!response || !response.success) {
                    log('Failed to get assignments:', response);
                    resolve([]);
                    return;
                }

                log('Got assignments from storage:', response.data.length);

                // Sort by due date
                const assignments = response.data.slice();
                assignments.sort((a, b) => new Date(a.dueAt) - new Date(b.dueAt));

                log('Assignments:', assignments.length);
                resolve(assignments);
            });
        });
    }

    /**
     * Filter assignments by current page context (course-specific lists)
     * @param {Array} assignments
     * @returns {Array}
     */
    function filterAssignmentsForCurrentList(assignments) {
        const context = getPageContext();
        if (context.type === 'course' && context.courseKey) {
            const filtered = assignments.filter(a => a.courseKey === context.courseKey);
            log('Filtered assignments for course', context.courseKey, filtered.length, '/', assignments.length);
            return filtered;
        }

        return assignments;
    }

    /**
     * Inject custom assignments into the list
     */
    async function injectAssignments() {
        // Skip injection on reminder page
        if (window.location.href.includes('reminder')) {
            log('On reminder page - skipping injection');
            return;
        }

        // Prevent re-entry and MutationObserver loops
        if (isInjecting) {
            log('Already injecting, skipping');
            return;
        }

        const listInfo = findAssignmentList();
        if (!listInfo) {
            log('Cannot inject: no assignment list found');
            return;
        }

        isInjecting = true;
        log('Starting injection...');

        try {
            // Remove previously injected rows
            const existingCustomRows = document.querySelectorAll('.mca-custom-assignment');
            log('Removing', existingCustomRows.length, 'existing custom rows');
            existingCustomRows.forEach(el => el.remove());

            const assignments = await getFilteredAssignments();
            const visibleAssignments = filterAssignmentsForCurrentList(assignments);
            if (visibleAssignments.length === 0) {
                log('No custom assignments to inject');
                return;
            }

            // Get structure from existing rows
            const structure = extractRowStructure(listInfo.rows[0], listInfo.headerRow);
            log('Detected table structure:', structure.columnCount, 'columns');

            // Find where to insert - look for tbody or use the table directly
            let insertContainer = listInfo.container.querySelector('tbody');
            if (!insertContainer) {
                insertContainer = listInfo.container;
            }

            // Find the header row to insert after it
            const headerRow = insertContainer.querySelector('tr:first-child');
            const insertAfter = headerRow && headerRow.querySelector('th') ? headerRow : null;

            log('Insert container:', insertContainer.tagName, 'insertAfter:', insertAfter ? 'header' : 'beginning');

            // Create and insert assignment rows
            for (const assignment of visibleAssignments) {
                const row = createAssignmentRow(assignment, structure);
                log('Created row for:', assignment.title);

                if (insertAfter && insertAfter.nextSibling) {
                    insertContainer.insertBefore(row, insertAfter.nextSibling);
                } else if (insertAfter) {
                    insertContainer.appendChild(row);
                } else {
                    // Insert at beginning
                    insertContainer.insertBefore(row, insertContainer.firstChild);
                }
            }

            log('Injected', visibleAssignments.length, 'custom assignments');

            // Add delete button handlers
            document.querySelectorAll('.mca-delete-btn').forEach(btn => {
                btn.onclick = handleDeleteClick;
            });
        } finally {
            // Use setTimeout to ensure DOM updates are complete before allowing new injections
            setTimeout(() => {
                isInjecting = false;
            }, 200);
        }
    }

    /**
     * Handle delete button click
     * @param {Event} e - Click event
     */
    function handleDeleteClick(e) {
        e.preventDefault();
        e.stopPropagation();

        const id = e.target.dataset.id;
        if (!id) return;

        if (!confirm('この自分用課題を削除しますか？')) return;

        chrome.runtime.sendMessage({ action: 'deleteAssignment', id }, (response) => {
            if (response && response.success) {
                // Remove the row from DOM directly (no need to re-inject)
                const row = document.querySelector(`[data-custom-assignment-id="${id}"]`);
                if (row) {
                    isInjecting = true; // Prevent observer from triggering
                    row.remove();
                    setTimeout(() => {
                        isInjecting = false;
                    }, 100);
                }
                log('Deleted assignment:', id);
            }
        });
    }

    /**
     * Handle title click to show completion modal
     * @param {Element} titleElement - The clicked title element
     */
    function handleTitleClick(titleElement) {
        log('Title clicked, element:', titleElement);

        const assignmentId = titleElement.dataset.assignmentId;
        log('Assignment ID:', assignmentId);

        if (!assignmentId) {
            log('No assignment ID found');
            return;
        }

        // Get assignment data from storage
        chrome.runtime.sendMessage({ action: 'getAssignments' }, (response) => {
            log('Got assignments response:', response);
            if (response && response.success && response.data) {
                const assignment = response.data.find(a => a.id === assignmentId);
                log('Found assignment:', assignment);
                if (assignment) {
                    showCompletionModal(assignment);
                }
            }
        });
    }

    /**
     * Show completion/delete modal for an assignment
     * @param {Object} assignment - Assignment data
     */
    function showCompletionModal(assignment) {
        // Check if modal already exists
        if (document.querySelector('.mca-modal-overlay')) {
            return;
        }

        const overlay = document.createElement('div');
        overlay.className = 'mca-modal-overlay';
        overlay.innerHTML = `
      <div class="mca-modal mca-completion-modal">
        <div class="mca-modal-header">
          <h3>課題の管理</h3>
          <button class="mca-modal-close" type="button">×</button>
        </div>
        <div class="mca-modal-content">
          <div class="mca-assignment-info">
            <div class="mca-info-row">
              <span class="mca-info-label">タイプ:</span>
              <span class="mca-info-value">${escapeHtml(assignment.type)}</span>
            </div>
            <div class="mca-info-row">
              <span class="mca-info-label">タイトル:</span>
              <span class="mca-info-value mca-info-title">${escapeHtml(assignment.title)}</span>
            </div>
            <div class="mca-info-row">
              <span class="mca-info-label">提出期限:</span>
              <span class="mca-info-value">${formatDate(assignment.dueAt)}</span>
            </div>
            <div class="mca-info-row">
              <span class="mca-info-label">コース:</span>
              <span class="mca-info-value">${assignment.courseName || '-'}</span>
            </div>
          </div>
          <div class="mca-modal-actions mca-completion-actions">
            <button type="button" class="mca-btn-complete">✓ 完了（削除）</button>
            <button type="button" class="mca-btn-delete">🗑 削除</button>
            <button type="button" class="mca-btn-cancel">キャンセル</button>
          </div>
        </div>
      </div>
    `;

        document.body.appendChild(overlay);

        // Event handlers
        const closeModal = () => overlay.remove();

        overlay.querySelector('.mca-modal-close').addEventListener('click', closeModal);
        overlay.querySelector('.mca-btn-cancel').addEventListener('click', closeModal);
        overlay.addEventListener('click', (e) => {
            if (e.target === overlay) closeModal();
        });

        // Complete button - delete assignment
        overlay.querySelector('.mca-btn-complete').addEventListener('click', () => {
            deleteAssignmentAndRefresh(assignment.id);
            closeModal();
        });

        // Delete button - delete assignment
        overlay.querySelector('.mca-btn-delete').addEventListener('click', () => {
            if (confirm('この自分用課題を削除しますか？')) {
                deleteAssignmentAndRefresh(assignment.id);
                closeModal();
            }
        });
    }

    /**
     * Delete an assignment and refresh the display
     * @param {string} id - Assignment ID
     */
    function deleteAssignmentAndRefresh(id) {
        chrome.runtime.sendMessage({ action: 'deleteAssignment', id }, (response) => {
            if (response && response.success) {
                // Remove from regular table
                const tableRow = document.querySelector(`[data-custom-assignment-id="${id}"]`);
                if (tableRow) {
                    isInjecting = true;
                    tableRow.remove();
                    setTimeout(() => { isInjecting = false; }, 100);
                }

                // Remove from manaba-plus dock
                const dockRow = document.querySelector(`.mca-mp-injected[data-due-at] a[data-assignment-id="${id}"]`);
                if (dockRow) {
                    const row = dockRow.closest('.mca-mp-injected');
                    if (row) row.remove();
                }

                log('Deleted assignment:', id);
            }
        });
    }

    // ============================================================================
    // Add Assignment UI
    // ============================================================================

    /**
     * Create and inject the "Add Assignment" button
     */
    function injectAddButton() {
        // Skip on reminder page
        if (window.location.href.includes('reminder')) {
            log('On reminder page - skipping add button');
            return;
        }

        // Check if button already exists
        if (document.querySelector('.mca-add-button')) {
            return;
        }

        const listInfo = findAssignmentList();
        if (!listInfo) {
            log('Cannot inject add button: no assignment list found');
            return;
        }

        isInjecting = true;

        try {
            const button = document.createElement('button');
            button.className = 'mca-add-button';
            button.textContent = '+ 自分用課題を追加';
            button.addEventListener('click', showAddModal);

            // Insert before the list container
            listInfo.container.parentNode.insertBefore(button, listInfo.container);

            log('Injected add button');
        } finally {
            setTimeout(() => {
                isInjecting = false;
            }, 100);
        }
    }

    /**
     * Show the add assignment modal
     */
    async function showAddModal() {
        // Check if modal already exists
        if (document.querySelector('.mca-modal-overlay')) {
            return;
        }

        // Get available courses (from page or cache)
        const courses = await getCourses();
        const courseKey = detectCourseKey();

        // Always default to -（指定なし）
        const initialCourseName = '-（指定なし）';
        const initialCourseValue = 'global';

        const overlay = document.createElement('div');
        overlay.className = 'mca-modal-overlay';
        overlay.innerHTML = `
      <div class="mca-modal">
        <div class="mca-modal-header">
          <h3>自分用課題を追加</h3>
          <button class="mca-modal-close" type="button">×</button>
        </div>
        <form class="mca-modal-form">
          <div class="mca-form-group">
            <label for="mca-title">タイトル</label>
            <input type="text" id="mca-title" required placeholder="課題のタイトル">
          </div>
          <div class="mca-form-group">
            <label for="mca-due">提出期限</label>
            <input type="datetime-local" id="mca-due" required>
          </div>
          <div class="mca-form-group">
            <label>コース</label>
            <div class="mca-course-selector">
              <div class="mca-course-display">
                <span class="mca-course-name">${escapeHtml(initialCourseName)}</span>
                <button type="button" class="mca-course-change-btn">変更</button>
              </div>
              <div class="mca-course-list" style="display: none;">
                <select id="mca-course" size="8">
                  <option value="global" selected>-（指定なし）</option>
                  ${courses.map(c => `<option value="${c.key}">${escapeHtml(c.name)}</option>`).join('')}
                </select>
                <button type="button" class="mca-course-confirm-btn">決定</button>
              </div>
            </div>
            <input type="hidden" id="mca-course-value" value="${initialCourseValue}">
          </div>
          <div class="mca-modal-actions">
            <button type="button" class="mca-btn-cancel">キャンセル</button>
            <button type="submit" class="mca-btn-submit">追加</button>
          </div>
        </form>
      </div>
    `;

        document.body.appendChild(overlay);

        // Course selector elements
        const courseDisplay = overlay.querySelector('.mca-course-display');
        const courseList = overlay.querySelector('.mca-course-list');
        const courseSelect = overlay.querySelector('#mca-course');
        const courseNameSpan = overlay.querySelector('.mca-course-name');
        const courseValueInput = overlay.querySelector('#mca-course-value');

        // Toggle course list visibility
        overlay.querySelector('.mca-course-change-btn').addEventListener('click', () => {
            courseDisplay.style.display = 'none';
            courseList.style.display = 'block';
        });

        // Confirm course selection
        overlay.querySelector('.mca-course-confirm-btn').addEventListener('click', () => {
            const selectedOption = courseSelect.options[courseSelect.selectedIndex];
            courseNameSpan.textContent = selectedOption.text;
            courseValueInput.value = selectedOption.value;
            courseList.style.display = 'none';
            courseDisplay.style.display = 'flex';
        });

        // Event handlers
        const closeModal = () => overlay.remove();

        overlay.querySelector('.mca-modal-close').addEventListener('click', closeModal);
        overlay.querySelector('.mca-btn-cancel').addEventListener('click', closeModal);
        overlay.addEventListener('click', (e) => {
            if (e.target === overlay) closeModal();
        });

        // Form submission
        overlay.querySelector('.mca-modal-form').addEventListener('submit', async (e) => {
            e.preventDefault();

            const title = overlay.querySelector('#mca-title').value;
            const dueAt = new Date(overlay.querySelector('#mca-due').value).toISOString();
            const selectedCourse = overlay.querySelector('#mca-course-value').value;
            const selectedCourseName = overlay.querySelector('.mca-course-name').textContent;

            log('Form submit - selectedCourse:', selectedCourse);
            log('Form submit - selectedCourseName:', selectedCourseName);

            const assignment = {
                type: '自分用',
                title,
                dueAt,
                courseKey: selectedCourse === 'global' ? null : selectedCourse,
                courseName: selectedCourse === 'global' ? null : selectedCourseName
            };

            log('Assignment data being sent:', assignment);

            chrome.runtime.sendMessage({ action: 'addAssignment', data: assignment }, (response) => {
                if (response && response.success) {
                    closeModal();
                    injectAssignments(); // Refresh the list
                    injectIntoManabaPlusDock(); // Refresh manaba-plus dock too
                } else {
                    alert('課題の追加に失敗しました');
                }
            });
        });

        // Set default due date to 1 week later at midnight (local time)
        const oneWeekLater = new Date();
        oneWeekLater.setDate(oneWeekLater.getDate() + 7);
        oneWeekLater.setHours(0, 0, 0, 0);
        // Format as local time for datetime-local input (YYYY-MM-DDTHH:MM)
        const year = oneWeekLater.getFullYear();
        const month = String(oneWeekLater.getMonth() + 1).padStart(2, '0');
        const day = String(oneWeekLater.getDate()).padStart(2, '0');
        const hours = String(oneWeekLater.getHours()).padStart(2, '0');
        const minutes = String(oneWeekLater.getMinutes()).padStart(2, '0');
        overlay.querySelector('#mca-due').value = `${year}-${month}-${day}T${hours}:${minutes}`;

        // Focus first input
        overlay.querySelector('#mca-title').focus();
    }

    /**
     * Detect available courses from the page (manaba native course list)
     * Also caches to chrome.storage for use on other pages
     * @returns {Array<{key: string, name: string}>} List of detected courses
     */
    function detectCoursesFromPage() {
        const courses = [];
        const seen = new Set();

        // Strategy 1: Look for manaba course cards in .mycourses-body
        // Each course is in a .coursecard element with course name in .course-card-title a
        const courseCards = document.querySelectorAll('.mycourses-body .coursecard, .coursecardV2');
        for (const card of courseCards) {
            const titleLink = card.querySelector('.course-card-title a[href*="course_"]');
            if (titleLink) {
                const match = titleLink.href.match(/course[_\/](\d+)/);
                if (match && !seen.has(match[1])) {
                    // Course name is in the title attribute (full name) or link text
                    let name = titleLink.title || titleLink.textContent.trim();
                    if (name && name.length >= 2) {
                        seen.add(match[1]);
                        if (name.length > 50) {
                            name = name.substring(0, 47) + '...';
                        }
                        courses.push({ key: match[1], name });
                    }
                }
            }
        }

        // Strategy 2: If no course cards found, try course-card-title links directly
        if (courses.length === 0) {
            const courseLinks = document.querySelectorAll('.course-card-title a[href*="course_"]');
            for (const link of courseLinks) {
                const match = link.href.match(/course[_\/](\d+)/);
                if (match && !seen.has(match[1])) {
                    let name = link.title || link.textContent.trim();
                    if (name && name.length >= 2 && !isTypeName(name)) {
                        seen.add(match[1]);
                        if (name.length > 50) {
                            name = name.substring(0, 47) + '...';
                        }
                        courses.push({ key: match[1], name });
                    }
                }
            }
        }

        // If we found courses, cache them for use on other pages
        if (courses.length > 0) {
            chrome.storage.local.set({ cachedCourses: courses });
            log('Cached', courses.length, 'courses to storage');
        }

        return courses;
    }

    /**
     * Get courses - first try to detect from page, then fall back to cached
     * @returns {Promise<Array<{key: string, name: string}>>} List of courses
     */
    async function getCourses() {
        // First try to detect from current page
        const detectedCourses = detectCoursesFromPage();
        if (detectedCourses.length > 0) {
            return detectedCourses;
        }

        // Fall back to cached courses
        return new Promise((resolve) => {
            chrome.storage.local.get(['cachedCourses'], (result) => {
                if (result.cachedCourses && result.cachedCourses.length > 0) {
                    log('Using', result.cachedCourses.length, 'cached courses');
                    resolve(result.cachedCourses);
                } else {
                    log('No cached courses found');
                    resolve([]);
                }
            });
        });
    }

    /**
     * Check if a string is a type name (not a course name)
     * @param {string} text - Text to check
     * @returns {boolean} True if it's a type name
     */
    function isTypeName(text) {
        const typeNames = ['レポート', '小テスト', 'クイズ', 'プロジェクト', '準備', 'その他',
            '自分用', 'アンケート', '出席', '成績', 'コンテンツ', 'お知らせ',
            '掲示板', 'コースニュース', 'コース', '一覧'];
        const lowerText = text.toLowerCase();
        return typeNames.some(t => text === t || lowerText === t.toLowerCase());
    }

    // ============================================================================
    // MutationObserver for SPA-like behavior
    // ============================================================================

    let injectionTimeout = null;
    let lastInjectionTime = 0;
    const MIN_INJECTION_INTERVAL = 2000; // Minimum 2 seconds between injections

    /**
     * Initialize the MutationObserver
     */
    function initObserver() {
        const observer = new MutationObserver((mutations) => {
            // Skip if we're currently injecting
            if (isInjecting) {
                return;
            }

            // Check if any mutation is related to our own elements
            for (const mutation of mutations) {
                // Skip mutations to our own elements
                if (mutation.target.classList &&
                    (mutation.target.classList.contains('mca-custom-assignment') ||
                        mutation.target.classList.contains('mca-add-button') ||
                        mutation.target.classList.contains('mca-modal-overlay'))) {
                    return;
                }
            }

            // Enforce minimum interval between injections
            const now = Date.now();
            if (now - lastInjectionTime < MIN_INJECTION_INTERVAL) {
                return;
            }

            // Debounce
            if (injectionTimeout) {
                clearTimeout(injectionTimeout);
            }

            injectionTimeout = setTimeout(() => {
                log('DOM changed, re-checking for assignment list');
                lastInjectionTime = Date.now();
                injectAddButton();
                injectAssignments();

                // Also check for manaba-plus dock and inject there
                injectIntoManabaPlusDock();
            }, 1000);
        });

        observer.observe(document.body, {
            childList: true,
            subtree: true
        });

        log('MutationObserver initialized');
    }

    // ============================================================================
    // manaba-plus Integration (DOM-based)
    // ============================================================================

    /**
     * Check for manaba-plus dock and inject custom assignments into it
     * manaba-plus displays assignments in a custom dock on the home page using Tailwind CSS
     */
    async function injectIntoManabaPlusDock() {
        // manaba-plus uses .tailwind-container as a wrapper
        const tailwindContainers = document.querySelectorAll('.tailwind-container');

        log('Checking for manaba-plus dock, found tailwind-containers:', tailwindContainers.length);

        if (tailwindContainers.length === 0) {
            // No manaba-plus elements found yet
            return;
        }

        log('Found tailwind-container elements:', tailwindContainers.length);

        // Look for the grid that contains assignment rows
        // The structure is: .tailwind-container > .flex.flex-col > ... > .grid
        for (const container of tailwindContainers) {
            // Find the grid element that has the assignments
            const grids = container.querySelectorAll('.grid');

            for (const grid of grids) {
                // Check if this grid has the header with "タイプ", "タイトル", etc.
                const headerText = grid.textContent || '';
                if (!headerText.includes('タイプ') || !headerText.includes('タイトル')) {
                    continue;
                }

                log('Found manaba-plus assignment grid');

                // Inject add button near manaba-plus dock if not already present
                if (!container.querySelector('.mca-add-button-mp')) {
                    const addBtn = document.createElement('button');
                    addBtn.className = 'mca-add-button mca-add-button-mp';
                    addBtn.textContent = '+ 自分用課題を追加';
                    addBtn.style.marginBottom = '10px';
                    addBtn.addEventListener('click', showAddModal);
                    container.insertBefore(addBtn, container.firstChild);
                    log('Injected add button into manaba-plus dock');
                }

                // Remove existing injected rows (for re-injection after sort)
                const existingInjected = grid.querySelectorAll('.mca-mp-injected');
                existingInjected.forEach(el => el.remove());

                // Set up sort header click listener if not already
                setupSortHeaderListener(grid);

                const assignments = await getFilteredAssignments();
                if (assignments.length === 0) {
                    log('No assignments to inject into manaba-plus');
                    return;
                }

                // Find the header row (first child with bg-primary)
                const headerRow = grid.querySelector('.bg-primary');
                if (!headerRow) {
                    log('Could not find header row');
                    continue;
                }

                // Get all existing assignment rows (not header, not our injected ones)
                const existingRows = Array.from(grid.querySelectorAll('.col-span-full:not(.bg-primary):not(.mca-mp-injected)'));

                // Use tracked sort state (toggled by header clicks)
                const isDescending = currentSortState.isDescending;
                log('Using tracked sort order:', isDescending ? 'descending (遠い順)' : 'ascending (近い順)');

                // Create all custom assignment row elements
                const customRows = assignments.map(assignment => {
                    const row = document.createElement('div');
                    const courseLabel = assignment.courseName || '-';
                    const escapedCourseLabel = escapeHtml(courseLabel);
                    const courseUrl = assignment.courseKey ? buildCourseUrl(assignment.courseKey) : null;
                    const courseHtml = courseUrl
                        ? `<a href="${courseUrl}" class="truncate" style="display:block;" title="${escapedCourseLabel}">${escapedCourseLabel}</a>`
                        : `<div class="truncate" title="${escapedCourseLabel}">${escapedCourseLabel}</div>`;

                    const bgStyle = getDeadlineBackgroundStyle(assignment.dueAt);
                    row.className = 'mca-mp-injected hover:bg-transparent col-span-full grid grid-cols-subgrid';
                    row.style.backgroundColor = bgStyle;
                    row.dataset.dueAt = assignment.dueAt;

                    row.innerHTML = `
                        <div class="m-auto border-primary border-e">
                            <span style="padding: 4px;"></span>
                        </div>
                        <div class="p-1 m-auto">
                            <div class="truncate" title="${escapeHtml(assignment.type)}">${escapeHtml(assignment.type)}</div>
                        </div>
                        <div class="p-1 border-primary border-s">
                            <a href="#" class="mca-assignment-title truncate" style="display: block; cursor: pointer;" data-assignment-id="${assignment.id}" title="${escapeHtml(assignment.title)}">${escapeHtml(assignment.title)}</a>
                        </div>
                        <div class="p-1 border-primary border-x">
                            ${courseHtml}
                        </div>
                        <div class="p-1 m-auto">
                            <div class="space-x-1 mca-countdown" data-due-at="${assignment.dueAt}">${formatRemainingDays(assignment.dueAt)}</div>
                        </div>
                    `;

                    return { row, date: new Date(assignment.dueAt) };
                });

                // Combine existing rows with custom rows, each with their deadline
                const allItems = [
                    ...existingRows.map(row => {
                        const timeCell = row.querySelector('.p-1.m-auto:last-child');
                        const timeText = timeCell ? timeCell.textContent.trim() : '';
                        const date = parseRemainingTimeToDate(timeText) || new Date(9999, 11, 31);
                        return { row, date, isCustom: false };
                    }),
                    ...customRows.map(item => ({ ...item, isCustom: true }))
                ];

                // Sort all items by deadline
                allItems.sort((a, b) => {
                    const diff = a.date - b.date;
                    return isDescending ? -diff : diff;
                });

                // Remove all rows from DOM and re-insert in sorted order
                allItems.forEach(item => {
                    if (!item.isCustom) {
                        item.row.remove();
                    }
                });

                // Insert all rows in sorted order after the header
                let insertAfter = headerRow;
                for (const item of allItems) {
                    insertAfter.parentNode.insertBefore(item.row, insertAfter.nextSibling);
                    insertAfter = item.row;
                }

                // Start countdown timer for injected assignments
                startCountdownTimer();

                log('Injected', assignments.length, 'custom assignments into manaba-plus dock');
            }
        }
    }

    // Track which grids have had listeners set up
    const gridsWithSortListeners = new WeakSet();

    // Track current sort direction for deadline column
    // Map: gridId -> { column: 'deadline' | 'other', isDescending: boolean }
    let currentSortState = { isDescending: false };

    /**
     * Set up click listener on sort headers to re-inject after sorting
     * @param {Element} grid - The grid element containing assignments
     */
    function setupSortHeaderListener(grid) {
        if (gridsWithSortListeners.has(grid)) {
            return; // Already set up
        }

        const headerRow = grid.querySelector('.bg-primary');
        if (!headerRow) return;

        // Find the "締め切り" header cell
        const headerCells = headerRow.querySelectorAll('[role="button"]');
        headerCells.forEach(cell => {
            const cellText = cell.textContent.trim();
            if (cellText.includes('締め切り')) {
                cell.addEventListener('click', () => {
                    // Toggle sort direction
                    currentSortState.isDescending = !currentSortState.isDescending;
                    log('Deadline sort header clicked, new direction:', currentSortState.isDescending ? 'DESCENDING' : 'ASCENDING');

                    // Hide grid immediately to avoid flicker (no transition for hide)
                    grid.style.transition = 'none';
                    grid.style.opacity = '0';

                    // Wait for manaba-plus to finish sorting, then re-inject
                    setTimeout(() => {
                        injectIntoManabaPlusDock();
                        // Fade back in smoothly
                        grid.style.transition = 'opacity 0.15s';
                        grid.style.opacity = '1';
                    }, 300);
                }, { capture: true }); // Capture to run before manaba-plus
            } else if (cellText.includes('タイプ') || cellText.includes('タイトル') || cellText.includes('コース')) {
                cell.addEventListener('click', () => {
                    log('Non-deadline sort header clicked, resetting to ascending');
                    // When sorting by other columns, default back to ascending for deadline
                    currentSortState.isDescending = false;

                    // Hide grid immediately to avoid flicker (no transition for hide)
                    grid.style.transition = 'none';
                    grid.style.opacity = '0';

                    setTimeout(() => {
                        injectIntoManabaPlusDock();
                        // Fade back in smoothly
                        grid.style.transition = 'opacity 0.15s';
                        grid.style.opacity = '1';
                    }, 300);
                }, { capture: true }); // Capture to run before manaba-plus
            }
        });

        gridsWithSortListeners.add(grid);
        log('Set up sort header listeners');
    }

    // Countdown timer interval ID
    let countdownIntervalId = null;

    /**
     * Start real-time countdown timer for assignments within 48 hours
     */
    function startCountdownTimer() {
        // Clear existing interval if any
        if (countdownIntervalId) {
            clearInterval(countdownIntervalId);
        }

        // Update every second
        countdownIntervalId = setInterval(() => {
            const countdownElements = document.querySelectorAll('.mca-countdown[data-due-at]');

            countdownElements.forEach(el => {
                const dueAt = el.dataset.dueAt;
                if (dueAt) {
                    const newHtml = formatRemainingDays(dueAt);
                    if (el.innerHTML !== newHtml) {
                        el.innerHTML = newHtml;
                    }

                    // Also update background color of parent row
                    const row = el.closest('.mca-mp-injected');
                    if (row) {
                        const newBgStyle = getDeadlineBackgroundStyle(dueAt);
                        if (row.style.backgroundColor !== newBgStyle) {
                            row.style.backgroundColor = newBgStyle;
                        }
                    }
                }
            });
        }, 1000);
    }

    /**
     * Parse remaining time text (e.g., "3日", "16日") back to a Date object
     * @param {string} timeText - Remaining time text from manaba-plus
     * @returns {Date|null} Parsed date or null if not parseable
     */
    function parseRemainingTimeToDate(timeText) {
        if (!timeText) return null;

        const now = new Date();

        // Match patterns like "3日", "16日"
        const daysMatch = timeText.match(/(\d+)日/);
        if (daysMatch) {
            const days = parseInt(daysMatch[1], 10);
            return new Date(now.getTime() + days * 24 * 60 * 60 * 1000);
        }

        // Match hh:mm:ss or mm:ss patterns (for items within 48h)
        const timeMatch = timeText.match(/(\d+):(\d+)(?::(\d+))?/);
        if (timeMatch) {
            let hours = 0, minutes = 0, seconds = 0;
            if (timeMatch[3]) {
                // hh:mm:ss format
                hours = parseInt(timeMatch[1], 10);
                minutes = parseInt(timeMatch[2], 10);
                seconds = parseInt(timeMatch[3], 10);
            } else {
                // mm:ss format
                minutes = parseInt(timeMatch[1], 10);
                seconds = parseInt(timeMatch[2], 10);
            }
            return new Date(now.getTime() + (hours * 3600 + minutes * 60 + seconds) * 1000);
        }

        return null;
    }

    /**
    * Get background style based on deadline proximity (matching manaba-plus logic exactly)
    * @param {string} isoDate - ISO date string
    * @returns {string} CSS background color value
    */
    function getDeadlineBackgroundStyle(isoDate) {
        try {
            const date = new Date(isoDate);
            const now = new Date();
            const diffMs = date - now;
            const diffHours = diffMs / (1000 * 60 * 60);

            if (diffHours < 0) {
                // Overdue - purple
                return 'rgba(233, 213, 255, 0.5)';
            } else if (diffHours <= 24) {
                // Within 24 hours - red
                return 'rgba(254, 202, 202, 0.5)';
            } else if (diffHours <= 72) {
                // Within 3 days (72h) - yellow
                return 'rgba(254, 240, 138, 0.5)';
            } else if (diffHours <= 168) {
                // Within 1 week (168h) - green
                return 'rgba(187, 247, 208, 0.5)';
            } else {
                // Otherwise - slate/gray
                return 'rgba(248, 250, 252, 0.5)';
            }
        } catch {
            return 'rgba(248, 250, 252, 0.5)';
        }
    }

    /**
     * Format remaining time until due date
     * @param {string} isoDate - ISO date string
     * @returns {string} Formatted remaining time
     */
    function formatRemainingDays(isoDate) {
        try {
            const date = new Date(isoDate);
            const now = new Date();
            const diffMs = date - now;
            const diffHours = diffMs / (1000 * 60 * 60);

            if (diffMs < 0) {
                return '期限切れ';
            } else if (diffHours <= 48) {
                // Within 48 hours - show hh:mm:ss format with leading zeros trimmed
                const totalSeconds = Math.floor(diffMs / 1000);
                const hours = Math.floor(totalSeconds / 3600);
                const minutes = Math.floor((totalSeconds % 3600) / 60);
                const seconds = totalSeconds % 60;

                // Format with leading zeros for minutes and seconds
                const mm = String(minutes).padStart(2, '0');
                const ss = String(seconds).padStart(2, '0');

                if (hours > 0) {
                    return `<strong>${hours}:${mm}:${ss}</strong>`;
                } else {
                    return `<strong>${mm}:${ss}</strong>`;
                }
            } else {
                const diffDays = Math.ceil(diffMs / (1000 * 60 * 60 * 24));
                return `${diffDays}日`;
            }
        } catch {
            return '';
        }
    }

    // ============================================================================
    // Initialization
    // ============================================================================

    function init() {
        log('Initializing...');

        // Inject fetch hook for manaba-plus compatibility
        injectFetchHook();

        // Try to detect and cache courses from this page (works on my page)
        detectCoursesFromPage();

        // Initial injection - use setTimeout to ensure DOM is stable
        // and to avoid isInjecting flag conflicts
        lastInjectionTime = Date.now();
        injectAddButton();

        // Delay assignment injection to avoid conflict with add button injection
        setTimeout(() => {
            injectAssignments();
        }, 300);

        // Set up observer for dynamic content
        initObserver();

        // Set up message listener for fetch hook communication
        setupFetchHookCommunication();

        // Schedule delayed checks for manaba-plus dock
        // manaba-plus might render later than our initial check
        setTimeout(() => injectIntoManabaPlusDock(), 1000);
        setTimeout(() => injectIntoManabaPlusDock(), 3000);
        setTimeout(() => injectIntoManabaPlusDock(), 5000);

        // Set up global click listener for assignment titles (event delegation)
        document.addEventListener('click', (e) => {
            const titleElement = e.target.closest('.mca-assignment-title');
            if (titleElement) {
                e.preventDefault();
                e.stopPropagation();
                handleTitleClick(titleElement);
            }
        });

        log('Initialization complete');
    }

    // ============================================================================
    // Fetch Hook for manaba-plus Compatibility
    // ============================================================================

    /**
     * Inject fetch hook script into page context
     * This is needed because content scripts run in an isolated context
     * and cannot directly modify window.fetch
     */
    function injectFetchHook() {
        log('Injecting fetch hook...');

        // Create inline script with fetch hook code
        const script = document.createElement('script');
        script.src = chrome.runtime.getURL('fetchHook.js');
        script.onload = function () {
            log('Fetch hook script loaded');
            // Send initial assignments after hook is loaded
            sendAssignmentsToFetchHook();
        };
        (document.head || document.documentElement).appendChild(script);
    }

    /**
     * Send current assignments to fetch hook via postMessage
     */
    async function sendAssignmentsToFetchHook() {
        const assignments = await getFilteredAssignments();
        const minimizedAssignments = assignments.map(assignment => ({
            id: assignment.id,
            type: assignment.type,
            title: assignment.title,
            dueAt: assignment.dueAt
        }));
        window.postMessage({
            type: 'MCA_UPDATE_ASSIGNMENTS',
            assignments: minimizedAssignments
        }, window.location.origin);
        log('Sent', minimizedAssignments.length, 'assignments to fetch hook');
    }

    /**
     * Set up communication with fetch hook
     */
    function setupFetchHookCommunication() {
        window.addEventListener('message', (event) => {
            if (event.source !== window) return;
            if (event.data.type === 'MCA_REQUEST_ASSIGNMENTS') {
                sendAssignmentsToFetchHook();
            }
        });
    }

    // Start when DOM is ready
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }

})();
