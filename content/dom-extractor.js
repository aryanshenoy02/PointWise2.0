/**
 * PointFlow DOM Extractor
 *
 * Extracts interactive DOM elements and semantic page context for the
 * PointFlow Chrome extension without any external dependencies.
 * Exposes `window.PointFlowDOMExtractor`.
 */
(function (global) {
  'use strict';

  const MAX_ELEMENTS = 500;
  const MAX_TEXT_LENGTH = 200;
  const MAX_CONTEXT_TEXT_LENGTH = 150;
  const MAX_CLASS_LENGTH = 100;

  const IGNORED_TAGS = new Set([
    'SCRIPT',
    'STYLE',
    'NOSCRIPT',
    'TEMPLATE',
    'META',
    'LINK',
    'HEAD',
    'TITLE',
    'BR',
    'HR'
  ]);

  const INTERACTIVE_ROLES = new Set(['button', 'link', 'tab', 'menuitem']);
  const BUTTON_INPUT_TYPES = new Set(['button', 'submit', 'reset', 'image']);

  const BASE_SELECTOR = [
    'a[href]',
    'button',
    'input:not([type="hidden"])',
    'select',
    'textarea',
    '[role="button"]',
    '[role="link"]',
    '[role="tab"]',
    '[role="menuitem"]',
    '[onclick]',
    '[tabindex]'
  ].join(', ');

  /**
   * Collapse whitespace, trim, and optionally truncate a string.
   * @param {string|null|undefined} value
   * @param {number} [maxLength]
   * @returns {string}
   */
  function normalizeText(value, maxLength) {
    if (typeof value !== 'string') {
      return '';
    }
    const cleaned = value.replace(/\s+/g, ' ').trim();
    if (typeof maxLength === 'number' && cleaned.length > maxLength) {
      return cleaned.slice(0, maxLength);
    }
    return cleaned;
  }

  /**
   * Safely get an element's className string (handles SVGAnimatedString).
   * @param {Element} el
   * @returns {string}
   */
  function getClassNameString(el) {
    if (typeof el.className === 'string') {
      return normalizeText(el.className, MAX_CLASS_LENGTH);
    }
    return normalizeText(el.getAttribute('class'), MAX_CLASS_LENGTH);
  }

  /**
   * Resolve a potentially relative URL attribute against document location.
   * @param {string|null} rawUrl
   * @returns {string}
   */
  function resolveAbsoluteUrl(rawUrl) {
    if (!rawUrl || typeof rawUrl !== 'string') {
      return '';
    }
    const trimmed = rawUrl.trim();
    if (!trimmed) {
      return '';
    }
    try {
      return new URL(trimmed, global.location ? global.location.href : undefined).href;
    } catch (_err) {
      return trimmed;
    }
  }

  /**
   * Compute DOM nesting depth of an element from the document root.
   * @param {Element} el
   * @returns {number}
   */
  function getElementDepth(el) {
    let depth = 0;
    let current = el ? el.parentElement : null;
    while (current) {
      depth += 1;
      current = current.parentElement;
    }
    return depth;
  }

  /**
   * Check whether an element is disabled via HTML or ARIA attributes.
   * @param {Element} el
   * @returns {boolean}
   */
  function isElementEnabled(el) {
    if (el.disabled === true) {
      return false;
    }
    if (typeof el.matches === 'function') {
      try {
        if (el.matches(':disabled')) {
          return false;
        }
      } catch (_err) {
        // Ignore selector errors on non-standard elements.
      }
    }
    if ((el.getAttribute('aria-disabled') || '').toLowerCase() === 'true') {
      return false;
    }
    if (typeof el.closest === 'function' && el.closest('[inert]')) {
      return false;
    }
    return true;
  }

  /**
   * Check whether an element's bounding rect intersects the current viewport.
   * @param {DOMRect} rect
   * @returns {boolean}
   */
  function isRectInViewport(rect) {
    const viewportWidth =
      global.innerWidth || document.documentElement.clientWidth || 0;
    const viewportHeight =
      global.innerHeight || document.documentElement.clientHeight || 0;

    return (
      rect.bottom > 0 &&
      rect.right > 0 &&
      rect.top < viewportHeight &&
      rect.left < viewportWidth
    );
  }

  /**
   * Extract visible/meaningful text for an interactive element.
   * Avoids exposing password values.
   * @param {Element} el
   * @returns {string}
   */
  function getElementText(el) {
    const tag = el.tagName.toLowerCase();

    if (tag === 'input') {
      const inputType = (el.getAttribute('type') || el.type || 'text').toLowerCase();
      if (inputType === 'password') {
        return '';
      }
      return normalizeText(el.value || el.getAttribute('value') || '', MAX_TEXT_LENGTH);
    }

    if (tag === 'textarea') {
      return normalizeText(el.value || el.textContent || '', MAX_TEXT_LENGTH);
    }

    if (tag === 'select') {
      if (el.selectedOptions && el.selectedOptions.length > 0) {
        const selected = Array.from(el.selectedOptions)
          .map((opt) => opt.textContent || '')
          .join(', ');
        return normalizeText(selected, MAX_TEXT_LENGTH);
      }
      return normalizeText(el.textContent || '', MAX_TEXT_LENGTH);
    }

    const rawText =
      typeof el.innerText === 'string' && el.innerText.trim()
        ? el.innerText
        : el.textContent;
    return normalizeText(rawText, MAX_TEXT_LENGTH);
  }

  /**
   * Extract all `data-*` attributes on an element as a plain object.
   * @param {Element} el
   * @returns {Object<string, string>}
   */
  function getDataAttributes(el) {
    const data = {};
    if (el.dataset) {
      const keys = Object.keys(el.dataset);
      for (let i = 0; i < keys.length; i += 1) {
        data[keys[i]] = el.dataset[keys[i]];
      }
      return data;
    }
    if (el.attributes) {
      for (let i = 0; i < el.attributes.length; i += 1) {
        const attr = el.attributes[i];
        if (attr.name.startsWith('data-')) {
          data[attr.name.slice(5)] = attr.value;
        }
      }
    }
    return data;
  }

  /**
   * Check whether an element is visible in the rendered page.
   * Checks tag exclusions, `<noscript>` ancestry, `offsetParent` (unless
   * `position` is `fixed` or `sticky`), `display`, `visibility`, `opacity`,
   * and non-zero bounding dimensions.
   *
   * @param {Element} el
   * @returns {boolean}
   */
  function isElementVisible(el) {
    if (!el || el.nodeType !== 1 || !el.isConnected) {
      return false;
    }

    const tagName = el.tagName ? el.tagName.toUpperCase() : '';
    if (IGNORED_TAGS.has(tagName)) {
      return false;
    }
    if (typeof el.closest === 'function' && el.closest('noscript')) {
      return false;
    }

    const style = global.getComputedStyle ? global.getComputedStyle(el) : null;
    if (!style) {
      return false;
    }

    if (style.display === 'none') {
      return false;
    }
    if (style.visibility === 'hidden' || style.visibility === 'collapse') {
      return false;
    }

    const opacity = parseFloat(style.opacity);
    if (!Number.isNaN(opacity) && opacity <= 0) {
      return false;
    }

    const position = style.position;
    if (
      position !== 'fixed' &&
      position !== 'sticky' &&
      tagName !== 'BODY' &&
      tagName !== 'HTML' &&
      'offsetParent' in el &&
      el.offsetParent === null
    ) {
      return false;
    }

    const rect = el.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) {
      return false;
    }

    return true;
  }

  /**
   * Resolve text referenced by an `aria-labelledby` attribute.
   * @param {Element} el
   * @returns {string}
   */
  function getAriaLabelledByText(el) {
    const ids = el.getAttribute('aria-labelledby');
    if (!ids) {
      return '';
    }
    const parts = ids
      .trim()
      .split(/\s+/)
      .map((id) => {
        const target = document.getElementById(id);
        return target ? target.textContent || '' : '';
      })
      .filter(Boolean);
    return normalizeText(parts.join(' '), MAX_CONTEXT_TEXT_LENGTH);
  }

  /**
   * Find the nearest heading (`h1`-`h6`) associated with or preceding `el`.
   * Walks backward through preceding siblings and ancestors in DOM order.
   *
   * @param {Element} el
   * @returns {{ level: number, tag: string, text: string }|null}
   */
  function getHeadingContext(el) {
    if (!el || el.nodeType !== 1) {
      return null;
    }

    const directHeading =
      typeof el.closest === 'function'
        ? el.closest('h1, h2, h3, h4, h5, h6')
        : null;
    if (directHeading) {
      const text = normalizeText(directHeading.textContent, MAX_CONTEXT_TEXT_LENGTH);
      if (text) {
        const tag = directHeading.tagName.toLowerCase();
        return {
          level: parseInt(tag.slice(1), 10),
          tag,
          text
        };
      }
    }

    /**
     * Find the last heading inside a subtree (in document order).
     * @param {Element} node
     * @returns {Element|null}
     */
    function findLastHeadingInSubtree(node) {
      if (!node || node.nodeType !== 1) {
        return null;
      }
      if (/^H[1-6]$/.test(node.tagName)) {
        return normalizeText(node.textContent) ? node : null;
      }
      const headings = node.querySelectorAll('h1, h2, h3, h4, h5, h6');
      for (let i = headings.length - 1; i >= 0; i -= 1) {
        if (normalizeText(headings[i].textContent)) {
          return headings[i];
        }
      }
      return null;
    }

    let current = el;
    while (current && current !== document.body && current !== document.documentElement) {
      let sibling = current.previousElementSibling;
      while (sibling) {
        const heading = findLastHeadingInSubtree(sibling);
        if (heading) {
          const tag = heading.tagName.toLowerCase();
          return {
            level: parseInt(tag.slice(1), 10),
            tag,
            text: normalizeText(heading.textContent, MAX_CONTEXT_TEXT_LENGTH)
          };
        }
        sibling = sibling.previousElementSibling;
      }
      current = current.parentElement;
    }

    return null;
  }

  /**
   * Extract context from the nearest enclosing `<form>` element.
   *
   * @param {Element} el
   * @returns {{ action: string, method: string, legend: string, id: string, name: string }|null}
   */
  function getFormContext(el) {
    if (!el || typeof el.closest !== 'function') {
      return null;
    }
    const form = el.closest('form');
    if (!form) {
      return null;
    }

    // Use getAttribute to prevent DOM clobbering by inputs named "action"/"method".
    const rawAction = form.getAttribute('action');
    const action = rawAction ? resolveAbsoluteUrl(rawAction) : '';
    const method = (form.getAttribute('method') || 'get').trim().toLowerCase();

    const fieldset = el.closest('fieldset');
    const legendEl =
      (fieldset && fieldset.querySelector('legend')) || form.querySelector('legend');
    const legend = legendEl
      ? normalizeText(legendEl.textContent, MAX_CONTEXT_TEXT_LENGTH)
      : '';

    return {
      action,
      method,
      legend,
      id: form.getAttribute('id') || '',
      name: form.getAttribute('name') || ''
    };
  }

  /**
   * Extract context from the nearest enclosing landmark/section element
   * (`section`, `nav`, `main`, `aside`).
   *
   * @param {Element} el
   * @returns {{ tag: string, id: string, ariaLabel: string, label: string }|null}
   */
  function getSectionContext(el) {
    if (!el || typeof el.closest !== 'function') {
      return null;
    }
    const section = el.closest('section, nav, main, aside');
    if (!section) {
      return null;
    }

    const ariaLabel = normalizeText(
      section.getAttribute('aria-label'),
      MAX_CONTEXT_TEXT_LENGTH
    );
    let label = ariaLabel || getAriaLabelledByText(section);
    if (!label) {
      const heading = section.querySelector('h1, h2, h3, h4, h5, h6');
      if (heading) {
        label = normalizeText(heading.textContent, MAX_CONTEXT_TEXT_LENGTH);
      }
    }

    return {
      tag: section.tagName.toLowerCase(),
      id: section.getAttribute('id') || '',
      ariaLabel,
      label
    };
  }

  /**
   * Determine normalized PointFlow element type.
   * @param {Element} el
   * @param {string} ariaRole
   * @param {string} inputType
   * @returns {'link'|'button'|'input'|'select'|'textarea'|'clickable-div'}
   */
  function classifyElementType(el, ariaRole, inputType) {
    const tag = el.tagName.toLowerCase();
    const role = ariaRole.toLowerCase();

    if (tag === 'select') {
      return 'select';
    }
    if (tag === 'textarea') {
      return 'textarea';
    }
    if (tag === 'button' || role === 'button') {
      return 'button';
    }
    if (tag === 'input') {
      return BUTTON_INPUT_TYPES.has(inputType) ? 'button' : 'input';
    }
    if (tag === 'a' || role === 'link') {
      return 'link';
    }
    return 'clickable-div';
  }

  /**
   * Compute a semantic richness score between 0 and 1 for an element descriptor.
   * @param {object} info
   * @returns {number}
   */
  function computeSemanticScore(info) {
    let score = 0;

    if (
      info.type === 'button' ||
      info.type === 'link' ||
      info.type === 'input' ||
      info.type === 'select' ||
      info.type === 'textarea'
    ) {
      score += 0.35;
    } else if (INTERACTIVE_ROLES.has(info.ariaRole.toLowerCase())) {
      score += 0.25;
    } else {
      score += 0.15;
    }

    if (info.ariaLabel) {
      score += 0.2;
    } else if (info.text || info.placeholder || info.title) {
      score += 0.15;
    }

    if (info.text && info.ariaLabel) {
      score += 0.05;
    }

    if (info.id || info.name || Object.keys(info.dataAttributes).length > 0) {
      score += 0.15;
    }

    if (info.isInViewport) {
      score += 0.1;
    }

    if (info.isEnabled) {
      score += 0.05;
    }

    if (info.headingContext || info.formContext || info.sectionContext) {
      score += 0.1;
    }

    return Math.min(1, Math.max(0, Math.round(score * 100) / 100));
  }

  /**
   * Collect candidate interactive elements matching the discovery rules:
   * - `a[href]`, `button`, `input:not([type="hidden"])`, `select`, `textarea`
   * - `role='button'|'link'|'tab'|'menuitem'`
   * - `[onclick]`, `[tabindex >= 0]`
   * - elements with computed `cursor: pointer` and non-empty text
   *
   * @returns {Element[]}
   */
  function collectCandidateElements() {
    const candidates = new Set();
    const root = document.body || document.documentElement;
    if (!root) {
      return [];
    }

    const matched = root.querySelectorAll(BASE_SELECTOR);
    for (let i = 0; i < matched.length; i += 1) {
      const el = matched[i];
      const tag = el.tagName ? el.tagName.toUpperCase() : '';
      if (IGNORED_TAGS.has(tag)) {
        continue;
      }
      if (tag === 'INPUT') {
        const inputType = (el.getAttribute('type') || el.type || 'text').toLowerCase();
        if (inputType === 'hidden') {
          continue;
        }
      }

      // If matched solely via [tabindex], ensure tabindex >= 0.
      const hasNonTabindexMatch =
        (tag === 'A' && el.hasAttribute('href')) ||
        tag === 'BUTTON' ||
        tag === 'INPUT' ||
        tag === 'SELECT' ||
        tag === 'TEXTAREA' ||
        INTERACTIVE_ROLES.has((el.getAttribute('role') || '').toLowerCase()) ||
        el.hasAttribute('onclick');

      if (!hasNonTabindexMatch) {
        const tabIndexAttr = el.getAttribute('tabindex');
        const tabIndexVal = tabIndexAttr !== null ? parseInt(tabIndexAttr, 10) : NaN;
        if (Number.isNaN(tabIndexVal) || tabIndexVal < 0) {
          continue;
        }
      }

      candidates.add(el);
    }

    // Discover elements with `cursor: pointer` and text content (bounded for large DOMs).
    if (candidates.size < MAX_ELEMENTS) {
      const startTime = typeof performance !== 'undefined' ? performance.now() : Date.now();
      const MAX_STYLE_CHECKS = 1500;
      const TIME_BUDGET_MS = 80;
      const SKIP_POINTER_TAGS = new Set([
        'BODY', 'HTML', 'HEAD', 'SVG', 'PATH', 'G', 'CIRCLE', 'RECT', 'LINE',
        'POLYGON', 'POLYLINE', 'IMG', 'IFRAME', 'CANVAS', 'VIDEO', 'AUDIO'
      ]);

      const allElements = root.querySelectorAll('*');
      let styleChecks = 0;

      for (let i = 0; i < allElements.length; i += 1) {
        if (candidates.size >= MAX_ELEMENTS || styleChecks >= MAX_STYLE_CHECKS) {
          break;
        }
        if ((i & 63) === 0) {
          const elapsed = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - startTime;
          if (elapsed > TIME_BUDGET_MS) {
            break;
          }
        }

        const el = allElements[i];
        if (candidates.has(el)) {
          continue;
        }

        const tag = el.tagName ? el.tagName.toUpperCase() : '';
        if (IGNORED_TAGS.has(tag) || SKIP_POINTER_TAGS.has(tag)) {
          continue;
        }
        if (el.children && el.children.length > 4) {
          continue;
        }
        if (typeof el.closest === 'function' && el.closest('noscript')) {
          continue;
        }

        const text = normalizeText(el.textContent);
        if (!text || text.length > 150) {
          continue;
        }

        styleChecks += 1;
        const style = global.getComputedStyle ? global.getComputedStyle(el) : null;
        if (style && style.cursor === 'pointer') {
          candidates.add(el);
        }
      }
    }

    return Array.from(candidates);
  }

  /**
   * Build a descriptor object (without `index` yet) for a visible element.
   * @param {Element} el
   * @returns {object}
   */
  function buildElementDescriptor(el) {
    const tag = el.tagName.toLowerCase();
    const ariaLabel = normalizeText(el.getAttribute('aria-label'), MAX_TEXT_LENGTH);
    const ariaRole = normalizeText(el.getAttribute('role'));
    const title = normalizeText(el.getAttribute('title'), MAX_TEXT_LENGTH);
    const inputType =
      tag === 'input'
        ? (el.getAttribute('type') || el.type || 'text').toLowerCase()
        : '';
    const type = classifyElementType(el, ariaRole, inputType);
    const text = getElementText(el);

    const rawHref = el.getAttribute('href');
    const href = rawHref !== null ? resolveAbsoluteUrl(rawHref) : '';

    const placeholder = normalizeText(
      el.getAttribute('placeholder'),
      MAX_TEXT_LENGTH
    );
    const name = el.getAttribute('name') || '';
    const id = el.getAttribute('id') || '';
    const className = getClassNameString(el);

    const rawRect = el.getBoundingClientRect();
    const rect = {
      x: Math.round(rawRect.x !== undefined ? rawRect.x : rawRect.left),
      y: Math.round(rawRect.y !== undefined ? rawRect.y : rawRect.top),
      width: Math.round(rawRect.width),
      height: Math.round(rawRect.height)
    };

    const parentText = el.parentElement ? el.parentElement.textContent : '';
    const contextText = normalizeText(parentText, MAX_CONTEXT_TEXT_LENGTH);

    const headingContext = getHeadingContext(el);
    const formContext = getFormContext(el);
    const sectionContext = getSectionContext(el);
    const depth = getElementDepth(el);
    const dataAttributes = getDataAttributes(el);
    const isInViewport = isRectInViewport(rawRect);
    const isEnabled = isElementEnabled(el);

    const descriptor = {
      tag,
      type,
      text,
      ariaLabel,
      ariaRole,
      title,
      href,
      placeholder,
      inputType,
      name,
      id,
      className,
      isVisible: true,
      isEnabled,
      rect,
      contextText,
      headingContext,
      formContext,
      sectionContext,
      depth,
      index: -1,
      dataAttributes,
      isInViewport,
      semanticScore: 0
    };

    descriptor.semanticScore = computeSemanticScore(descriptor);
    return descriptor;
  }

  /** @type {Map<number, Element>} */
  const elementMap = new Map();

  /**
   * Extract interactive elements from the current page.
   * Prioritizes elements currently inside the viewport, caps at 500 elements,
   * stores DOM references in `elementMap`, and returns serializable descriptors
   * referencing elements by `index`.
   *
   * @returns {Array<object>}
   */
  function extractInteractiveElements() {
    elementMap.clear();

    const candidates = collectCandidateElements();
    const inViewport = [];
    const outOfViewport = [];

    for (let i = 0; i < candidates.length; i += 1) {
      const el = candidates[i];
      if (!isElementVisible(el)) {
        continue;
      }

      const descriptor = buildElementDescriptor(el);
      if (descriptor.rect.width <= 0 || descriptor.rect.height <= 0) {
        continue;
      }

      if (descriptor.isInViewport) {
        inViewport.push({ el, descriptor });
      } else {
        outOfViewport.push({ el, descriptor });
      }
    }

    const prioritized = inViewport.concat(outOfViewport).slice(0, MAX_ELEMENTS);
    const results = new Array(prioritized.length);

    for (let index = 0; index < prioritized.length; index += 1) {
      const item = prioritized[index];
      item.descriptor.index = index;
      elementMap.set(index, item.el);
      results[index] = item.descriptor;
    }

    return results;
  }

  /**
   * Extract high-level context about the current page.
   *
   * @returns {{ title: string, url: string, description: string, h1: string, h2s: string[], language: string }}
   */
  function getPageContext() {
    const title = normalizeText(document.title);
    const url = global.location ? global.location.href : '';

    const metaDesc =
      document.querySelector('meta[name="description"]') ||
      document.querySelector('meta[property="og:description"]');
    const description = metaDesc
      ? normalizeText(metaDesc.getAttribute('content'))
      : '';

    const mainH1 =
      document.querySelector('main h1') || document.querySelector('h1');
    const h1 = mainH1 ? normalizeText(mainH1.textContent) : '';

    const h2Elements = document.querySelectorAll('h2');
    const h2s = [];
    for (let i = 0; i < h2Elements.length; i += 1) {
      const h2 = h2Elements[i];
      if (typeof h2.closest === 'function' && h2.closest('noscript')) {
        continue;
      }
      const text = normalizeText(h2.textContent);
      if (text) {
        h2s.push(text);
      }
    }

    const contentLangMeta = document.querySelector(
      'meta[http-equiv="content-language"]'
    );
    const language =
      (document.documentElement && document.documentElement.lang) ||
      (contentLangMeta && contentLangMeta.getAttribute('content')) ||
      (global.navigator && global.navigator.language) ||
      '';

    return {
      title,
      url,
      description,
      h1,
      h2s,
      language: normalizeText(language)
    };
  }

  global.PointFlowDOMExtractor = {
    elementMap,
    extractInteractiveElements,
    isElementVisible,
    getHeadingContext,
    getFormContext,
    getSectionContext,
    getPageContext
  };
})(typeof window !== 'undefined' ? window : globalThis);
