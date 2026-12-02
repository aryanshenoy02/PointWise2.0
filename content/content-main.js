/**
 * PointFlow Content Script Orchestrator
 * Coordinates DOM extraction, ad detection, element highlighting, pointer guidance,
 * navigation detection, click tracking, and safe auto-clicking.
 */
(function () {
  'use strict';

  // Prevent duplicate initialization if script is injected multiple times
  if (window.PointFlowContentMain && window.PointFlowContentMain._initialized) {
    return;
  }

  const LOG_PREFIX = '[PointFlow ContentMain]';
  const NAVIGATION_SETTLE_DELAY_MS = 800;
  const MIN_AUTO_CLICK_CONFIDENCE = 0.7;

  const PAYMENT_BUTTON_PATTERNS = [
    /\bpay\b/i,
    /\bsubmit\s+payment\b/i,
    /\bconfirm\s+purchase\b/i,
    /\btransfer\b/i
  ];

  let activeClickHandler = null;
  let activeClickElement = null;
  let navigationTimerId = null;

  /**
   * Safely sends a message to the Chrome extension background script.
   * Handles both callback-based and Promise-based chrome.runtime.sendMessage.
   * @param {Object} payload
   * @returns {Promise<*>}
   */
  async function sendToBackground(payload) {
    try {
      if (typeof chrome === 'undefined' || !chrome.runtime || !chrome.runtime.sendMessage) {
        console.warn(LOG_PREFIX, 'chrome.runtime.sendMessage is unavailable');
        return null;
      }

      const result = chrome.runtime.sendMessage(payload);
      if (result && typeof result.then === 'function') {
        return await result;
      }
      return result;
    } catch (error) {
      console.error(LOG_PREFIX, 'Failed to send message to background:', payload?.type, error);
      return null;
    }
  }

  /**
   * Looks up a DOM element from PointFlowDOMExtractor.elementMap by index.
   * Supports both Map and plain Object elementMap representations.
   * @param {number|string} elementIndex
   * @returns {Element|null}
   */
  function getElementByIndex(elementIndex) {
    try {
      const extractor = window.PointFlowDOMExtractor;
      if (!extractor || !extractor.elementMap) {
        return null;
      }

      const map = extractor.elementMap;
      if (map instanceof Map) {
        return map.get(elementIndex) || map.get(Number(elementIndex)) || null;
      }

      return map[elementIndex] || map[String(elementIndex)] || null;
    } catch (error) {
      console.error(LOG_PREFIX, 'Error looking up element index:', elementIndex, error);
      return null;
    }
  }

  /**
   * Extracts page context and serialized elements via PointFlowDOMExtractor
   * and runs PointFlowAdDetector if available.
   * @returns {{ pageContext: Object, elements: Array, adResults: * }}
   */
  function extractAndAnalyzePage() {
    const extractor = window.PointFlowDOMExtractor;
    if (!extractor) {
      throw new Error('PointFlowDOMExtractor is not loaded');
    }

    let extracted = null;
    if (typeof extractor.extractInteractiveElements === 'function') {
      extracted = extractor.extractInteractiveElements();
    } else if (typeof extractor.extract === 'function') {
      extracted = extractor.extract();
    } else if (typeof extractor.extractPageData === 'function') {
      extracted = extractor.extractPageData();
    } else if (typeof extractor.extractElements === 'function') {
      extracted = extractor.extractElements();
    } else {
      throw new Error('PointFlowDOMExtractor has no supported extraction method');
    }

    let pageContext = extracted?.pageContext || null;
    if (!pageContext && typeof extractor.getPageContext === 'function') {
      pageContext = extractor.getPageContext();
    }
    if (!pageContext) {
      pageContext = {
        url: window.location.href,
        title: document.title,
        viewport: {
          width: window.innerWidth,
          height: window.innerHeight
        },
        scrollY: window.scrollY
      };
    }

    let elements = Array.isArray(extracted)
      ? extracted
      : (extracted?.elements || extracted?.serializedElements || []);

    if (typeof extractor.serializeElements === 'function' && (!Array.isArray(elements) || elements.length === 0)) {
      elements = extractor.serializeElements();
    }

    let adResults = null;
    const adDetector = window.PointFlowAdDetector;
    if (adDetector && Array.isArray(elements) && elements.length > 0) {
      try {
        if (typeof adDetector.analyzeMultipleElements === 'function') {
          const analyzed = adDetector.analyzeMultipleElements(elements, pageContext.url || window.location.href);
          adResults = {
            total: analyzed.length,
            blockedCount: analyzed.filter((item) => item.isAd || !item.isSafeToProceed).length
          };
          elements = analyzed
            .filter((item) => item.isSafeToProceed && !item.isAd)
            .map((item) => item.element);
        } else if (typeof adDetector.detectAds === 'function') {
          adResults = adDetector.detectAds(elements);
        } else if (typeof adDetector.detect === 'function') {
          adResults = adDetector.detect(elements);
        } else if (typeof adDetector.filterAds === 'function') {
          const filtered = adDetector.filterAds(elements);
          if (Array.isArray(filtered)) {
            elements = filtered;
          }
          adResults = { filtered: true };
        } else if (typeof adDetector.analyze === 'function') {
          adResults = adDetector.analyze(elements);
        }
      } catch (adError) {
        console.warn(LOG_PREFIX, 'PointFlowAdDetector encountered an error:', adError);
      }
    }

    return {
      pageContext,
      elements,
      adResults
    };
  }

  /**
   * Removes active highlight, pointer, and tracked click listener.
   */
  function clearVisualGuidance() {
    try {
      if (activeClickElement && activeClickHandler) {
        activeClickElement.removeEventListener('click', activeClickHandler, true);
      }
    } catch (error) {
      console.warn(LOG_PREFIX, 'Error removing click listener:', error);
    } finally {
      activeClickHandler = null;
      activeClickElement = null;
    }

    try {
      const highlighter = window.PointFlowHighlighter;
      if (highlighter) {
        if (typeof highlighter.clear === 'function') {
          highlighter.clear();
        } else if (typeof highlighter.removeHighlight === 'function') {
          highlighter.removeHighlight();
        } else if (typeof highlighter.hide === 'function') {
          highlighter.hide();
        }
      }
    } catch (error) {
      console.warn(LOG_PREFIX, 'Error clearing PointFlowHighlighter:', error);
    }

    try {
      const pointer = window.PointFlowPointer;
      if (pointer) {
        if (typeof pointer.hide === 'function') {
          pointer.hide();
        } else if (typeof pointer.clear === 'function') {
          pointer.clear();
        } else if (typeof pointer.remove === 'function') {
          pointer.remove();
        }
      }
    } catch (error) {
      console.warn(LOG_PREFIX, 'Error hiding PointFlowPointer:', error);
    }

    PointFlowContentMain.highlightedElement = null;
  }

  /**
   * Applies highlight and pointer guidance to a target element.
   * @param {Element} element
   * @param {string} instruction
   * @param {string} reason
   */
  function showElementGuidance(element, instruction, reason) {
    const highlighter = window.PointFlowHighlighter;
    if (highlighter) {
      if (typeof highlighter.highlight === 'function') {
        highlighter.highlight(element, { instruction, reason });
      } else if (typeof highlighter.highlightElement === 'function') {
        highlighter.highlightElement(element, instruction, reason);
      } else if (typeof highlighter.show === 'function') {
        highlighter.show(element, { instruction, reason });
      }
    }

    const pointer = window.PointFlowPointer;
    if (pointer) {
      if (typeof pointer.pointTo === 'function') {
        pointer.pointTo(element, instruction, reason);
      } else if (typeof pointer.show === 'function') {
        pointer.show(element, { instruction, reason });
      } else if (typeof pointer.moveTo === 'function') {
        pointer.moveTo(element);
      }
    }
  }

  /**
   * Extracts a readable label/text snippet from a DOM element.
   * @param {Element} element
   * @returns {string}
   */
  function getElementReadableText(element) {
    if (!element) {
      return '';
    }
    const parts = [
      element.innerText,
      element.textContent,
      element.value,
      element.getAttribute?.('aria-label'),
      element.getAttribute?.('title'),
      element.getAttribute?.('placeholder'),
      element.getAttribute?.('alt'),
      element.getAttribute?.('name')
    ];
    return parts
      .filter((part) => typeof part === 'string' && part.trim().length > 0)
      .map((part) => part.trim())
      .join(' ')
      .slice(0, 300);
  }

  /**
   * Attaches a one-time click tracking listener on the highlighted element.
   * @param {Element} element
   * @param {number|string} elementIndex
   * @param {string} instruction
   * @param {string} reason
   */
  function attachClickTracker(element, elementIndex, instruction, reason) {
    activeClickElement = element;
    activeClickHandler = function () {
      try {
        const entry = {
          type: 'user_click',
          step: PointFlowContentMain.currentStep,
          elementIndex,
          tagName: element.tagName?.toLowerCase() || '',
          text: getElementReadableText(element),
          instruction: instruction || '',
          reason: reason || '',
          url: window.location.href,
          timestamp: Date.now()
        };

        PointFlowContentMain.navigationHistory.push(entry);
        clearVisualGuidance();

        sendToBackground({
          type: 'USER_CLICKED',
          goal: PointFlowContentMain.currentGoal,
          step: entry.step,
          elementIndex,
          elementInfo: {
            tagName: entry.tagName,
            text: entry.text,
            id: element.id || '',
            href: element.getAttribute?.('href') || ''
          },
          url: entry.url,
          timestamp: entry.timestamp
        });
      } catch (error) {
        console.error(LOG_PREFIX, 'Error handling tracked element click:', error);
      }
    };

    element.addEventListener('click', activeClickHandler, true);
  }

  /**
   * Callback invoked by PointFlowNavigationDetector when page/URL/DOM navigation occurs.
   * Waits 800ms to let the page settle, then re-extracts, re-analyzes, and sends to background.
   */
  function handleNavigationDetected(navigationInfo) {
    try {
      if (!PointFlowContentMain.isActive) {
        return;
      }

      if (navigationTimerId !== null) {
        clearTimeout(navigationTimerId);
        navigationTimerId = null;
      }

      navigationTimerId = setTimeout(async () => {
        navigationTimerId = null;

        try {
          if (!PointFlowContentMain.isActive) {
            return;
          }

          clearVisualGuidance();

          const { pageContext, elements, adResults } = extractAndAnalyzePage();
          await sendToBackground({
            type: 'ANALYZE_PAGE',
            goal: PointFlowContentMain.currentGoal,
            currentStep: PointFlowContentMain.currentStep,
            pageContext,
            elements,
            adResults,
            navigationHistory: PointFlowContentMain.navigationHistory,
            navigationInfo: navigationInfo || null,
            isNavigationChange: true
          });
        } catch (error) {
          console.error(LOG_PREFIX, 'Error re-analyzing page after navigation:', error);
        }
      }, NAVIGATION_SETTLE_DELAY_MS);
    } catch (error) {
      console.error(LOG_PREFIX, 'Error in navigation detection callback:', error);
    }
  }

  /**
   * Starts the PointFlowNavigationDetector with the navigation callback.
   */
  function startNavigationDetector() {
    try {
      const detector = window.PointFlowNavigationDetector;
      if (!detector) {
        console.warn(LOG_PREFIX, 'PointFlowNavigationDetector is not loaded');
        return;
      }

      if (typeof detector.start === 'function') {
        detector.start(handleNavigationDetected);
      } else if (typeof detector.init === 'function') {
        detector.init(handleNavigationDetected);
      } else if (typeof detector.onNavigate === 'function') {
        detector.onNavigate(handleNavigationDetected);
      }
    } catch (error) {
      console.error(LOG_PREFIX, 'Error starting navigation detector:', error);
    }
  }

  /**
   * Stops the PointFlowNavigationDetector and clears any pending navigation timer.
   */
  function stopNavigationDetector() {
    if (navigationTimerId !== null) {
      clearTimeout(navigationTimerId);
      navigationTimerId = null;
    }

    try {
      const detector = window.PointFlowNavigationDetector;
      if (!detector) {
        return;
      }

      if (typeof detector.stop === 'function') {
        detector.stop();
      } else if (typeof detector.destroy === 'function') {
        detector.destroy();
      }
    } catch (error) {
      console.warn(LOG_PREFIX, 'Error stopping navigation detector:', error);
    }
  }

  /**
   * Evaluates whether an element is safe to auto-click.
   * Rejects password fields, payment buttons, file uploads, and low confidence (<0.7).
   * @param {Element|null} element
   * @param {number} [confidence]
   * @returns {{ safe: boolean, reason?: string }}
   */
  function isSafeToAutoClick(element, confidence) {
    try {
      if (typeof confidence === 'number' && confidence < MIN_AUTO_CLICK_CONFIDENCE) {
        return {
          safe: false,
          reason: `Confidence too low (${confidence} < ${MIN_AUTO_CLICK_CONFIDENCE})`
        };
      }

      if (!element || !(element instanceof Element) || !element.isConnected) {
        return {
          safe: false,
          reason: 'Target element is missing or detached from DOM'
        };
      }

      if (element.disabled) {
        return {
          safe: false,
          reason: 'Target element is disabled'
        };
      }

      const tagName = element.tagName.toLowerCase();
      const inputType = (element.getAttribute('type') || '').toLowerCase();

      // Reject password fields
      if (tagName === 'input' && inputType === 'password') {
        return {
          safe: false,
          reason: 'Auto-click blocked on password field'
        };
      }
      const autocomplete = (element.getAttribute('autocomplete') || '').toLowerCase();
      if (autocomplete.includes('password')) {
        return {
          safe: false,
          reason: 'Auto-click blocked on password-related field'
        };
      }

      // Reject file uploads
      if (tagName === 'input' && inputType === 'file') {
        return {
          safe: false,
          reason: 'Auto-click blocked on file upload input'
        };
      }

      // Reject payment buttons
      const textToInspect = getElementReadableText(element);
      for (const pattern of PAYMENT_BUTTON_PATTERNS) {
        if (pattern.test(textToInspect)) {
          return {
            safe: false,
            reason: `Auto-click blocked on payment-related action ("${textToInspect.slice(0, 60)}")`
          };
        }
      }

      return { safe: true };
    } catch (error) {
      console.error(LOG_PREFIX, 'Error during auto-click safety check:', error);
      return {
        safe: false,
        reason: 'Safety check failed with an unexpected error'
      };
    }
  }

  /**
   * Handles START_NAVIGATION message.
   * @param {Object} message
   * @returns {Promise<Object>}
   */
  async function handleStartNavigation(message) {
    clearVisualGuidance();
    stopNavigationDetector();

    PointFlowContentMain.isActive = true;
    PointFlowContentMain.currentGoal = message.goal || '';
    PointFlowContentMain.currentStep = 0;
    PointFlowContentMain.highlightedElement = null;
    PointFlowContentMain.navigationHistory = [];

    const { pageContext, elements, adResults } = extractAndAnalyzePage();
    startNavigationDetector();

    await sendToBackground({
      type: 'ANALYZE_PAGE',
      goal: PointFlowContentMain.currentGoal,
      currentStep: PointFlowContentMain.currentStep,
      pageContext,
      elements,
      adResults,
      navigationHistory: PointFlowContentMain.navigationHistory
    });

    return {
      success: true,
      elementCount: Array.isArray(elements) ? elements.length : 0
    };
  }

  /**
   * Handles HIGHLIGHT_ELEMENT message.
   * @param {Object} message
   * @returns {Object}
   */
  function handleHighlightElement(message) {
    const elementIndex = message.elementIndex;
    const instruction = message.instruction || '';
    const reason = message.reason || message.reasoning || '';
    clearVisualGuidance();

    const element = getElementByIndex(elementIndex);
    if (!element) {
      return {
        success: false,
        error: `Element not found for index ${elementIndex}`
      };
    }

    PointFlowContentMain.currentStep += 1;
    PointFlowContentMain.highlightedElement = element;

    showElementGuidance(element, instruction, reason);
    attachClickTracker(element, elementIndex, instruction, reason);

    return {
      success: true,
      elementIndex,
      step: PointFlowContentMain.currentStep
    };
  }

  /**
   * Handles SHOW_CHOICES message.
   * Maps choice indices to elements and renders them via PointFlowHighlighter.showMultipleChoices().
   * @param {Object} message
   * @returns {Promise<Object>}
   */
  async function handleShowChoices(message) {
    const choices = Array.isArray(message.choices) ? message.choices : [];
    clearVisualGuidance();

    const mappedChoices = choices
      .map((choice) => {
        const isObject = choice !== null && typeof choice === 'object';
        const elementIndex = isObject ? (choice.elementIndex ?? choice.index) : choice;
        const element = getElementByIndex(elementIndex);
        if (!element) {
          return null;
        }
        return {
          ...(isObject ? choice : {}),
          elementIndex,
          element
        };
      })
      .filter(Boolean);

    if (mappedChoices.length === 0) {
      return {
        success: false,
        error: 'No valid elements found for provided choices'
      };
    }

    const highlighter = window.PointFlowHighlighter;
    if (!highlighter || typeof highlighter.showMultipleChoices !== 'function') {
      return {
        success: false,
        error: 'PointFlowHighlighter.showMultipleChoices is unavailable'
      };
    }

    const onChoiceSelected = (selected) => {
      try {
        const selectedIndex =
          selected && typeof selected === 'object'
            ? (selected.elementIndex ?? selected.index)
            : selected;

        PointFlowContentMain.navigationHistory.push({
          type: 'choice_selected',
          step: PointFlowContentMain.currentStep,
          elementIndex: selectedIndex,
          choice: selected,
          url: window.location.href,
          timestamp: Date.now()
        });

        clearVisualGuidance();

        sendToBackground({
          type: 'CHOICE_SELECTED',
          goal: PointFlowContentMain.currentGoal,
          step: PointFlowContentMain.currentStep,
          elementIndex: selectedIndex,
          choice: selected,
          url: window.location.href
        });
      } catch (error) {
        console.error(LOG_PREFIX, 'Error sending selected choice to background:', error);
      }
    };

    const result = highlighter.showMultipleChoices(mappedChoices, onChoiceSelected);
    if (result && typeof result.then === 'function') {
      result.then((selected) => {
        if (selected !== undefined && selected !== null) {
          onChoiceSelected(selected);
        }
      }).catch((error) => {
        console.error(LOG_PREFIX, 'showMultipleChoices promise rejected:', error);
      });
    }

    return {
      success: true,
      choiceCount: mappedChoices.length
    };
  }

  /**
   * Handles STOP_NAVIGATION message.
   * Cleans up highlights, pointer, click listeners, nav detector, and resets state.
   * @returns {Object}
   */
  function handleStopNavigation() {
    clearVisualGuidance();
    stopNavigationDetector();

    PointFlowContentMain.isActive = false;
    PointFlowContentMain.currentGoal = null;
    PointFlowContentMain.currentStep = 0;
    PointFlowContentMain.highlightedElement = null;
    PointFlowContentMain.navigationHistory = [];

    return { success: true };
  }

  /**
   * Handles AUTO_CLICK message.
   * @param {Object} message
   * @returns {Object}
   */
  function handleAutoClick(message) {
    const { elementIndex, confidence } = message;
    const element = getElementByIndex(elementIndex);
    const safety = isSafeToAutoClick(element, confidence);

    if (!safety.safe) {
      console.warn(LOG_PREFIX, 'AUTO_CLICK blocked:', safety.reason, { elementIndex });
      return {
        success: false,
        clicked: false,
        blocked: true,
        reason: safety.reason,
        elementIndex
      };
    }

    clearVisualGuidance();
    PointFlowContentMain.currentStep += 1;
    PointFlowContentMain.navigationHistory.push({
      type: 'auto_click',
      step: PointFlowContentMain.currentStep,
      elementIndex,
      tagName: element.tagName?.toLowerCase() || '',
      text: getElementReadableText(element),
      url: window.location.href,
      timestamp: Date.now()
    });

    element.click();

    return {
      success: true,
      clicked: true,
      elementIndex,
      step: PointFlowContentMain.currentStep
    };
  }

  /**
   * Handles GET_PAGE_DATA message.
   * @returns {Object}
   */
  function handleGetPageData() {
    const { pageContext, elements, adResults } = extractAndAnalyzePage();
    return {
      success: true,
      pageContext,
      elements,
      adResults
    };
  }

  /**
   * Main Chrome runtime message listener.
   * @param {Object} message
   * @param {Object} sender
   * @param {Function} sendResponse
   * @returns {boolean}
   */
  function onMessage(message, sender, sendResponse) {
    if (!message || !message.type) {
      return false;
    }

    try {
      switch (message.type) {
        case 'PING': {
          sendResponse({
            status: 'alive',
            isActive: PointFlowContentMain.isActive,
            currentGoal: PointFlowContentMain.currentGoal,
            currentStep: PointFlowContentMain.currentStep
          });
          return false;
        }

        case 'START_NAVIGATION': {
          handleStartNavigation(message)
            .then((res) => sendResponse(res))
            .catch((error) => {
              console.error(LOG_PREFIX, 'START_NAVIGATION failed:', error);
              sendResponse({ success: false, error: error.message });
            });
          return true;
        }

        case 'HIGHLIGHT_ELEMENT': {
          sendResponse(handleHighlightElement(message));
          return false;
        }

        case 'SHOW_CHOICES': {
          handleShowChoices(message)
            .then((res) => sendResponse(res))
            .catch((error) => {
              console.error(LOG_PREFIX, 'SHOW_CHOICES failed:', error);
              sendResponse({ success: false, error: error.message });
            });
          return true;
        }

        case 'STOP_NAVIGATION': {
          sendResponse(handleStopNavigation());
          return false;
        }

        case 'AUTO_CLICK': {
          sendResponse(handleAutoClick(message));
          return false;
        }

        case 'GET_PAGE_DATA': {
          sendResponse(handleGetPageData());
          return false;
        }

        default:
          return false;
      }
    } catch (error) {
      console.error(LOG_PREFIX, `Error handling message "${message.type}":`, error);
      try {
        sendResponse({ success: false, error: error.message });
      } catch (responseError) {
        console.error(LOG_PREFIX, 'Failed to send error response:', responseError);
      }
      return false;
    }
  }

  const PointFlowContentMain = {
    _initialized: true,
    isActive: false,
    currentGoal: null,
    currentStep: 0,
    highlightedElement: null,
    navigationHistory: [],
    isSafeToAutoClick,
    cleanup: handleStopNavigation,
    onMessage
  };

  window.PointFlowContentMain = PointFlowContentMain;

  try {
    if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage) {
      chrome.runtime.onMessage.addListener(onMessage);
    }

    sendToBackground({
      type: 'CONTENT_SCRIPT_READY',
      url: window.location.href,
      title: document.title
    });
  } catch (error) {
    console.error(LOG_PREFIX, 'Initialization error:', error);
  }
})();
