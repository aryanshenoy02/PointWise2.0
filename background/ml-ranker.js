// ============================================================
// PointFlow — Local ML Ranker (LightGBM from ranker_weights.json)
// Evaluates the locally trained LightGBM lambdarank model
// before falling back to the Gemini API.
// ============================================================

let cachedWeights = null;
let weightsLoadPromise = null;

/**
 * Loads ranker_weights.json from the extension bundle (or via provided path).
 * @returns {Promise<object|null>}
 */
export async function loadRankerWeights() {
  if (cachedWeights) return cachedWeights;
  if (weightsLoadPromise) return weightsLoadPromise;

  weightsLoadPromise = (async () => {
    try {
      const url = typeof chrome !== 'undefined' && chrome.runtime?.getURL
        ? chrome.runtime.getURL('ranker_weights.json')
        : '../ranker_weights.json';
      const resp = await fetch(url);
      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status} loading ranker_weights.json`);
      }
      cachedWeights = await resp.json();
      return cachedWeights;
    } catch (err) {
      console.warn('[PointFlow ML] Failed to load ranker_weights.json:', err);
      weightsLoadPromise = null;
      return null;
    }
  })();

  return weightsLoadPromise;
}

/**
 * Allows injecting weights directly (e.g. in unit tests).
 * @param {object} weights
 */
export function setRankerWeightsForTesting(weights) {
  cachedWeights = weights;
  weightsLoadPromise = Promise.resolve(weights);
}

function normalizeText(str) {
  return String(str || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const QUERY_STOPWORDS = new Set([
  'the', 'a', 'an', 'to', 'on', 'in', 'of', 'for', 'my', 'me', 'i',
  'click', 'press', 'select', 'choose', 'open', 'create', 'go', 'find',
  'show', 'how', 'want', 'please', 'help', 'button', 'link', 'field',
  'box', 'and', 'or',
]);

function tokenize(str, filterStopwords = false) {
  const norm = normalizeText(str);
  if (!norm) return [];
  const toks = norm.split(' ');
  if (!filterStopwords) return toks;
  const filtered = toks.filter((t) => !QUERY_STOPWORDS.has(t));
  return filtered.length > 0 ? filtered : toks;
}

function buildCharTrigrams(str) {
  const s = ` ${normalizeText(str)} `;
  const map = new Map();
  if (s.length < 3) return map;
  for (let i = 0; i <= s.length - 3; i++) {
    const tri = s.slice(i, i + 3);
    map.set(tri, (map.get(tri) || 0) + 1);
  }
  return map;
}

function buildTermMap(str) {
  const map = new Map();
  for (const tok of tokenize(str)) {
    map.set(tok, (map.get(tok) || 0) + 1);
  }
  for (const [tri, count] of buildCharTrigrams(str)) {
    const key = `#${tri}`;
    map.set(key, (map.get(key) || 0) + count * 0.5);
  }
  return map;
}

function cosineSimilarity(mapA, mapB) {
  if (mapA.size === 0 || mapB.size === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (const v of mapA.values()) normA += v * v;
  for (const v of mapB.values()) normB += v * v;
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  if (denom === 0) return 0;
  for (const [k, v] of mapA.entries()) {
    const bv = mapB.get(k);
    if (bv) dot += v * bv;
  }
  return dot / denom;
}

function getElementLabel(el) {
  if (!el || typeof el !== 'object') return '';
  const parts = [
    el.label,
    el.text,
    el.ariaLabel,
    el.placeholder,
    el.title,
    el.name,
    el.alt,
    el.value,
  ].filter(Boolean);
  return Array.from(new Set(parts)).join(' ').trim();
}

function evalTree(node, features) {
  if (typeof node === 'number') return node;
  const [featureIdx, threshold, left, right] = node;
  const val = features[featureIdx] ?? 0;
  return val <= threshold ? evalTree(left, features) : evalTree(right, features);
}

function scoreWithTrees(weights, features) {
  let score = weights.intercept || 0;
  const trees = weights.trees || [];
  for (let i = 0; i < trees.length; i++) {
    score += evalTree(trees[i], features);
  }
  return score;
}

function inferAction(el) {
  const tag = (el.tag || el.tagName || '').toLowerCase();
  const inputType = (el.inputType || el.type || '').toLowerCase();
  const role = (el.ariaRole || el.role || '').toLowerCase();
  if (tag === 'input' && !['submit', 'button', 'checkbox', 'radio', 'file', 'reset'].includes(inputType)) {
    return 'type';
  }
  if (tag === 'textarea' || role === 'textbox' || role === 'searchbox') {
    return 'type';
  }
  if (tag === 'select' || role === 'combobox' || role === 'listbox') {
    return 'select';
  }
  return 'click';
}

function sigmoid(x) {
  return 1 / (1 + Math.exp(-x));
}

/**
 * Ranks DOM elements for a user goal using the local LightGBM model.
 * Returns a PointFlow-compatible result object.
 *
 * @param {string} goal
 * @param {object} pageContext
 * @param {Array<object>} elements
 * @returns {Promise<{ type: string, result: object }>}
 */
export async function rankElementsLocally(goal, pageContext, elements = []) {
  if (!goal || !Array.isArray(elements) || elements.length === 0) {
    return {
      type: 'none',
      result: { confidence: 0, reason: 'No elements to rank locally.' },
    };
  }

  const weights = await loadRankerWeights();
  if (!weights || !Array.isArray(weights.trees) || weights.trees.length === 0) {
    return {
      type: 'none',
      result: { confidence: 0, reason: 'Local ML weights unavailable.' },
    };
  }

  const queryNorm = normalizeText(goal);
  const queryTokens = tokenize(goal, true);
  const queryTokenSet = new Set(queryTokens);
  const queryVec = buildTermMap(queryTokens.join(' '));

  // First pass: compute cosine similarities for page-level stats
  const cosSims = new Array(elements.length);
  const labels = new Array(elements.length);
  for (let i = 0; i < elements.length; i++) {
    const label = getElementLabel(elements[i]);
    labels[i] = label;
    cosSims[i] = cosineSimilarity(queryVec, buildTermMap(label));
  }

  let maxCos = -Infinity;
  let sumCos = 0;
  for (let i = 0; i < cosSims.length; i++) {
    if (cosSims[i] > maxCos) maxCos = cosSims[i];
    sumCos += cosSims[i];
  }
  const meanCos = sumCos / cosSims.length;
  let varCos = 0;
  for (let i = 0; i < cosSims.length; i++) {
    const d = cosSims[i] - meanCos;
    varCos += d * d;
  }
  const stdCos = Math.sqrt(varCos / cosSims.length) || 1;

  // Rank indices by cosine_sim descending
  const sortedIndices = cosSims
    .map((c, idx) => ({ c, idx }))
    .sort((a, b) => b.c - a.c);
  const rankMap = new Int32Array(elements.length);
  for (let r = 0; r < sortedIndices.length; r++) {
    rankMap[sortedIndices[r].idx] = r;
  }

  // Second pass: compute 16 features and score with LightGBM trees
  let bestIdx = -1;
  let bestScore = -Infinity;
  let secondScore = -Infinity;
  let bestCosSim = 0;
  let bestKeywordOverlap = 0;
  let bestExactPhrase = 0;

  for (let i = 0; i < elements.length; i++) {
    const el = elements[i] || {};
    const label = labels[i];
    const labelNorm = normalizeText(label);
    const labelTokens = tokenize(label);
    const labelTokenSet = new Set(labelTokens);

    let overlapCount = 0;
    for (const tok of queryTokenSet) {
      if (labelTokenSet.has(tok)) overlapCount++;
    }

    const keywordOverlap = queryTokenSet.size > 0 ? overlapCount / queryTokenSet.size : 0;
    const keywordPrecision = labelTokenSet.size > 0 ? overlapCount / labelTokenSet.size : 0;
    const exactPhraseMatch =
      queryNorm && labelNorm && (labelNorm.includes(queryNorm) || queryNorm.includes(labelNorm)) ? 1 : 0;

    const tag = (el.tag || el.tagName || '').toLowerCase();
    const inputType = (el.inputType || el.type || '').toLowerCase();
    const role = (el.ariaRole || el.role || '').toLowerCase();
    const inViewport = el.isInViewport !== undefined ? Boolean(el.isInViewport) : el.inViewport !== false;
    const isDisabled = el.isEnabled !== undefined ? !el.isEnabled : Boolean(el.disabled);
    const rect = el.rect || {};
    const area = Math.max(0, (rect.width || 0) * (rect.height || 0));

    const features = [
      cosSims[i],                                                       // 0: cosine_sim
      inViewport ? 1 : 0,                                               // 1: in_viewport
      isDisabled ? 1 : 0,                                               // 2: disabled
      (el.hasFileInput || (tag === 'input' && inputType === 'file')) ? 1 : 0, // 3: has_file_input
      (tag === 'button' || role === 'button' || inputType === 'submit') ? 1 : 0, // 4: is_primary_control
      Math.log1p(area),                                                 // 5: log_area
      keywordOverlap,                                                   // 6: keyword_overlap
      cosSims[i] - maxCos,                                              // 7: cos_diff_max
      (cosSims[i] - meanCos) / stdCos,                                  // 8: cos_zscore
      keywordPrecision,                                                 // 9: keyword_precision
      elements.length > 1 ? 1 - rankMap[i] / (elements.length - 1) : 1, // 10: cos_rank_norm
      exactPhraseMatch,                                                 // 11: exact_phrase_match
      ((tag === 'input' && !['submit', 'button', 'reset', 'image'].includes(inputType)) || tag === 'textarea') ? 1 : 0, // 12: is_input
      (tag === 'a' || role === 'link') ? 1 : 0,                         // 13: is_link
      (tag === 'select' || role === 'combobox' || role === 'listbox') ? 1 : 0, // 14: is_select
      Math.log1p(label.length),                                         // 15: label_len_log
    ];

    const score = scoreWithTrees(weights, features);
    if (score > bestScore) {
      secondScore = bestScore;
      bestScore = score;
      bestIdx = i;
      bestCosSim = cosSims[i];
      bestKeywordOverlap = keywordOverlap;
      bestExactPhrase = exactPhraseMatch;
    } else if (score > secondScore) {
      secondScore = score;
    }
  }

  if (bestIdx < 0) {
    return {
      type: 'none',
      result: { confidence: 0, reason: 'No candidate scored.' },
    };
  }

  const bestEl = elements[bestIdx];
  const margin = secondScore > -Infinity ? Math.max(0, bestScore - secondScore) : 1;
  // Calibrate confidence so clear matches pass >= 0.65 while weak matches fall back to Gemini
  let confidence = Math.min(
    0.98,
    Math.max(0.05, sigmoid(bestScore - 1.8) * 0.6 + Math.min(1, margin) * 0.25 + bestCosSim * 0.15)
  );
  if (bestExactPhrase === 0 && bestKeywordOverlap < 0.25 && bestCosSim < 0.35) {
    confidence = Math.min(confidence, 0.45);
  }
  const action = inferAction(bestEl);
  const displayLabel = (bestEl.label || bestEl.text || bestEl.ariaLabel || bestEl.placeholder || bestEl.tag || bestEl.tagName || 'element').slice(0, 60);

  return {
    type: 'single',
    result: {
      elementIndex: bestEl.index ?? bestIdx,
      action,
      instruction: `${action === 'type' ? 'Type into' : action === 'select' ? 'Select' : 'Click'} "${displayLabel}"`,
      reason: `Local ML ranker selected "${displayLabel}" (score: ${bestScore.toFixed(2)}, confidence: ${(confidence * 100).toFixed(0)}%)`,
      confidence,
      source: 'ml_local',
    },
  };
}
