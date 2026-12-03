// =============================================================================
// firebase.js — Gemini (Firebase AI Logic) integration.
//
// Role of the LLM: TRANSLATE the user's natural-language conditions into the
// criteria JSON understood by rules.js. It never sees the ledger rows and never
// decides what is an anomaly; its output is validated before being executed.
//
// Configuration (.env.local, see .env.example):
//   VITE_GEMINI_MODEL            model name (default below)
//   VITE_RECAPTCHA_SITE_KEY      App Check site key (required: App Check is enforced on this project)
//   VITE_APPCHECK_PROVIDER       "v3" (default) or "enterprise"
//   VITE_APPCHECK_DEBUG_TOKEN    debug token for localhost (registered in Firebase console)
// =============================================================================
import { initializeApp } from 'firebase/app';
import { initializeAppCheck, ReCaptchaV3Provider, ReCaptchaEnterpriseProvider } from 'firebase/app-check';
import { getAI, getGenerativeModel, GoogleAIBackend, Schema } from 'firebase/ai';
import { FIELDS, OPERATORS, validateCriterion } from './rules.js';

// Firebase web config: these identifiers are public by design (security comes from App Check + API restrictions).
const firebaseConfig = {
  apiKey: 'AIzaSyBJzY5Qe6Tphyp0X2AlZa4dPyiOl7OaVJw',
  authDomain: 'gl-anomaly-analyzer.firebaseapp.com',
  projectId: 'gl-anomaly-analyzer',
  storageBucket: 'gl-anomaly-analyzer.firebasestorage.app',
  messagingSenderId: '200076654802',
  appId: '1:200076654802:web:22fdbcea694de1645e150b',
};

const env = import.meta.env || {};
export const GEMINI_MODEL = env.VITE_GEMINI_MODEL || 'gemini-3.5-flash-lite';

