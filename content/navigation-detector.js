/**
 * PointFlow Navigation Detector
 * Monitors page loads, SPA route changes, hash changes, and significant DOM mutations.
 * Exposed globally as window.PointFlowNavigationDetector.
 */
(function (global) {
  'use strict';

  const POLL_INTERVAL_MS = 500;
  const MUTATION_DEBOUNCE_MS = 500;
  const DOM_MUTATION_THROTTLE_MS = 1000;
  const SIGNIFICANT_ADDED_NODES_THRESHOLD = 5;

  const INTERACTIVE_TAGS = new Set([
    'A',
    'BUTTON',
    'INPUT',
    'SELECT',
    'TEXTAREA',
    'DETAILS',
    'SUMMARY',
  ]);

  const INTERACTIVE_ROLES = new Set([
    'button',
    'link',
    'menuitem',
    'tab',
    'checkbox',
    'radio',
    'switch',
    'combobox',
    'textbox',
    'slider',
    'spinbutton',
    'searchbox',
    'option',
  ]);

  let activeCallback = null;
  let lastUrl = '';
  let lastReadyState = '';
  let lastDomMutationTime = 0;

  let pollIntervalId = null;
  let domThrottleTimerId = null;
  let mutationObserver = null;
  let pendingMutations = [];
  let debouncedMutationProcessor = null;

  let originalPushState = null;
  let originalReplaceState = null;
  let historyWrapped = false;

  let boundOnPopState = null;
  let boundOnHashChange = null;
  let boundOnLoad = null;
  let boundOnDomContentLoaded = null;
  let boundOnReadyStateChange = null;

  /**
   * Log internal errors without disrupting the host page.
   * @param {string} context
   * @param {*} error
   */
  function logError(context, error) {
    try {
      if (typeof console !== 'undefined' && typeof console.error === 'function') {
        console.error('[PointFlowNavigationDetector]', context, error);
      }
    } catch (_) {
      // Ignore logging failures.
    }
  }

  /**
   * Return the URL without its hash fragment for comparing base URL vs hash-only changes.
   * @param {string} url
   * @returns {string}
   */
  function stripHash(url) {
    if (typeof url !== 'string') {
      return '';
    }
    const hashIndex = url.indexOf('#');
    return hashIndex === -1 ? url : url.slice(0, hashIndex);
  }

  /**
   * Resolve a potentially relative URL against a base URL.
   * @param {string} rawUrl
   * @param {string} baseUrl
   * @returns {string}
   */
  function resolveUrl(rawUrl, baseUrl) {
    try {
      return new URL(String(rawUrl), baseUrl || undefined).href;
    } catch (_) {
      return String(rawUrl);
    }
  }

  /**
   * Check whether a DOM node belongs to PointFlow's own injected UI (marked with data-pointflow).
   * @param {*} node
   * @returns {boolean}
   */
  function isPointFlowNode(node) {
    try {
      let current = node;
      while (current) {
        if (current.nodeType === 1) {
          if (
            (typeof current.hasAttribute === 'function' && current.hasAttribute('data-pointflow')) ||
            (current.dataset && Object.prototype.hasOwnProperty.call(current.dataset, 'pointflow'))
          ) {
            return true;
          }
        }
        current = current.parentNode || current.parentElement || null;
      }
    } catch (_) {
      // Ignore inaccessible nodes.
    }
    return false;
  }

  /**
   * Determine if a single element node is interactive.
   * @param {*} element
   * @returns {boolean}
   */
  function isInteractiveElement(element) {
    if (!element || element.nodeType !== 1) {
      return false;
    }

    try {
      const tagName = typeof element.tagName === 'string' ? element.tagName.toUpperCase() : '';
      if (INTERACTIVE_TAGS.has(tagName)) {
        if (tagName === 'INPUT') {
          const inputType = typeof element.getAttribute === 'function'
            ? (element.getAttribute('type') || element.type || '').toLowerCase()
            : (element.type || '').toLowerCase();
          return inputType !== 'hidden';
        }
        return true;
      }

      if (typeof element.getAttribute === 'function') {
        const role = element.getAttribute('role');
        if (role && INTERACTIVE_ROLES.has(role.trim().toLowerCase())) {
          return true;
        }

        if (typeof element.hasAttribute === 'function') {
          if (element.hasAttribute('contenteditable')) {
            const ce = element.getAttribute('contenteditable');
            if (ce !== 'false') {
              return true;
            }
          }

          if (element.hasAttribute('tabindex')) {
            const tabindex = parseInt(element.getAttribute('tabindex'), 10);
            if (!Number.isNaN(tabindex) && tabindex >= 0) {
              return true;
            }
          }

          if (element.hasAttribute('onclick')) {
            return true;
          }
        }
      }

      if (typeof element.onclick === 'function') {
        return true;
      }
    } catch (_) {
      return false;
    }

    return false;
  }

  /**
   * Inspect an added node and its non-PointFlow subtree to count nodes and detect interactive elements.
   * @param {*} rootNode
   * @returns {{ addedCount: number, hasInteractive: boolean }}
   */
  function inspectAddedSubtree(rootNode) {
    let addedCount = 0;
    let hasInteractive = false;

    if (!rootNode || isPointFlowNode(rootNode)) {
      return { addedCount: 0, hasInteractive: false };
    }

    // Ignore comment nodes and whitespace-only text nodes.
    if (rootNode.nodeType === 8) {
      return { addedCount: 0, hasInteractive: false };
    }
    if (rootNode.nodeType === 3) {
      const text = typeof rootNode.textContent === 'string' ? rootNode.textContent.trim() : '';
      return { addedCount: text.length > 0 ? 1 : 0, hasInteractive: false };
    }

    if (rootNode.nodeType !== 1 && rootNode.nodeType !== 11) {
      return { addedCount: 0, hasInteractive: false };
    }

    // Traverse element subtree iteratively to skip any nested [data-pointflow] branches.
    const stack = [rootNode];
    while (stack.length > 0) {
      const current = stack.pop();
      if (!current || isPointFlowNode(current)) {
        continue;
      }

      if (current.nodeType === 1) {
        addedCount += 1;
        if (isInteractiveElement(current)) {
          hasInteractive = true;
          return { addedCount, hasInteractive };
        }
      }

      const children = current.children || current.childNodes;
      if (children && typeof children.length === 'number') {
        for (let i = children.length - 1; i >= 0; i -= 1) {
          const child = children[i];
          if (child && child.nodeType === 1) {
            stack.push(child);
          }
        }
      }
    }

    return { addedCount, hasInteractive };
  }

  /**
   * Standard debounce utility with a .cancel() method for cleanup.
   * @param {Function} fn
   * @param {number} delay
   * @returns {Function}
   */
  function debounce(fn, delay) {
    if (typeof fn !== 'function') {
      throw new TypeError('debounce requires a function as the first argument');
    }

    const wait = typeof delay === 'number' && delay > 0 ? delay : 0;
    let timerId = null;

    function debounced() {
      const context = this;
      const args = arguments;

      if (timerId !== null) {
        clearTimeout(timerId);
      }

      timerId = setTimeout(function () {
        timerId = null;
        try {
          fn.apply(context, args);
        } catch (error) {
          logError('Debounced callback failed', error);
        }
      }, wait);
    }

    debounced.cancel = function () {
      if (timerId !== null) {
        clearTimeout(timerId);
        timerId = null;
      }
    };

    return debounced;
  }

  /**
   * Get a snapshot of the current page state.
   * @returns {{ url: string, title: string, readyState: string, timestamp: number }}
   */
  function getCurrentPageState() {
    let url = '';
    let title = '';
    let readyState = '';

    try {
      url = global.location && typeof global.location.href === 'string' ? global.location.href : '';
    } catch (_) {
      url = '';
    }

    try {
      if (typeof document !== 'undefined') {
        title = typeof document.title === 'string' ? document.title : '';
        readyState = typeof document.readyState === 'string' ? document.readyState : '';
      }
    } catch (_) {
      title = '';
      readyState = '';
    }

    return {
      url: url,
      title: title,
      readyState: readyState,
      timestamp: Date.now(),
    };
  }

  /**
   * Analyze MutationObserver records to determine if they represent meaningful content changes.
   * Significant when >5 non-PointFlow nodes are added or any new interactive element is added.
   * @param {MutationRecord[]} mutations
   * @returns {boolean}
   */
  function isSignificantMutation(mutations) {
    if (!mutations || typeof mutations.length !== 'number' || mutations.length === 0) {
      return false;
    }

    let totalAddedNodes = 0;

    try {
      for (let i = 0; i < mutations.length; i += 1) {
        const mutation = mutations[i];
        if (!mutation || mutation.type !== 'childList') {
          continue;
        }

        if (isPointFlowNode(mutation.target)) {
          continue;
        }

        const addedNodes = mutation.addedNodes;
        if (!addedNodes || typeof addedNodes.length !== 'number') {
          continue;
        }

        for (let j = 0; j < addedNodes.length; j += 1) {
          const result = inspectAddedSubtree(addedNodes[j]);
          if (result.hasInteractive) {
            return true;
          }
          totalAddedNodes += result.addedCount;
          if (totalAddedNodes > SIGNIFICANT_ADDED_NODES_THRESHOLD) {
            return true;
          }
        }
      }
    } catch (error) {
      logError('Error analyzing mutations', error);
      return false;
    }

    return totalAddedNodes > SIGNIFICANT_ADDED_NODES_THRESHOLD;
  }

  /**
   * Safely invoke the active callback with a change type and current page state.
   * @param {'navigation'|'spa-route'|'dom-mutation'|'hash-change'} changeType
   */
  function notifyCallback(changeType) {
    if (!PointFlowNavigationDetector.isMonitoring || typeof activeCallback !== 'function') {
      return;
    }

    try {
      activeCallback(changeType, getCurrentPageState());
    } catch (error) {
      logError('Navigation detector callback threw an error for ' + changeType, error);
    }
  }

  /**
   * Emit a throttled 'dom-mutation' callback (at most once per second).
   */
  function triggerThrottledDomMutation() {
    if (!PointFlowNavigationDetector.isMonitoring) {
      return;
    }

    const now = Date.now();
    const elapsed = now - lastDomMutationTime;

    if (lastDomMutationTime === 0 || elapsed >= DOM_MUTATION_THROTTLE_MS) {
      if (domThrottleTimerId !== null) {
        clearTimeout(domThrottleTimerId);
        domThrottleTimerId = null;
      }
      lastDomMutationTime = now;
      notifyCallback('dom-mutation');
      return;
    }

    if (domThrottleTimerId === null) {
      const remaining = DOM_MUTATION_THROTTLE_MS - elapsed;
      domThrottleTimerId = setTimeout(function () {
        domThrottleTimerId = null;
        if (!PointFlowNavigationDetector.isMonitoring) {
          return;
        }
        lastDomMutationTime = Date.now();
        notifyCallback('dom-mutation');
      }, remaining);
    }
  }

  /**
   * Check whether the current URL has changed and fire the appropriate immediate callback.
   * @param {'spa-route'|'hash-change'} defaultType
   * @param {string} [candidateUrl]
   */
  function checkAndNotifyUrlChange(defaultType, candidateUrl) {
    if (!PointFlowNavigationDetector.isMonitoring) {
      return;
    }

    try {
      const currentHref = global.location && typeof global.location.href === 'string'
        ? global.location.href
        : '';

      let nextUrl = currentHref;
      if (nextUrl === lastUrl && typeof candidateUrl === 'string' && candidateUrl.length > 0) {
        const resolved = resolveUrl(candidateUrl, lastUrl);
        if (resolved !== lastUrl) {
          nextUrl = resolved;
        }
      }

      if (!nextUrl || nextUrl === lastUrl) {
        return;
      }

      const prevUrl = lastUrl;
      lastUrl = nextUrl;

      const onlyHashChanged = stripHash(prevUrl) === stripHash(nextUrl);
      const changeType = onlyHashChanged ? 'hash-change' : defaultType;
      notifyCallback(changeType);
    } catch (error) {
      logError('Error checking URL change', error);
    }
  }

  /**
   * Attach MutationObserver to document.body (if available).
   */
  function attachBodyObserver() {
    if (!PointFlowNavigationDetector.isMonitoring || mutationObserver) {
      return;
    }

    try {
      if (typeof MutationObserver === 'undefined' || typeof document === 'undefined' || !document.body) {
        return;
      }

      debouncedMutationProcessor = debounce(function () {
        if (!PointFlowNavigationDetector.isMonitoring) {
          pendingMutations = [];
          return;
        }

        const batch = pendingMutations;
        pendingMutations = [];

        if (isSignificantMutation(batch)) {
          triggerThrottledDomMutation();
        }
      }, MUTATION_DEBOUNCE_MS);

      mutationObserver = new MutationObserver(function (mutations) {
        if (!PointFlowNavigationDetector.isMonitoring || !mutations || !mutations.length) {
          return;
        }

        for (let i = 0; i < mutations.length; i += 1) {
          pendingMutations.push(mutations[i]);
        }

        if (debouncedMutationProcessor) {
          debouncedMutationProcessor();
        }
      });

      mutationObserver.observe(document.body, {
        childList: true,
        subtree: true,
      });
    } catch (error) {
      logError('Failed to attach MutationObserver', error);
    }
  }

  /**
   * Wrap history.pushState and history.replaceState to detect SPA route changes.
   */
  function wrapHistoryMethods() {
    if (historyWrapped || typeof global.history === 'undefined' || !global.history) {
      return;
    }

    try {
      const historyObj = global.history;
      if (typeof historyObj.pushState === 'function') {
        originalPushState = historyObj.pushState;
        historyObj.pushState = function () {
          const result = originalPushState.apply(this, arguments);
          const candidate = arguments.length >= 3 && arguments[2] != null ? String(arguments[2]) : '';
          checkAndNotifyUrlChange('spa-route', candidate);
          return result;
        };
      }

      if (typeof historyObj.replaceState === 'function') {
        originalReplaceState = historyObj.replaceState;
        historyObj.replaceState = function () {
          const result = originalReplaceState.apply(this, arguments);
          const candidate = arguments.length >= 3 && arguments[2] != null ? String(arguments[2]) : '';
          checkAndNotifyUrlChange('spa-route', candidate);
          return result;
        };
      }

      historyWrapped = true;
    } catch (error) {
      logError('Failed to wrap history methods', error);
    }
  }

  /**
   * Restore original history.pushState and history.replaceState methods.
   */
  function restoreHistoryMethods() {
    if (!historyWrapped || typeof global.history === 'undefined' || !global.history) {
      historyWrapped = false;
      originalPushState = null;
      originalReplaceState = null;
      return;
    }

    try {
      if (originalPushState) {
        global.history.pushState = originalPushState;
      }
      if (originalReplaceState) {
        global.history.replaceState = originalReplaceState;
      }
    } catch (error) {
      logError('Failed to restore history methods', error);
    } finally {
      historyWrapped = false;
      originalPushState = null;
      originalReplaceState = null;
    }
  }

  /**
   * Start monitoring for page changes.
   * @param {function(string, Object=): void} callback
   * @returns {function(): void} stop function
   */
  function start(callback) {
    if (typeof callback !== 'function') {
      logError('start() requires a callback function', new TypeError('Invalid callback'));
      return function () {};
    }

    // Ensure clean restart if already monitoring.
    if (PointFlowNavigationDetector.isMonitoring) {
      stop();
    }

    activeCallback = callback;
    PointFlowNavigationDetector.isMonitoring = true;
    lastDomMutationTime = 0;
    pendingMutations = [];

    try {
      lastUrl = global.location && typeof global.location.href === 'string' ? global.location.href : '';
    } catch (_) {
      lastUrl = '';
    }

    try {
      lastReadyState = typeof document !== 'undefined' && typeof document.readyState === 'string'
        ? document.readyState
        : '';
    } catch (_) {
      lastReadyState = '';
    }

    // 1. URL change listeners and polling.
    boundOnPopState = function () {
      checkAndNotifyUrlChange('spa-route');
    };

    boundOnHashChange = function () {
      checkAndNotifyUrlChange('hash-change');
    };

    try {
      if (typeof global.addEventListener === 'function') {
        global.addEventListener('popstate', boundOnPopState);
        global.addEventListener('hashchange', boundOnHashChange);
      }
    } catch (error) {
      logError('Failed to attach window URL listeners', error);
    }

    wrapHistoryMethods();

    pollIntervalId = setInterval(function () {
      checkAndNotifyUrlChange('spa-route');
    }, POLL_INTERVAL_MS);

    // 2. Page load and readyState listeners.
    boundOnLoad = function () {
      try {
        if (typeof document !== 'undefined' && typeof document.readyState === 'string') {
          lastReadyState = document.readyState;
        }
      } catch (_) {
        // Ignore.
      }
      attachBodyObserver();
      notifyCallback('navigation');
    };

    boundOnDomContentLoaded = function () {
      try {
        if (typeof document !== 'undefined' && typeof document.readyState === 'string') {
          lastReadyState = document.readyState;
        }
      } catch (_) {
        // Ignore.
      }
      attachBodyObserver();
      notifyCallback('navigation');
    };

    boundOnReadyStateChange = function () {
      try {
        const currentReadyState = typeof document !== 'undefined' && typeof document.readyState === 'string'
          ? document.readyState
          : '';
        if (currentReadyState && currentReadyState !== lastReadyState) {
          lastReadyState = currentReadyState;
          attachBodyObserver();
          notifyCallback('navigation');
        }
      } catch (error) {
        logError('Error in readystatechange handler', error);
      }
    };

    try {
      if (typeof global.addEventListener === 'function') {
        global.addEventListener('load', boundOnLoad);
      }
      if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
        document.addEventListener('DOMContentLoaded', boundOnDomContentLoaded);
        document.addEventListener('readystatechange', boundOnReadyStateChange);
      }
    } catch (error) {
      logError('Failed to attach page load listeners', error);
    }

    // 3. DOM MutationObserver on document.body (or deferred until body exists).
    attachBodyObserver();

    return function stopMonitoring() {
      PointFlowNavigationDetector.stop();
    };
  }

  /**
   * Stop monitoring, remove all listeners, disconnect observer, clear timers, and restore history API.
   */
  function stop() {
    PointFlowNavigationDetector.isMonitoring = false;
    activeCallback = null;
    pendingMutations = [];

    if (pollIntervalId !== null) {
      clearInterval(pollIntervalId);
      pollIntervalId = null;
    }

    if (domThrottleTimerId !== null) {
      clearTimeout(domThrottleTimerId);
      domThrottleTimerId = null;
    }

    if (debouncedMutationProcessor && typeof debouncedMutationProcessor.cancel === 'function') {
      debouncedMutationProcessor.cancel();
    }
    debouncedMutationProcessor = null;

    if (mutationObserver) {
      try {
        mutationObserver.disconnect();
      } catch (error) {
        logError('Failed to disconnect MutationObserver', error);
      }
      mutationObserver = null;
    }

    try {
      if (typeof global.removeEventListener === 'function') {
        if (boundOnPopState) {
          global.removeEventListener('popstate', boundOnPopState);
        }
        if (boundOnHashChange) {
          global.removeEventListener('hashchange', boundOnHashChange);
        }
        if (boundOnLoad) {
          global.removeEventListener('load', boundOnLoad);
        }
      }
    } catch (error) {
      logError('Failed to remove window listeners', error);
    }

    try {
      if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
        if (boundOnDomContentLoaded) {
          document.removeEventListener('DOMContentLoaded', boundOnDomContentLoaded);
        }
        if (boundOnReadyStateChange) {
          document.removeEventListener('readystatechange', boundOnReadyStateChange);
        }
      }
    } catch (error) {
      logError('Failed to remove document listeners', error);
    }

    boundOnPopState = null;
    boundOnHashChange = null;
    boundOnLoad = null;
    boundOnDomContentLoaded = null;
    boundOnReadyStateChange = null;

    restoreHistoryMethods();
  }

  const PointFlowNavigationDetector = {
    isMonitoring: false,
    start: start,
    stop: stop,
    isSignificantMutation: isSignificantMutation,
    debounce: debounce,
    getCurrentPageState: getCurrentPageState,
  };

  // Stop any previously loaded instance cleanly before replacing.
  try {
    if (
      global.PointFlowNavigationDetector &&
      typeof global.PointFlowNavigationDetector.stop === 'function'
    ) {
      global.PointFlowNavigationDetector.stop();
    }
  } catch (_) {
    // Ignore cleanup errors on prior instance.
  }

  global.PointFlowNavigationDetector = PointFlowNavigationDetector;
})(typeof window !== 'undefined' ? window : globalThis);
