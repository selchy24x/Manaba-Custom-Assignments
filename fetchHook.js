/**
 * Manaba Custom Assignments - Fetch Hook
 * 
 * This script is injected into the page context to intercept fetch requests
 * and inject custom assignments into manaba-plus compatible responses.
 * 
 * This enables compatibility with manaba-plus extension which fetches
 * the assignment list page and parses it to display assignments on the home page.
 */

(function () {
    'use strict';

    // Prevent double injection
    if (window.__mcaFetchHookInjected) {
        return;
    }
    window.__mcaFetchHookInjected = true;

    const DEBUG = false;

    function log(...args) {
        if (DEBUG) {
            console.log('[MCA FetchHook]', ...args);
        }
    }

    log('Fetch hook script loaded');

    // Store for custom assignments (will be updated via postMessage from content script)
    let customAssignments = [];

    // Listen for assignment updates from content script
    window.addEventListener('message', (event) => {
        if (event.source !== window) return;
        if (event.data.type !== 'MCA_UPDATE_ASSIGNMENTS') return;

        customAssignments = event.data.assignments || [];
        log('Updated custom assignments:', customAssignments.length);
    });

    /**
     * Format date for manaba table format
     * @param {string} isoDate - ISO date string
     * @returns {string} Formatted date (YYYY-MM-DD HH:MM)
     */
    function formatDateForManaba(isoDate) {
        try {
            const date = new Date(isoDate);
            const year = date.getFullYear();
            const month = String(date.getMonth() + 1).padStart(2, '0');
            const day = String(date.getDate()).padStart(2, '0');
            const hours = String(date.getHours()).padStart(2, '0');
            const minutes = String(date.getMinutes()).padStart(2, '0');
            return `${year}-${month}-${day} ${hours}:${minutes}`;
        } catch {
            return isoDate;
        }
    }

    /**
     * Escape HTML special characters
     * @param {string} text - Text to escape
     * @returns {string} Escaped text
     */
    function escapeHtml(text) {
        return text
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#039;');
    }

    /**
     * Generate HTML row for a custom assignment matching manaba's table structure
     * @param {Object} assignment - Assignment data
     * @returns {string} HTML string for the row
     */
    function generateAssignmentRowHtml(assignment) {
        // Match manaba's actual table structure for home_library_query page
        // Columns: Type | Title | Course | Start Date | End Date | Status
        return `
<tr class="row0 mca-custom-assignment" data-custom-assignment-id="${escapeHtml(assignment.id)}">
    <td><a href="#">${escapeHtml(assignment.type)}</a></td>
    <td class="myassignments-title"><a href="#">[自分用] ${escapeHtml(assignment.title)}</a></td>
    <td class="mycourse-title"><a href="#">-</a></td>
    <td>—</td>
    <td>${formatDateForManaba(assignment.dueAt)}</td>
    <td></td>
</tr>`;
    }

    /**
     * Inject custom assignments into HTML response
     * @param {string} html - Original HTML response
     * @returns {string} Modified HTML with custom assignments
     */
    function injectAssignmentsIntoHtml(html) {
        if (customAssignments.length === 0) {
            return html;
        }

        // Find the table body in the HTML
        // manaba uses: <table class="stdlist">...<tr class="title">...</tr>...data rows...</table>

        // Look for the end of the title row (header row)
        const titleRowEndRegex = /<tr[^>]*class="[^"]*title[^"]*"[^>]*>[\s\S]*?<\/tr>/i;
        const match = html.match(titleRowEndRegex);

        if (!match) {
            log('Could not find title row in HTML');
            return html;
        }

        const insertPosition = match.index + match[0].length;

        // Generate HTML for all custom assignments
        const customRowsHtml = customAssignments
            .sort((a, b) => new Date(a.dueAt) - new Date(b.dueAt))
            .map(generateAssignmentRowHtml)
            .join('\n');

        // Insert custom assignments after the title row
        const modifiedHtml =
            html.slice(0, insertPosition) +
            '\n<!-- MCA Custom Assignments Start -->\n' +
            customRowsHtml +
            '\n<!-- MCA Custom Assignments End -->\n' +
            html.slice(insertPosition);

        log('Injected', customAssignments.length, 'custom assignments into fetch response');

        return modifiedHtml;
    }

    // Save original fetch
    const originalFetch = window.fetch;

    // Override fetch
    window.fetch = async function (input, init) {
        const url = typeof input === 'string' ? input : input.url;

        // Check if this is a request to the assignments list page
        const isAssignmentsPage =
            url.includes('home_library_query') ||
            url.includes('home_library_report') ||
            url.includes('home_library_survey');

        if (!isAssignmentsPage) {
            return originalFetch.apply(this, arguments);
        }

        log('Intercepted fetch to assignments page:', url);

        try {
            const response = await originalFetch.apply(this, arguments);

            // Clone the response so we can read it
            const clone = response.clone();
            const html = await clone.text();

            // Inject custom assignments
            const modifiedHtml = injectAssignmentsIntoHtml(html);

            // Create a new response with modified HTML
            return new Response(modifiedHtml, {
                status: response.status,
                statusText: response.statusText,
                headers: response.headers
            });
        } catch (error) {
            log('Error in fetch hook:', error);
            return originalFetch.apply(this, arguments);
        }
    };

    // Also hook XMLHttpRequest for compatibility
    const originalXHROpen = XMLHttpRequest.prototype.open;
    const originalXHRSend = XMLHttpRequest.prototype.send;

    XMLHttpRequest.prototype.open = function (method, url, ...rest) {
        this._mcaUrl = url;
        return originalXHROpen.apply(this, [method, url, ...rest]);
    };

    XMLHttpRequest.prototype.send = function (...args) {
        const url = this._mcaUrl || '';
        const isAssignmentsPage =
            url.includes('home_library_query') ||
            url.includes('home_library_report') ||
            url.includes('home_library_survey');

        if (isAssignmentsPage && customAssignments.length > 0) {
            log('Intercepted XHR to assignments page:', url);

            this.addEventListener('readystatechange', function () {
                if (this.readyState === 4 && this.status === 200) {
                    try {
                        // Override responseText
                        const originalResponseText = this.responseText;
                        const modifiedHtml = injectAssignmentsIntoHtml(originalResponseText);

                        Object.defineProperty(this, 'responseText', {
                            get: function () {
                                return modifiedHtml;
                            }
                        });

                        Object.defineProperty(this, 'response', {
                            get: function () {
                                return modifiedHtml;
                            }
                        });
                    } catch (error) {
                        log('Error modifying XHR response:', error);
                    }
                }
            });
        }

        return originalXHRSend.apply(this, args);
    };

    log('Fetch and XHR hooks installed');

    // Request initial assignments from content script
    window.postMessage({ type: 'MCA_REQUEST_ASSIGNMENTS' }, '*');
})();