let model = null;
function getModel(extraColumns) {
  if (model) return model;
  if (env.VITE_APPCHECK_DEBUG_TOKEN && typeof self !== 'undefined') {
    // Must be set BEFORE initializeAppCheck. "true" makes the SDK print a new token in the console.
    self.FIREBASE_APPCHECK_DEBUG_TOKEN = env.VITE_APPCHECK_DEBUG_TOKEN === 'true' ? true : env.VITE_APPCHECK_DEBUG_TOKEN;
  }
  const app = initializeApp(firebaseConfig);
  if (env.VITE_RECAPTCHA_SITE_KEY) {
    const Provider = env.VITE_APPCHECK_PROVIDER === 'enterprise' ? ReCaptchaEnterpriseProvider : ReCaptchaV3Provider;
    initializeAppCheck(app, { provider: new Provider(env.VITE_RECAPTCHA_SITE_KEY), isTokenAutoRefreshEnabled: true });
  }
  const ai = getAI(app, { backend: new GoogleAIBackend() });

  const fieldNames = [...Object.keys(FIELDS), ...extraColumns];
  const responseSchema = Schema.object({
    properties: {
      status: Schema.enumString({ enum: ['ok', 'clarification_needed'] }),
      message: Schema.string({ description: 'Short explanation of the interpretation, or the clarification question.' }),
      criteria: Schema.array({
        items: Schema.object({
          properties: {
            label: Schema.string(),
            logic: Schema.enumString({ enum: ['AND', 'OR'] }),
            priority: Schema.enumString({ enum: ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'] }),
            conditions: Schema.array({
              items: Schema.object({
                properties: {
                  field: Schema.enumString({ enum: fieldNames }),
                  operator: Schema.enumString({ enum: Object.keys(OPERATORS) }),
                  value: Schema.string(),
                  value2: Schema.string(),
                },
                optionalProperties: ['value', 'value2'],
              }),
            }),
          },
        }),
      }),
    },
  });

  model = getGenerativeModel(ai, {
    model: GEMINI_MODEL,
    generationConfig: { responseMimeType: 'application/json', responseSchema, temperature: 0 },
  });
  return model;
}

function systemPrompt(catalogue, policy) {
  return `You convert an accounting controller's natural-language conditions (English or French) into filter criteria over a General Ledger.

AVAILABLE FIELDS (name: type, meaning, allowed values when listed):
${JSON.stringify(catalogue, null, 1)}

OPERATORS: ${Object.entries(OPERATORS).map(([k, o]) => `${k} (${o.label})`).join(', ')}.
- "between" uses value and value2 (inclusive). "in"/"not_in" take a comma-separated list in value.
- Dates are compared as text YYYY-MM-DD (or YYYY-MM for a whole month). Amounts are in MAD, numbers without separators.
- Text comparisons are case-insensitive.

COMPANY CONTEXT: approval threshold ${policy.threshold} MAD (invoices at or above it need Approved_By). Automated users start with "${policy.autoPrefix}".

STRICT RULES:
1. Use ONLY the field names and operators listed above. Never invent a field, a code, a supplier or a user.
2. When the user names a value that appears in a field's "values" list, use the exact spelling from that list.
3. Never invent a threshold or a date the user did not give. If a needed number/date is missing or the request is ambiguous, return status "clarification_needed" with a precise question and an empty criteria list.
4. One criterion per distinct check the user asks for. Conditions inside a criterion are combined with "logic".
5. priority: use the one the user states; otherwise MEDIUM.
6. label: a short name for the criterion (max 8 words), in the user's language.
7. You only translate the request; do not judge whether entries are anomalies.
8. Prefer derived fields whenever they express the request: comparisons between Posting_Date and Document_Date use Posting_Lag_Days (posted before the document = Posting_Lag_Days lt 0; posted more than N days late = Posting_Lag_Days gt N); weekends use Posting_Weekday; automated vs manual uses Is_Automated; a whole month uses Posting_Month. Ask for clarification ONLY when a value is missing, a field does not exist, or the meaning is genuinely ambiguous — never when a listed field can express the request.
9. For a supplier/user name that matches several listed values or is misspelled, you may use operator "contains" with the distinctive part of the name (e.g. "maghreb") instead of asking, and say so in message.`;
}

/**
 * @returns {Promise<{criteria: object[], message: string}>}
 * @throws Error with a user-readable message (clarification, config or validation problem)
 */
export async function interpretCriteria(userText, catalogue, policy, extraColumns = []) {
  let result;
  try {
    result = await getModel(extraColumns).generateContent({
      systemInstruction: systemPrompt(catalogue, policy),
      contents: [{ role: 'user', parts: [{ text: userText }] }],
    });
  } catch (err) {
    throw new Error(explainError(err));
  }
  let data;
  try { data = JSON.parse(result.response.text()); } catch { throw new Error('Gemini returned an unreadable answer. Please rephrase or use the manual rule builder.'); }
  if (data.status === 'clarification_needed' || !Array.isArray(data.criteria) || !data.criteria.length) {
    const err = new Error(data.message || 'The request could not be translated into conditions — please rephrase it more precisely.');
    err.clarification = true; // normal outcome, not a failure: the UI shows it as a question
    throw err;
  }
  const criteria = data.criteria.map((c) => ({ ...validateCriterion(c, extraColumns), source: `Gemini (${GEMINI_MODEL})` }));
  return { criteria, message: data.message || '' };
}

function explainError(err) {
  const m = String(err?.message || err);
  if (/grecaptcha/i.test(m)) return 'reCAPTCHA failed to load correctly. Do not add any reCAPTCHA <script> tag in index.html (Firebase loads it), and check VITE_APPCHECK_PROVIDER matches the key type ("enterprise" for a reCAPTCHA Enterprise key). Meanwhile, use the manual rule builder.';
  if (/App Check|401|appCheck/i.test(m)) return `Gemini refused the call: Firebase App Check token missing or invalid. Check that VITE_APPCHECK_PROVIDER ("${env.VITE_APPCHECK_PROVIDER || 'v3'}") matches the provider registered in Firebase console > App Check, that this domain (${typeof location !== 'undefined' ? location.hostname : 'localhost'}) is allowed for the reCAPTCHA key, or use VITE_APPCHECK_DEBUG_TOKEN — see dev_log.md § 7. Meanwhile, use the manual rule builder.`;
  if (/404|not found|model/i.test(m) && /model/i.test(m)) return `Model "${GEMINI_MODEL}" is not available for this project. Set VITE_GEMINI_MODEL in .env.local to a model listed in Firebase console > AI Logic.`;
  if (/403|permission|API has not been used|disabled/i.test(m)) return 'Firebase AI Logic / Gemini Developer API is not enabled for this Firebase project (Firebase console > AI Logic > Get started).';
  if (/429|quota|exhausted/i.test(m)) return 'Gemini quota exceeded — wait a minute or use the manual rule builder.';
  if (/fetch|network|Failed to fetch/i.test(m)) return 'Network error while calling Gemini. Check the connection or use the manual rule builder.';
  return 'Gemini error: ' + m.slice(0, 300);
}
