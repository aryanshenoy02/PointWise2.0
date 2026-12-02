(function (globalScope) {
  'use strict';

  /**
   * Known ad-serving, ad-exchange, retargeting, and affiliate tracking domains.
   * Entries with a '/' match host + path prefix (e.g. 'google.com/aclk').
   */
  const KNOWN_AD_DOMAINS = Object.freeze([
    'doubleclick.net',
    'googlesyndication.com',
    'googleadservices.com',
    'amazon-adsystem.com',
    'adservice.google.com',
    'google.com/aclk',
    'bing.com/aclk',
    'bat.bing.com',
    'clickserve.dartsearch.net',
    '2mdn.net',
    'adnxs.com',
    'appnexus.com',
    'criteo.com',
    'criteo.net',
    'outbrain.com',
    'taboola.com',
    'pubmatic.com',
    'rubiconproject.com',
    'openx.net',
    'casalemedia.com',
    'advertising.com',
    'adroll.com',
    'media.net',
    'zedo.com',
    'revcontent.com',
    'mgid.com',
    'bidswitch.net',
    'sharethrough.com',
    'smartadserver.com',
    'quantserve.com',
    'adsrvr.org',
    'moatads.com',
    'ads-twitter.com',
    'anrdoezrs.net',
    'dpbolvw.net',
    'jdoqocy.com',
    'tkqlhce.com',
    'shareasale.com',
    'awin1.com'
  ]);

  /**
   * Substrings in hostname/URL strongly associated with ad/click-serving endpoints.
   */
  const AD_HOST_KEYWORDS = Object.freeze([
    'doubleclick',
    'googlesyndication',
    'googleadservices',
    'amazon-adsystem',
    'googleads',
    'clickserve'
  ]);

  /**
   * Iframe-specific ad host substrings required by heuristic 2b.
   */
  const AD_IFRAME_SUBSTRINGS = Object.freeze([
    'doubleclick',
    'googlesyndication',
    'googleadservices',
    'amazon-adsystem'
  ]);

  /**
   * Tracking query parameters commonly used on ad, click-tracking, and affiliate links.
   */
  const TRACKING_PARAMS = Object.freeze([
    'gclid',
    'fbclid',
    'affiliate_id',
    'aff_id',
    'dclid',
    'msclkid',
    'gbraid',
    'wbraid',
    'yclid',
    'ttclid',
    'clickid',
    'click_id',
    'ad_id',
    'adid'
  ]);

  /**
   * URL path/query patterns indicating click/redirect/tracking intermediaries.
   */
  const TRACKING_URL_PATTERNS = Object.freeze([
    /\/click\?/i,
    /\/redirect\?/i,
    /\/track\?/i,
    /\/redir\?/i,
    /\/adclick/i,
    /\/aclk(?:[/?#]|$)/i,
    /\/clk\?/i
  ]);

  /**
   * Explicit container class/ID tokens and substrings.
   */
  const SPECIFIC_CONTAINER_PATTERNS = Object.freeze([
    'banner-ad',
    'ad-slot',
    'ad-container',
    'adsbox',
    'google_ads',
    'dfp-ad',
    'gpt-ad',
    'advert',
    'sponsor',
    'promoted'
  ]);

  /**
   * Tokenized regex for short 'ad'/'ads' identifiers so normal words
   * like 'header', 'padding', 'download', 'address', 'thread' do not match.
   */
  const SHORT_AD_TOKEN_REGEX = /(?:^|[-_.\s/:])(ads?)(?:$|[-_.\s/:0-9])|(?:^|[a-z])(Ad|Ads)(?:$|[A-Z0-9_-])|(?:^|[-_.\s])ads?[A-Z]/;

  /**
   * Visual/text cues indicating paid or promotional content.
   */
  const AD_TEXT_EXACT_REGEX = /^(?:sponsored|ad|ads|advertisement|promoted)(?:\s*[·•|:–-].*)?$/i;
  const AD_TEXT_LABEL_REGEX = /\b(?:sponsored(?:\s+(?:by|content|post|link|ad))?|advertisement|promoted(?:\s+(?:by|content|post|tweet))?)\b/i;

  /**
   * Common IAB display ad dimensions (width x height) used as an auxiliary structural signal.
   */
  const STANDARD_AD_DIMENSIONS = Object.freeze([
    [728, 90],
    [970, 90],
    [970, 250],
    [300, 250],
    [336, 280],
    [300, 600],
    [160, 600],
    [120, 600],
    [320, 50],
    [320, 100],
    [468, 60],
    [250, 250],
    [200, 200]
  ]);

  /**
   * Known multi-part public suffixes for accurate root domain comparisons.
   */
  const MULTI_PART_SUFFIXES = new Set([
    'co.uk', 'org.uk', 'gov.uk', 'ac.uk', 'me.uk', 'net.uk',
    'com.au', 'net.au', 'org.au', 'edu.au', 'gov.au',
    'co.jp', 'ne.jp', 'or.jp', 'ac.jp', 'go.jp',
    'co.in', 'net.in', 'org.in', 'firm.in', 'gen.in',
    'com.br', 'net.br', 'org.br',
    'co.nz', 'org.nz', 'govt.nz',
    'co.za', 'org.za',
    'com.mx', 'com.cn', 'com.tw', 'com.hk', 'com.sg',
    'co.kr', 'com.tr', 'com.ar', 'com.pl'
  ]);

  const AD_CONFIDENCE_THRESHOLD = 0.6;
  const SUSPICIOUS_CONFIDENCE_THRESHOLD = 0.35;

  /**
   * Safely parse a URL string or domain into normalized hostname and pathname.
   * @param {string} input
   * @returns {{ hostname: string, pathname: string, searchParams: URLSearchParams | null, full: string } | null}
   */
  function parseUrlOrDomain(input) {
    if (typeof input !== 'string') return null;
    const trimmed = input.trim();
    if (!trimmed) return null;

    // Ignore non-network pseudo-URLs
    if (/^(?:javascript|mailto|tel|data|blob|about):/i.test(trimmed)) {
      return null;
    }

    try {
      const candidate = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)
        ? trimmed
        : trimmed.startsWith('//')
          ? `https:${trimmed}`
          : `https://${trimmed}`;
      const parsed = new URL(candidate);
      const hostname = parsed.hostname.toLowerCase().replace(/\.+$/, '');
      if (!hostname) return null;
      return {
        hostname,
        pathname: parsed.pathname || '/',
        searchParams: parsed.searchParams,
        full: `${hostname}${parsed.pathname}${parsed.search}`
      };
    } catch (_err) {
      return null;
    }
  }

  /**
   * Resolve relative or protocol-relative URLs against pageURL when possible.
   * @param {string} rawUrl
   * @param {string} pageURL
   * @returns {URL | null}
   */
  function resolveUrl(rawUrl, pageURL) {
    if (typeof rawUrl !== 'string') return null;
    const trimmed = rawUrl.trim();
    if (!trimmed || trimmed.startsWith('#') || /^(?:javascript|mailto|tel|data|blob|about):/i.test(trimmed)) {
      return null;
    }

    try {
      if (typeof pageURL === 'string' && pageURL.trim()) {
        const baseCandidate = /^[a-z][a-z0-9+.-]*:\/\//i.test(pageURL.trim())
          ? pageURL.trim()
          : `https://${pageURL.trim()}`;
        return new URL(trimmed, baseCandidate);
      }
      if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) {
        return new URL(trimmed);
      }
      if (trimmed.startsWith('//')) {
        return new URL(`https:${trimmed}`);
      }
      return new URL(`https://${trimmed}`);
    } catch (_err) {
      return null;
    }
  }

  /**
   * Extract the registrable base domain (eTLD+1 approximation).
   * @param {string} hostname
   * @returns {string}
   */
  function getRegistrableDomain(hostname) {
    const clean = String(hostname || '').toLowerCase().replace(/\.+$/, '');
    if (!clean) return '';

    // IPv4 or localhost
    if (clean === 'localhost' || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(clean) || clean.includes(':')) {
      return clean;
    }

    const parts = clean.split('.').filter(Boolean);
    if (parts.length <= 2) {
      return parts.join('.');
    }

    const lastTwo = `${parts[parts.length - 2]}.${parts[parts.length - 1]}`;
    if (MULTI_PART_SUFFIXES.has(lastTwo) && parts.length >= 3) {
      return `${parts[parts.length - 3]}.${lastTwo}`;
    }

    return lastTwo;
  }

  /**
   * Check whether two domains or URLs belong to the same registrable domain.
   * @param {string} domain1
   * @param {string} domain2
   * @returns {boolean}
   */
  function isDomainRelated(domain1, domain2) {
    const parsed1 = parseUrlOrDomain(domain1);
    const parsed2 = parseUrlOrDomain(domain2);
    if (!parsed1 || !parsed2) return false;

    const host1 = parsed1.hostname;
    const host2 = parsed2.hostname;

    if (host1 === host2) return true;

    const base1 = getRegistrableDomain(host1);
    const base2 = getRegistrableDomain(host2);
    if (!base1 || !base2) return false;

    return base1 === base2;
  }

  /**
   * Normalize attributes from either plain objects, DOM NamedNodeMap, or top-level fields.
   * @param {Object} raw
   * @returns {Record<string, string>}
   */
  function extractAttributes(raw) {
    const attrs = {};
    if (!raw || typeof raw !== 'object') return attrs;

    if (raw.attributes && typeof raw.attributes === 'object') {
      if (typeof raw.attributes.length === 'number' && typeof raw.attributes.item === 'function') {
        for (let i = 0; i < raw.attributes.length; i++) {
          const item = raw.attributes[i];
          if (item && item.name) {
            attrs[String(item.name).toLowerCase()] = String(item.value ?? '');
          }
        }
      } else {
        for (const [k, v] of Object.entries(raw.attributes)) {
          if (v !== undefined && v !== null) {
            attrs[String(k).toLowerCase()] = String(v);
          }
        }
      }
    }

    if (raw.dataset && typeof raw.dataset === 'object') {
      for (const [k, v] of Object.entries(raw.dataset)) {
        const kebab = k.replace(/([A-Z])/g, '-$1').toLowerCase();
        attrs[`data-${kebab}`] = String(v ?? '');
      }
    }

    if (raw.dataAttributes && typeof raw.dataAttributes === 'object') {
      for (const [k, v] of Object.entries(raw.dataAttributes)) {
        const lower = String(k).toLowerCase();
        const key = lower.startsWith('data-') ? lower : `data-${lower}`;
        attrs[key] = String(v ?? '');
      }
    }

    const directKeys = [
      ['ariaLabel', 'aria-label'],
      ['aria-label', 'aria-label'],
      ['role', 'role'],
      ['href', 'href'],
      ['src', 'src'],
      ['title', 'title'],
      ['name', 'name'],
      ['dataAd', 'data-ad'],
      ['data-ad', 'data-ad']
    ];
    for (const [prop, attrName] of directKeys) {
      if (raw[prop] !== undefined && raw[prop] !== null && attrs[attrName] === undefined) {
        attrs[attrName] = String(raw[prop]);
      }
    }

    return attrs;
  }

  /**
   * Collect class string from various descriptor representations.
   * @param {Object|string} node
   * @returns {string}
   */
  function extractClassString(node) {
    if (!node) return '';
    if (typeof node === 'string') return node;
    const parts = [];
    if (typeof node.className === 'string') parts.push(node.className);
    else if (node.className && typeof node.className.baseVal === 'string') parts.push(node.className.baseVal);
    if (typeof node.classes === 'string') parts.push(node.classes);
    else if (Array.isArray(node.classes)) parts.push(node.classes.join(' '));
    if (Array.isArray(node.classList)) parts.push(node.classList.join(' '));
    else if (node.classList && typeof node.classList.value === 'string') parts.push(node.classList.value);
    if (typeof node.class === 'string') parts.push(node.class);
    return parts.join(' ').trim();
  }

  /**
   * Normalize a DOM element or plain descriptor object into a consistent descriptor.
   * @param {Object} input
   * @returns {Object}
   */
  function normalizeDescriptor(input) {
    if (!input || typeof input !== 'object') {
      return {
        tagName: '',
        id: '',
        classString: '',
        attributes: {},
        text: '',
        nearbyText: '',
        href: '',
        src: '',
        ancestors: [],
        rect: null,
        styles: {},
        inMainNav: false,
        isFloating: null
      };
    }

    const isDomElement = typeof Element !== 'undefined' && input instanceof Element;
    if (isDomElement) {
      const ancestors = [];
      let parent = input.parentElement;
      let depth = 0;
      while (parent && depth < 10) {
        ancestors.push({
          tagName: parent.tagName.toLowerCase(),
          id: parent.id || '',
          classString: extractClassString(parent),
          attributes: extractAttributes(parent)
        });
        parent = parent.parentElement;
        depth++;
      }

      const rectObj = typeof input.getBoundingClientRect === 'function'
        ? input.getBoundingClientRect()
        : null;
      const computed = typeof window !== 'undefined' && typeof window.getComputedStyle === 'function'
        ? window.getComputedStyle(input)
        : {};

      const attrs = extractAttributes(input);
      return {
        tagName: (input.tagName || '').toLowerCase(),
        id: input.id || '',
        classString: extractClassString(input),
        attributes: attrs,
        text: (input.innerText || input.textContent || '').trim(),
        nearbyText: '',
        href: attrs.href || '',
        src: attrs.src || '',
        ancestors,
        rect: rectObj ? { width: rectObj.width, height: rectObj.height } : null,
        styles: {
          position: computed.position || '',
          zIndex: computed.zIndex || ''
        },
        inMainNav: Boolean(input.closest && input.closest('nav, [role="navigation"]')),
        isFloating: null
      };
    }

    const attrs = extractAttributes(input);
    const rawAncestors = Array.isArray(input.ancestors)
      ? input.ancestors
      : Array.isArray(input.parents)
        ? input.parents
        : [];

    const ancestors = rawAncestors.map((anc) => {
      if (typeof anc === 'string') {
        return { tagName: '', id: anc, classString: anc, attributes: {} };
      }
      if (!anc || typeof anc !== 'object') {
        return { tagName: '', id: '', classString: '', attributes: {} };
      }
      return {
        tagName: String(anc.tagName || anc.tag || '').toLowerCase(),
        id: String(anc.id || ''),
        classString: extractClassString(anc),
        attributes: extractAttributes(anc)
      };
    });

    const rect = input.rect || input.boundingBox || input.bounds || input.dimensions || null;
    const styles = input.styles || input.computedStyle || input.style || {};

    return {
      tagName: String(input.tagName || input.tag || '').toLowerCase(),
      id: String(input.id || ''),
      classString: extractClassString(input),
      attributes: attrs,
      text: String(input.text || input.innerText || input.textContent || input.label || '').trim(),
      nearbyText: String(input.nearbyText || input.badgeText || input.siblingText || input.parentText || '').trim(),
      href: String(input.href || input.targetUrl || input.url || attrs.href || '').trim(),
      src: String(input.src || input.iframeSrc || input.frameSrc || attrs.src || '').trim(),
      ancestors,
      rect: rect && typeof rect === 'object' ? rect : null,
      styles: styles && typeof styles === 'object' ? styles : {},
      inMainNav: Boolean(input.inMainNav || input.isNavigation || input.inNav || input.isInNav),
      isFloating: typeof input.isFloating === 'boolean' ? input.isFloating : null,
      isIframe: Boolean(input.isIframe || input.inIframe)
    };
  }

  /**
   * Check whether a class/ID string matches ad container naming patterns.
   * @param {string} identifierText
   * @returns {string | null} Matched pattern label or null
   */
  function matchAdContainerIdentifier(identifierText) {
    if (!identifierText) return null;
    const lower = identifierText.toLowerCase();

    for (const pattern of SPECIFIC_CONTAINER_PATTERNS) {
      if (lower.includes(pattern)) {
        return pattern;
      }
    }

    if (SHORT_AD_TOKEN_REGEX.test(identifierText)) {
      return 'ad-token';
    }

    return null;
  }

  /**
   * Check whether a URL matches any known ad domain or host keyword.
   * @param {string} rawUrl
   * @param {string} pageURL
   * @returns {string | null}
   */
  function matchKnownAdDomain(rawUrl, pageURL) {
    if (!rawUrl) return null;
    const lowerRaw = rawUrl.toLowerCase();
    const resolved = resolveUrl(rawUrl, pageURL);
    const host = resolved ? resolved.hostname.toLowerCase() : '';
    const hostAndPath = resolved ? `${host}${resolved.pathname.toLowerCase()}` : lowerRaw;

    for (const entry of KNOWN_AD_DOMAINS) {
      if (entry.includes('/')) {
        const [entryHost, ...pathParts] = entry.split('/');
        const entryPath = `/${pathParts.join('/')}`;
        if (
          (host === entryHost || host.endsWith(`.${entryHost}`)) &&
          resolved &&
          resolved.pathname.toLowerCase().startsWith(entryPath)
        ) {
          return entry;
        }
        if (!resolved && lowerRaw.includes(entry)) {
          return entry;
        }
      } else if (host) {
        if (host === entry || host.endsWith(`.${entry}`)) {
          return entry;
        }
      } else if (lowerRaw.includes(entry)) {
        return entry;
      }
    }

    for (const kw of AD_HOST_KEYWORDS) {
      if ((host && host.includes(kw)) || (!host && hostAndPath.includes(kw))) {
        return kw;
      }
    }

    return null;
  }

  /**
   * Heuristic 2a: Container-based detection (classes, IDs, data-ad*, aria-label).
   */
  function detectContainerSignals(desc) {
    const reasons = [];
    let score = 0;

    const nodes = [
      {
        label: 'element',
        tagName: desc.tagName,
        id: desc.id,
        classString: desc.classString,
        attributes: desc.attributes
      },
      ...desc.ancestors.map((a, idx) => ({
        label: `ancestor[${idx}]`,
        tagName: a.tagName,
        id: a.id,
        classString: a.classString,
        attributes: a.attributes
      }))
    ];

    let containerMatched = false;
    let dataAdMatched = false;
    let ariaMatched = false;

    for (const node of nodes) {
      if (!containerMatched) {
        const combined = `${node.id || ''} ${node.classString || ''}`.trim();
        const hit = matchAdContainerIdentifier(combined);
        if (hit) {
          containerMatched = true;
          const weight = hit === 'ad-token' ? 0.45 : 0.65;
          score += weight;
          reasons.push(`Container ${node.label} matches ad identifier pattern ("${hit}")`);
        }
      }

      if (!dataAdMatched && node.attributes) {
        const adAttrKeys = Object.keys(node.attributes).filter((key) =>
          /^data-ads?(?:$|-)/.test(key) || key === 'data-sponsored' || key === 'data-promoted'
        );
        if (adAttrKeys.length > 0) {
          dataAdMatched = true;
          score += node.label === 'element' ? 0.65 : 0.55;
          reasons.push(`Container ${node.label} has ad data attribute (${adAttrKeys[0]})`);
        }
      }

      if (!ariaMatched && node.attributes && node.attributes['aria-label']) {
        const aria = node.attributes['aria-label'].toLowerCase();
        if (/\b(?:advertisement|sponsored)\b/i.test(aria)) {
          ariaMatched = true;
          score += 0.75;
          reasons.push(`Container ${node.label} has aria-label indicating "${aria}"`);
        }
      }
    }

    return { score, reasons };
  }

  /**
   * Heuristic 2b: Iframe detection.
   */
  function detectIframeSignals(desc, pageURL) {
    const reasons = [];
    let score = 0;

    const isIframeElement = desc.tagName === 'iframe' || desc.isIframe;
    const srcToInspect = desc.src || '';

    if (srcToInspect) {
      const lowerSrc = srcToInspect.toLowerCase();
      const iframeSubMatch = AD_IFRAME_SUBSTRINGS.find((sub) => lowerSrc.includes(sub));
      if (iframeSubMatch) {
        score += 0.85;
        reasons.push(`Iframe src references ad network "${iframeSubMatch}"`);
      } else if (isIframeElement) {
        const domainHit = matchKnownAdDomain(srcToInspect, pageURL);
        if (domainHit) {
          score += 0.85;
          reasons.push(`Iframe src points to known ad domain "${domainHit}"`);
        }
      }
    }

    if (isIframeElement && score === 0) {
      const meta = `${desc.id} ${desc.classString} ${desc.attributes.name || ''} ${desc.attributes.title || ''}`;
      const hit = matchAdContainerIdentifier(meta);
      if (hit) {
        score += 0.6;
        reasons.push(`Iframe metadata matches ad pattern ("${hit}")`);
      }
    }

    return { score, reasons };
  }

  /**
   * Heuristic 2c: Link destination analysis.
   */
  function detectLinkSignals(desc, pageURL) {
    const reasons = [];
    let score = 0;
    const targetUrl = desc.href;
    if (!targetUrl) return { score, reasons };

    const resolved = resolveUrl(targetUrl, pageURL);

    // Known ad/tracking domain check
    const adDomainHit = matchKnownAdDomain(targetUrl, pageURL);
    if (adDomainHit) {
      score += 0.75;
      reasons.push(`Link destination targets known ad/tracking domain (${adDomainHit})`);
    }

    // Tracking query parameter check
    if (resolved && resolved.searchParams) {
      const foundParams = [];
      for (const param of TRACKING_PARAMS) {
        if (resolved.searchParams.has(param)) {
          foundParams.push(param);
        }
      }
      if (foundParams.length > 0) {
        score += 0.4;
        reasons.push(`Link contains tracking parameter(s): ${foundParams.join(', ')}`);
      }
    } else {
      const fallbackParams = TRACKING_PARAMS.filter((p) =>
        new RegExp(`[?&]${p}=`, 'i').test(targetUrl)
      );
      if (fallbackParams.length > 0) {
        score += 0.4;
        reasons.push(`Link contains tracking parameter(s): ${fallbackParams.join(', ')}`);
      }
    }

    // URL redirect/click/track pattern check
    const matchedUrlPattern = TRACKING_URL_PATTERNS.find((re) => re.test(targetUrl));
    if (matchedUrlPattern) {
      score += 0.35;
      reasons.push(`Link matches ad/tracking URL pattern (${matchedUrlPattern.source})`);
    }

    // Domain mismatch check
    if (resolved && typeof pageURL === 'string' && pageURL.trim()) {
      const pageParsed = parseUrlOrDomain(pageURL);
      if (pageParsed && !isDomainRelated(resolved.hostname, pageParsed.hostname)) {
        score += 0.2;
        reasons.push(`Link destination domain (${resolved.hostname}) differs from page domain (${pageParsed.hostname})`);
      }
    }

    return { score, reasons };
  }

  /**
   * Heuristic 2d: Visual and text cues.
   */
  function detectVisualTextSignals(desc) {
    const reasons = [];
    let score = 0;

    const candidates = [
      { source: 'element text', value: desc.text },
      { source: 'title attribute', value: desc.attributes.title || '' },
      { source: 'nearby label', value: desc.nearbyText }
    ];

    for (const { source, value } of candidates) {
      if (!value) continue;
      const trimmed = value.trim();
      if (!trimmed || trimmed.length > 160) continue;

      if (AD_TEXT_EXACT_REGEX.test(trimmed)) {
        score += 0.6;
        reasons.push(`Visual/text cue in ${source} matches ad disclosure ("${trimmed}")`);
        break;
      }

      if (AD_TEXT_LABEL_REGEX.test(trimmed)) {
        score += 0.5;
        reasons.push(`Visual/text cue in ${source} contains promotional label ("${trimmed}")`);
        break;
      }
    }

    return { score, reasons };
  }

  /**
   * Heuristic 2e: Structural signals (floating non-nav elements, suspicious aspect ratios).
   */
  function detectStructuralSignals(desc) {
    const reasons = [];
    let score = 0;

    // Determine if inside main navigation
    const inNavAncestor = desc.ancestors.some((a) => {
      if (a.tagName === 'nav') return true;
      const role = (a.attributes && a.attributes.role) || '';
      if (role.toLowerCase() === 'navigation') return true;
      const navMeta = `${a.id} ${a.classString}`.toLowerCase();
      return /\b(?:main-?nav|navbar|primary-nav|site-nav|top-nav)\b/.test(navMeta);
    });
    const isInMainNav = desc.inMainNav || desc.tagName === 'nav' ||
      ((desc.attributes.role || '').toLowerCase() === 'navigation') || inNavAncestor;

    const position = String(desc.styles.position || '').toLowerCase();
    const isFloatingPosition = desc.isFloating === true || position === 'fixed' || position === 'sticky';

    if (isFloatingPosition && !isInMainNav) {
      score += 0.35;
      reasons.push('Element is floating outside main navigation');
    }

    if (desc.rect) {
      const width = Number(desc.rect.width);
      const height = Number(desc.rect.height);

      if (Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0) {
        const isStandardIabSize = STANDARD_AD_DIMENSIONS.some(
          ([w, h]) => Math.abs(width - w) <= 2 && Math.abs(height - h) <= 2
        );
        const aspectRatio = width / height;

        if (isStandardIabSize) {
          score += 0.35;
          reasons.push(`Dimensions (${Math.round(width)}x${Math.round(height)}) match standard IAB ad slot size`);
        } else if ((width >= 200 && aspectRatio >= 4.5) || (height >= 200 && aspectRatio <= 0.25)) {
          score += 0.3;
          reasons.push(`Suspicious banner/skyscraper aspect ratio (${aspectRatio.toFixed(2)})`);
        }
      }
    }

    return { score, reasons };
  }

  /**
   * Analyze a single element descriptor against the given page URL.
   * @param {Object} elementDescriptor
   * @param {string} [pageURL]
   * @returns {{ isAd: boolean, isSuspicious: boolean, confidence: number, reasons: string[], isSafeToProceed: boolean }}
   */
  function analyzeElement(elementDescriptor, pageURL = '') {
    const desc = normalizeDescriptor(elementDescriptor);

    const container = detectContainerSignals(desc);
    const iframe = detectIframeSignals(desc, pageURL);
    const link = detectLinkSignals(desc, pageURL);
    const visual = detectVisualTextSignals(desc);
    const structural = detectStructuralSignals(desc);

    const rawScore =
      container.score +
      iframe.score +
      link.score +
      visual.score +
      structural.score;

    const confidence = Math.min(1, Math.round(rawScore * 1000) / 1000);
    const reasons = [
      ...container.reasons,
      ...iframe.reasons,
      ...link.reasons,
      ...visual.reasons,
      ...structural.reasons
    ];

    const isAd = confidence >= AD_CONFIDENCE_THRESHOLD;
    const isSuspicious = confidence >= SUSPICIOUS_CONFIDENCE_THRESHOLD;
    const isSafeToProceed = !isAd && !isSuspicious;

    return {
      isAd,
      isSuspicious,
      confidence,
      reasons,
      isSafeToProceed
    };
  }

  /**
   * Batch analyze an array of element descriptors.
   * @param {Array<Object>} elements
   * @param {string} [pageURL]
   * @returns {Array<{ element: Object, isAd: boolean, isSuspicious: boolean, confidence: number, reasons: string[], isSafeToProceed: boolean }>}
   */
  function analyzeMultipleElements(elements, pageURL = '') {
    if (!Array.isArray(elements)) {
      return [];
    }

    return elements.map((element) => ({
      element,
      ...analyzeElement(element, pageURL)
    }));
  }

  /**
   * Filter an array of analyzed elements down to only safe elements.
   * @param {Array<Object>} analyzedElements
   * @returns {Array<Object>}
   */
  function getSafeElements(analyzedElements) {
    if (!Array.isArray(analyzedElements)) {
      return [];
    }

    return analyzedElements.filter((item) => {
      if (!item || typeof item !== 'object') return false;
      if (typeof item.isSafeToProceed === 'boolean') {
        return item.isSafeToProceed;
      }
      if (typeof item.isAd === 'boolean' || typeof item.isSuspicious === 'boolean') {
        return !item.isAd && !item.isSuspicious;
      }
      return false;
    });
  }

  /**
   * Classify an element descriptor into 'safe', 'caution', or 'danger'.
   * @param {Object} elementDescriptor
   * @param {string} [pageURL]
   * @returns {'safe' | 'caution' | 'danger'}
   */
  function flagElement(elementDescriptor, pageURL = '') {
    const analysis = analyzeElement(elementDescriptor, pageURL);
    if (analysis.isAd) {
      return 'danger';
    }
    if (analysis.isSuspicious) {
      return 'caution';
    }
    return 'safe';
  }

  const PointFlowAdDetector = Object.freeze({
    KNOWN_AD_DOMAINS,
    analyzeElement,
    analyzeMultipleElements,
    isDomainRelated,
    getSafeElements,
    flagElement
  });

  if (typeof window !== 'undefined') {
    window.PointFlowAdDetector = PointFlowAdDetector;
  } else if (globalScope && typeof globalScope === 'object') {
    globalScope.PointFlowAdDetector = PointFlowAdDetector;
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = PointFlowAdDetector;
  }
})(typeof window !== 'undefined' ? window : typeof globalThis !== 'undefined' ? globalThis : this);
