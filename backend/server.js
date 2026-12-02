/**
 * server.js – PointFlow backend server.
 *
 * Provides two endpoints for the Chrome extension:
 *   GET  /health      – liveness check
 *   POST /api/analyze – proxies a page-analysis request to Gemini
 *
 * The Gemini API key lives only in .env and never reaches the extension.
 *
 * Usage:
 *   cp .env.example .env   # then fill in GEMINI_API_KEY
 *   npm install
 *   npm start
 */

import 'dotenv/config';

import express      from 'express';
import cors         from 'cors';
import rateLimit    from 'express-rate-limit';
import { analyzeWithGemini } from './gemini.js';

// ─── Config ───────────────────────────────────────────────────────────────────

const PORT             = Number(process.env.PORT) || 3000;
const EXTENSION_ORIGIN = process.env.EXTENSION_ORIGIN || '';
const GEMINI_MODEL     = process.env.GEMINI_MODEL || 'gemini-2.5-flash';
const IS_DEV_MODE      = process.env.NODE_ENV !== 'production';
const MAX_CANDIDATES   = 25;
const MAX_BODY_BYTES   = 512 * 1024; // 512 KB

function logDevDiagnostic(event, requestId, details = {}) {
  if (!IS_DEV_MODE) return;
  console.log(`[PointFlow][Diag] ${event}`, { requestId, ...details });
}

// ─── App setup ────────────────────────────────────────────────────────────────

const app = express();

// CORS: allow requests from the Chrome extension and localhost (for testing).
const allowedOrigins = new Set([
  'http://localhost',
  'http://localhost:3000',
  'http://127.0.0.1',
  'http://127.0.0.1:3000'
]);
if (EXTENSION_ORIGIN) {
  allowedOrigins.add(EXTENSION_ORIGIN);
}

app.use(cors({
  origin: (origin, callback) => {
    // Allow requests with no origin (e.g., curl, Postman) only on localhost.
    if (!origin) return callback(null, true);
    if (allowedOrigins.has(origin) || origin.startsWith('chrome-extension://')) {
      return callback(null, true);
    }
    return callback(new Error(`CORS: origin "${origin}" is not allowed.`));
  },
  methods: ['GET', 'POST', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'X-PointFlow-Request-Id']
}));

// Body parsing – enforce a size limit.
app.use(express.json({ limit: MAX_BODY_BYTES }));

// Rate limiting – 30 requests per minute per IP.
const limiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests. Please wait a moment and try again.' }
});
app.use('/api', limiter);

// ─── Routes ───────────────────────────────────────────────────────────────────

/**
 * GET /health
 * Returns a quick status check so the extension can verify the backend is running.
 */
app.get('/health', (_req, res) => {
  res.json({
    status: 'ok',
    model:  GEMINI_MODEL,
    uptime: Math.floor(process.uptime())
  });
});

/**
 * POST /api/analyze
 * Body: { goal: string, pageContext: object, candidates: object[] }
 * Returns: { type, result } matching PointFlowAIReasoner's output format.
 */
app.post('/api/analyze', async (req, res) => {
  const headerReqId = req.get('X-PointFlow-Request-Id');
  const requestId = (typeof headerReqId === 'string' && headerReqId.trim())
    ? headerReqId.trim().slice(0, 64)
    : `pf-srv-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  res.setHeader('X-PointFlow-Request-Id', requestId);

  const { goal, pageContext, candidates } = req.body ?? {};

  // ── Input validation ──────────────────────────────────────────────────────

  if (typeof goal !== 'string' || !goal.trim()) {
    return res.status(400).json({ error: 'Missing or invalid "goal" (must be a non-empty string).', requestId });
  }

  if (!pageContext || typeof pageContext !== 'object' || Array.isArray(pageContext)) {
    return res.status(400).json({ error: 'Missing or invalid "pageContext" (must be an object).', requestId });
  }

  if (!Array.isArray(candidates) || candidates.length === 0) {
    return res.status(400).json({ error: 'Missing or invalid "candidates" (must be a non-empty array).', requestId });
  }

  // Silently cap candidates to the agreed maximum.
  const cappedCandidates = candidates.slice(0, MAX_CANDIDATES);
  const startTime = Date.now();
  logDevDiagnostic('GEMINI_INVOKED', requestId, {
    candidateCount: cappedCandidates.length,
    model: GEMINI_MODEL
  });

  // ── Call Gemini ────────────────────────────────────────────────────────────

  try {
    const result = await analyzeWithGemini(goal.trim(), pageContext, cappedCandidates);
    logDevDiagnostic('GEMINI_SUCCESS', requestId, {
      latencyMs: Date.now() - startTime,
      resultType: result.type,
      elementIndex: result.type === 'single' ? result.result?.elementIndex : undefined
    });
    return res.json(result);
  } catch (err) {
    // Log the full error server-side but never expose the API key or stack.
    const isTimeout = err?.name === 'AbortError' || err?.diagnosticCode === 'GEMINI_TIMEOUT';
    const event = isTimeout ? 'GEMINI_TIMEOUT' : 'GEMINI_API_ERROR';
    const message = err?.message || 'Gemini request failed.';
    logDevDiagnostic(event, requestId, {
      latencyMs: Date.now() - startTime,
      error: message
    });

    // 504 on timeout, 503 on other Gemini errors → caller falls back to local heuristics.
    return res.status(isTimeout ? 504 : 503).json({
      error: message,
      code: event,
      requestId
    });
  }
});

// ─── 404 handler ─────────────────────────────────────────────────────────────

app.use((_req, res) => {
  res.status(404).json({ error: 'Not found.' });
});

// ─── Error handler ────────────────────────────────────────────────────────────

// eslint-disable-next-line no-unused-vars
app.use((err, _req, res, _next) => {
  console.error('[PointFlow] Unhandled error:', err?.message || err);
  res.status(500).json({ error: 'Internal server error.' });
});

// ─── Start ────────────────────────────────────────────────────────────────────

app.listen(PORT, '127.0.0.1', () => {
  console.log(`\n✅  PointFlow backend is running at http://127.0.0.1:${PORT}`);
  console.log(`    Model : ${GEMINI_MODEL}`);
  console.log(`    Health: http://127.0.0.1:${PORT}/health\n`);

  if (!process.env.GEMINI_API_KEY || process.env.GEMINI_API_KEY === 'your_gemini_api_key_here') {
    console.warn('⚠️  GEMINI_API_KEY is not set. Add it to backend/.env to enable Gemini.');
    console.warn('   The extension will fall back to local heuristics until you do.\n');
  }
});
