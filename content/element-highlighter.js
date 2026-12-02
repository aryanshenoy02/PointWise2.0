(function (global) {
  'use strict';

  const STYLE_ID = 'pointflow-highlighter-styles';
  const HIGHLIGHT_CLASS = 'pointflow-highlight';
  const FADE_DURATION_MS = 200;
  const VIEWPORT_MARGIN = 10;
  const TOOLTIP_GAP = 12;

  const createdElements = [];
  const highlightedElements = new Set();

  let styleElement = null;
  let activeOverlay = null;
  let activeTooltips = [];
  let activeChoicesPanel = null;
  let activeChoicesResolve = null;
  let activeChoicesCleanup = null;
  let activeHighlightId = 0;
  let repositionRafId = null;
  let listenersAttached = false;
  const pendingTimers = new Set();
  const pendingScrollCleanups = new Set();

  function trackTimeout(fn, delay) {
    const id = global.setTimeout(() => {
      pendingTimers.delete(id);
      fn();
    }, delay);
    pendingTimers.add(id);
    return id;
  }

  function clearAllTimers() {
    pendingTimers.forEach((id) => global.clearTimeout(id));
    pendingTimers.clear();
  }

  function createEl(tag, options = {}) {
    const el = document.createElement(tag);
    el.setAttribute('data-pointflow', 'true');

    if (options.id) {
      el.id = options.id;
    }
    if (options.className) {
      el.className = options.className;
    }
    if (options.text !== undefined && options.text !== null) {
      el.textContent = String(options.text);
    }
    if (options.attrs) {
      Object.entries(options.attrs).forEach(([key, value]) => {
        el.setAttribute(key, String(value));
      });
    }

    createdElements.push(el);
    return el;
  }

  function untrackDetachedElements() {
    for (let i = createdElements.length - 1; i >= 0; i -= 1) {
      if (!createdElements[i].isConnected) {
        createdElements.splice(i, 1);
      }
    }
  }

  function getContainer() {
    return document.body || document.documentElement;
  }

  function ensureStyles() {
    if (styleElement && styleElement.isConnected) {
      return styleElement;
    }

    const existing = document.getElementById(STYLE_ID);
    if (existing) {
      styleElement = existing;
      styleElement.setAttribute('data-pointflow', 'true');
      if (!createdElements.includes(styleElement)) {
        createdElements.push(styleElement);
      }
      return styleElement;
    }

    const style = createEl('style', { id: STYLE_ID });
    style.textContent = `
      .${HIGHLIGHT_CLASS} {
        outline: 3px solid #6366f1 !important;
        outline-offset: 3px !important;
        box-shadow: 0 0 0 6px rgba(99, 102, 241, 0.22), 0 0 22px rgba(99, 102, 241, 0.45) !important;
        transition: outline-color 0.2s ease, box-shadow 0.2s ease;
      }

      .pointflow-overlay {
        position: fixed;
        inset: 0;
        width: 100vw;
        height: 100vh;
        background: rgba(15, 23, 42, 0.42);
        z-index: 2147483640;
        pointer-events: none;
        opacity: 0;
        transition: opacity ${FADE_DURATION_MS}ms ease;
      }

      .pointflow-overlay.pointflow-visible {
        opacity: 1;
      }

      .pointflow-overlay.pointflow-fade-out {
        opacity: 0;
      }

      .pointflow-tooltip {
        position: fixed;
        z-index: 2147483645;
        max-width: 320px;
        min-width: 180px;
        padding: 12px 14px;
        border-radius: 10px;
        background: #0f172a;
        color: #f8fafc;
        box-shadow: 0 10px 28px rgba(0, 0, 0, 0.32), 0 0 0 1px rgba(255, 255, 255, 0.14);
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        font-size: 13px;
        line-height: 1.45;
        pointer-events: none;
        box-sizing: border-box;
        opacity: 0;
        transition: opacity ${FADE_DURATION_MS}ms ease;
      }

      .pointflow-tooltip.pointflow-visible {
        opacity: 1;
      }

      .pointflow-tooltip.pointflow-fade-out {
        opacity: 0;
      }

      .pointflow-tooltip-action {
        display: block;
        font-weight: 600;
        font-size: 14px;
        color: #ffffff;
        margin: 0 0 4px 0;
      }

      .pointflow-tooltip-reason {
        margin: 0;
        font-size: 12.5px;
        color: #cbd5e1;
      }

      .pointflow-choices-panel {
        position: fixed;
        top: 20px;
        right: 20px;
        z-index: 2147483646;
        width: 340px;
        max-width: calc(100vw - 40px);
        max-height: calc(100vh - 40px);
        overflow-y: auto;
        background: #0f172a;
        color: #f8fafc;
        border-radius: 12px;
        padding: 14px;
        box-shadow: 0 16px 40px rgba(0, 0, 0, 0.36), 0 0 0 1px rgba(255, 255, 255, 0.14);
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        box-sizing: border-box;
        opacity: 0;
        transition: opacity ${FADE_DURATION_MS}ms ease;
      }

      .pointflow-choices-panel.pointflow-visible {
        opacity: 1;
      }

      .pointflow-choices-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        margin-bottom: 10px;
      }

      .pointflow-choices-title {
        font-size: 13.5px;
        font-weight: 600;
        color: #ffffff;
        margin: 0;
      }

      .pointflow-choices-close {
        background: transparent;
        border: none;
        color: #94a3b8;
        font-size: 18px;
        line-height: 1;
        cursor: pointer;
        padding: 2px 6px;
        border-radius: 6px;
      }

      .pointflow-choices-close:hover {
        color: #ffffff;
        background: rgba(255, 255, 255, 0.1);
      }

      .pointflow-choices-list {
        display: flex;
        flex-direction: column;
        gap: 8px;
      }

      .pointflow-choice-item {
        display: block;
        width: 100%;
        text-align: left;
        background: rgba(255, 255, 255, 0.06);
        border: 1px solid rgba(255, 255, 255, 0.1);
        border-radius: 8px;
        padding: 10px 12px;
        color: #f8fafc;
        cursor: pointer;
        font-family: inherit;
        box-sizing: border-box;
        transition: background 0.15s ease, border-color 0.15s ease;
      }

      .pointflow-choice-item:hover,
      .pointflow-choice-item:focus-visible {
        background: rgba(99, 102, 241, 0.22);
        border-color: #818cf8;
        outline: none;
      }

      .pointflow-choice-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        margin-bottom: 4px;
      }

      .pointflow-choice-title {
        font-size: 13.5px;
        font-weight: 600;
        color: #ffffff;
      }

      .pointflow-choice-confidence {
        font-size: 11px;
        font-weight: 600;
        color: #c7d2fe;
        background: rgba(99, 102, 241, 0.28);
        padding: 2px 7px;
        border-radius: 999px;
        white-space: nowrap;
      }

      .pointflow-choice-description {
        margin: 0;
        font-size: 12px;
        line-height: 1.4;
        color: #cbd5e1;
      }
    `;

    const head = document.head || document.documentElement;
    if (head) {
      head.appendChild(style);
    }
    styleElement = style;
    return style;
  }

  function clamp(value, min, max) {
    if (max < min) {
      return min;
    }
    return Math.min(Math.max(value, min), max);
  }

  function positionTooltip(tooltip, element) {
    if (!tooltip || !tooltip.isConnected || !element || !element.isConnected) {
      return;
    }

    const elRect = element.getBoundingClientRect();
    const tipRect = tooltip.getBoundingClientRect();
    const vw = global.innerWidth || document.documentElement.clientWidth || 0;
    const vh = global.innerHeight || document.documentElement.clientHeight || 0;

    const centeredLeft = clamp(
      elRect.left + (elRect.width - tipRect.width) / 2,
      VIEWPORT_MARGIN,
      vw - tipRect.width - VIEWPORT_MARGIN
    );
    const centeredTop = clamp(
      elRect.top + (elRect.height - tipRect.height) / 2,
      VIEWPORT_MARGIN,
      vh - tipRect.height - VIEWPORT_MARGIN
    );

    const aboveTop = elRect.top - tipRect.height - TOOLTIP_GAP;
    const belowTop = elRect.bottom + TOOLTIP_GAP;
    const rightLeft = elRect.right + TOOLTIP_GAP;
    const leftLeft = elRect.left - tipRect.width - TOOLTIP_GAP;

    let top;
    let left;
    let placement;

    if (aboveTop >= VIEWPORT_MARGIN) {
      top = aboveTop;
      left = centeredLeft;
      placement = 'top';
    } else if (belowTop + tipRect.height <= vh - VIEWPORT_MARGIN) {
      top = belowTop;
      left = centeredLeft;
      placement = 'bottom';
    } else if (rightLeft + tipRect.width <= vw - VIEWPORT_MARGIN) {
      top = centeredTop;
      left = rightLeft;
      placement = 'right';
    } else if (leftLeft >= VIEWPORT_MARGIN) {
      top = centeredTop;
      left = leftLeft;
      placement = 'left';
    } else {
      top = clamp(aboveTop, VIEWPORT_MARGIN, vh - tipRect.height - VIEWPORT_MARGIN);
      left = centeredLeft;
      placement = 'clamped';
    }

    tooltip.style.top = `${Math.round(top)}px`;
    tooltip.style.left = `${Math.round(left)}px`;
    tooltip.setAttribute('data-placement', placement);
  }

  function repositionAllTooltips() {
    for (let i = activeTooltips.length - 1; i >= 0; i -= 1) {
      const entry = activeTooltips[i];
      if (!entry.tooltip.isConnected || !entry.element.isConnected) {
        activeTooltips.splice(i, 1);
        continue;
      }
      positionTooltip(entry.tooltip, entry.element);
    }

    if (activeTooltips.length === 0) {
      detachRepositionListeners();
    }
  }

  function onViewportChange() {
    if (repositionRafId !== null) {
      return;
    }
    repositionRafId = global.requestAnimationFrame(() => {
      repositionRafId = null;
      repositionAllTooltips();
    });
  }

  function attachRepositionListeners() {
    if (listenersAttached) {
      return;
    }
    global.addEventListener('resize', onViewportChange, { passive: true });
    global.addEventListener('scroll', onViewportChange, { passive: true, capture: true });
    listenersAttached = true;
  }

  function detachRepositionListeners() {
    if (!listenersAttached) {
      return;
    }
    global.removeEventListener('resize', onViewportChange);
    global.removeEventListener('scroll', onViewportChange, { capture: true });
    listenersAttached = false;
    if (repositionRafId !== null) {
      global.cancelAnimationFrame(repositionRafId);
      repositionRafId = null;
    }
  }

  function fadeOutAndRemove(el) {
    if (!el) {
      return;
    }
    el.classList.remove('pointflow-visible');
    el.classList.add('pointflow-fade-out');

    trackTimeout(() => {
      if (el.parentNode) {
        el.parentNode.removeChild(el);
      }
      untrackDetachedElements();
    }, FADE_DURATION_MS + 20);
  }

  function clearHighlightClasses() {
    highlightedElements.forEach((el) => {
      if (el && el.classList) {
        el.classList.remove(HIGHLIGHT_CLASS);
      }
    });
    highlightedElements.clear();

    document.querySelectorAll(`.${HIGHLIGHT_CLASS}`).forEach((el) => {
      el.classList.remove(HIGHLIGHT_CLASS);
    });
  }

  function hidePointer() {
    const pointer = global.PointFlowPointer;
    if (!pointer) {
      return;
    }
    if (typeof pointer.hide === 'function') {
      pointer.hide();
    } else if (typeof pointer.remove === 'function') {
      pointer.remove();
    } else if (typeof pointer.cleanup === 'function') {
      pointer.cleanup();
    }
  }

  function scrollToElement(element) {
    if (!element || typeof element.scrollIntoView !== 'function') {
      return Promise.resolve();
    }

    return new Promise((resolve) => {
      let settled = false;
      let idleTimer = null;
      let maxTimer = null;

      function finish() {
        if (settled) {
          return;
        }
        settled = true;
        pendingScrollCleanups.delete(finish);
        global.removeEventListener('scroll', onScroll, { capture: true });
        global.removeEventListener('scrollend', finish, { capture: true });
        if (idleTimer !== null) {
          global.clearTimeout(idleTimer);
          pendingTimers.delete(idleTimer);
        }
        if (maxTimer !== null) {
          global.clearTimeout(maxTimer);
          pendingTimers.delete(maxTimer);
        }
        resolve();
      }

      pendingScrollCleanups.add(finish);

      function onScroll() {
        if (idleTimer !== null) {
          global.clearTimeout(idleTimer);
          pendingTimers.delete(idleTimer);
        }
        idleTimer = trackTimeout(finish, 120);
      }

      global.addEventListener('scroll', onScroll, { passive: true, capture: true });
      global.addEventListener('scrollend', finish, { passive: true, capture: true });

      idleTimer = trackTimeout(finish, 160);
      maxTimer = trackTimeout(finish, 900);

      try {
        element.scrollIntoView({
          behavior: 'smooth',
          block: 'center',
          inline: 'nearest'
        });
      } catch (err) {
        element.scrollIntoView(true);
        finish();
      }
    });
  }

  function showTooltip(element, instruction, reason) {
    if (!element || !element.getBoundingClientRect) {
      return null;
    }

    ensureStyles();

    const tooltip = createEl('div', {
      className: 'pointflow-tooltip',
      attrs: { role: 'status' }
    });

    const actionSpan = createEl('span', {
      className: 'pointflow-tooltip-action',
      text: instruction || ''
    });

    const reasonP = createEl('p', {
      className: 'pointflow-tooltip-reason',
      text: reason || ''
    });

    if (!reason) {
      reasonP.style.display = 'none';
    }

    tooltip.appendChild(actionSpan);
    tooltip.appendChild(reasonP);

    const container = getContainer();
    if (container) {
      container.appendChild(tooltip);
    }

    positionTooltip(tooltip, element);
    activeTooltips.push({ tooltip, element });
    attachRepositionListeners();

    global.requestAnimationFrame(() => {
      if (tooltip.isConnected && !tooltip.classList.contains('pointflow-fade-out')) {
        tooltip.classList.add('pointflow-visible');
      }
    });

    return tooltip;
  }

  function showOverlay() {
    ensureStyles();

    if (activeOverlay && activeOverlay.isConnected && !activeOverlay.classList.contains('pointflow-fade-out')) {
      return activeOverlay;
    }

    const overlay = createEl('div', {
      className: 'pointflow-overlay',
      attrs: { 'aria-hidden': 'true' }
    });

    const container = getContainer();
    if (container) {
      container.appendChild(overlay);
    }

    activeOverlay = overlay;

    global.requestAnimationFrame(() => {
      if (overlay.isConnected && !overlay.classList.contains('pointflow-fade-out')) {
        overlay.classList.add('pointflow-visible');
      }
    });

    return overlay;
  }

  function removeHighlight() {
    activeHighlightId += 1;
    clearHighlightClasses();

    if (activeTooltips.length > 0) {
      const tooltipsToRemove = activeTooltips.splice(0, activeTooltips.length);
      tooltipsToRemove.forEach(({ tooltip }) => fadeOutAndRemove(tooltip));
    }
    detachRepositionListeners();

    if (activeOverlay) {
      const overlayToRemove = activeOverlay;
      activeOverlay = null;
      fadeOutAndRemove(overlayToRemove);
    }

    hidePointer();
  }

  function highlightElement(element, instruction, reason) {
    if (!element) {
      return function noop() {};
    }

    ensureStyles();

    // Clear previous highlight and tooltips without tearing down a caller-created overlay.
    activeHighlightId += 1;
    const thisHighlightId = activeHighlightId;
    clearHighlightClasses();
    if (activeTooltips.length > 0) {
      const oldTooltips = activeTooltips.splice(0, activeTooltips.length);
      oldTooltips.forEach(({ tooltip }) => fadeOutAndRemove(tooltip));
    }

    let cleanedUp = false;

    element.classList.add(HIGHLIGHT_CLASS);
    highlightedElements.add(element);

    const tooltip = showTooltip(element, instruction, reason);

    scrollToElement(element).then(() => {
      if (cleanedUp || thisHighlightId !== activeHighlightId) {
        return;
      }

      if (tooltip && tooltip.isConnected) {
        positionTooltip(tooltip, element);
      }

      if (global.PointFlowPointer && typeof global.PointFlowPointer.animateTo === 'function') {
        global.PointFlowPointer.animateTo(element);
      }
    });

    return function cleanupHighlight() {
      if (cleanedUp) {
        return;
      }
      cleanedUp = true;

      if (thisHighlightId === activeHighlightId) {
        removeHighlight();
      } else {
        if (element.classList) {
          element.classList.remove(HIGHLIGHT_CLASS);
        }
        highlightedElements.delete(element);
        if (tooltip && tooltip.isConnected) {
          fadeOutAndRemove(tooltip);
        }
      }
    };
  }

  function formatConfidence(confidence) {
    if (confidence === undefined || confidence === null || confidence === '') {
      return '';
    }
    if (typeof confidence === 'number' && !Number.isNaN(confidence)) {
      const pct = confidence <= 1 ? Math.round(confidence * 100) : Math.round(confidence);
      return `${pct}%`;
    }
    return String(confidence);
  }

  function closeChoicesPanel(selectedChoice) {
    if (activeChoicesCleanup) {
      const cleanupListeners = activeChoicesCleanup;
      activeChoicesCleanup = null;
      cleanupListeners();
    }

    if (activeChoicesPanel) {
      if (activeChoicesPanel.parentNode) {
        activeChoicesPanel.parentNode.removeChild(activeChoicesPanel);
      }
      activeChoicesPanel = null;
      untrackDetachedElements();
    }

    if (activeChoicesResolve) {
      const resolve = activeChoicesResolve;
      activeChoicesResolve = null;
      resolve(selectedChoice);
    }
  }

  function showMultipleChoices(choices) {
    if (!Array.isArray(choices) || choices.length === 0) {
      return Promise.resolve(null);
    }

    ensureStyles();

    if (activeChoicesPanel || activeChoicesResolve) {
      closeChoicesPanel(null);
    }

    return new Promise((resolve) => {
      activeChoicesResolve = resolve;

      const panel = createEl('div', {
        className: 'pointflow-choices-panel',
        attrs: { role: 'dialog', 'aria-label': 'Choose an element' }
      });

      const header = createEl('div', { className: 'pointflow-choices-header' });
      const headerTitle = createEl('h3', {
        className: 'pointflow-choices-title',
        text: 'Select matching element'
      });
      const closeBtn = createEl('button', {
        className: 'pointflow-choices-close',
        text: '\u00d7',
        attrs: { type: 'button', 'aria-label': 'Close choices' }
      });

      const list = createEl('div', { className: 'pointflow-choices-list' });
      let previewElement = null;

      function clearPreview() {
        if (previewElement && previewElement.classList && !highlightedElements.has(previewElement)) {
          previewElement.classList.remove(HIGHLIGHT_CLASS);
        }
        previewElement = null;
      }

      function onKeyDown(event) {
        if (event.key === 'Escape') {
          cleanupPanelListeners();
          clearPreview();
          closeChoicesPanel(null);
        }
      }

      function cleanupPanelListeners() {
        document.removeEventListener('keydown', onKeyDown);
      }

      activeChoicesCleanup = cleanupPanelListeners;

      closeBtn.addEventListener('click', () => {
        clearPreview();
        closeChoicesPanel(null);
      });

      choices.forEach((choice, index) => {
        const item = createEl('button', {
          className: 'pointflow-choice-item',
          attrs: { type: 'button' }
        });

        const row = createEl('div', { className: 'pointflow-choice-row' });
        const title = createEl('span', {
          className: 'pointflow-choice-title',
          text: (choice && choice.title) ? choice.title : `Option ${index + 1}`
        });
        row.appendChild(title);

        const confidenceLabel = choice ? formatConfidence(choice.confidence) : '';
        if (confidenceLabel) {
          const badge = createEl('span', {
            className: 'pointflow-choice-confidence',
            text: confidenceLabel
          });
          row.appendChild(badge);
        }

        item.appendChild(row);

        if (choice && choice.description) {
          const desc = createEl('p', {
            className: 'pointflow-choice-description',
            text: choice.description
          });
          item.appendChild(desc);
        }

        const targetEl = choice && choice.element;

        item.addEventListener('mouseenter', () => {
          clearPreview();
          if (targetEl && targetEl.classList) {
            previewElement = targetEl;
            targetEl.classList.add(HIGHLIGHT_CLASS);
          }
        });

        item.addEventListener('mouseleave', clearPreview);
        item.addEventListener('focus', () => {
          clearPreview();
          if (targetEl && targetEl.classList) {
            previewElement = targetEl;
            targetEl.classList.add(HIGHLIGHT_CLASS);
          }
        });
        item.addEventListener('blur', clearPreview);

        item.addEventListener('click', () => {
          clearPreview();
          closeChoicesPanel(choice);
        });

        list.appendChild(item);
      });

      header.appendChild(headerTitle);
      header.appendChild(closeBtn);
      panel.appendChild(header);
      panel.appendChild(list);

      const container = getContainer();
      if (container) {
        container.appendChild(panel);
      }

      activeChoicesPanel = panel;
      document.addEventListener('keydown', onKeyDown);

      global.requestAnimationFrame(() => {
        if (panel.isConnected) {
          panel.classList.add('pointflow-visible');
        }
      });
    });
  }

  function cleanup() {
    activeHighlightId += 1;
    pendingScrollCleanups.forEach((finish) => finish());
    pendingScrollCleanups.clear();
    clearAllTimers();
    detachRepositionListeners();
    clearHighlightClasses();
    hidePointer();

    activeTooltips = [];
    activeOverlay = null;
    styleElement = null;

    closeChoicesPanel(null);

    while (createdElements.length > 0) {
      const el = createdElements.pop();
      if (el && el.parentNode) {
        el.parentNode.removeChild(el);
      }
    }
  }

  global.PointFlowHighlighter = {
    createdElements,
    highlightElement,
    showTooltip,
    removeHighlight,
    showOverlay,
    showMultipleChoices,
    scrollToElement,
    cleanup
  };
})(typeof window !== 'undefined' ? window : globalThis);
