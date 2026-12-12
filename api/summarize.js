const { GoogleGenerativeAI, HarmBlockThreshold, HarmCategory } = require("@google/generative-ai");

const EXTENSION_ORIGIN = 'chrome-extension://klpimcobgdoeidognoplffkaajjialid';
const MAX_REVIEWS_LENGTH = 50000;
const MODEL = 'gemini-3.1-flash-lite';

function upstreamMetadata(error) {
    const providerStatus = Number.isInteger(error?.status) && error.status >= 400 &&
        error.status <= 599 ? error.status : null;
    const metadata = { model: MODEL, providerStatus };
    if (providerStatus !== 429 || !Array.isArray(error.errorDetails)) return metadata;
    for (const detail of error.errorDetails) {
        if (detail?.['@type'] === 'type.googleapis.com/google.rpc.RetryInfo' &&
            typeof detail.retryDelay === 'string' &&
            /^[0-9]{1,8}(?:\.[0-9]{1,9})?s$/.test(detail.retryDelay)) {
            metadata.retryAfterSeconds = Number(detail.retryDelay.slice(0, -1));
        }
        if (detail?.['@type'] === 'type.googleapis.com/google.rpc.QuotaFailure' &&
            Array.isArray(detail.violations)) {
            const limits = detail.violations.slice(0, 10).map(v => v?.quotaValue)
                .filter(value => (typeof value === 'number' || typeof value === 'string') &&
                    /^[0-9]{1,12}$/.test(String(value))).map(Number);
            if (limits.length) metadata.quotaLimits = [...new Set(limits)];
        }
    }
    return metadata;
}

export default async function handler(req, res) {
    const origin = req.headers.origin;

    if (origin !== EXTENSION_ORIGIN) {
        return res.status(403).json({ error: 'Forbidden' });
    }

    if (req.method === 'OPTIONS') {
        return res.status(204).end();
    }

    if (req.method !== 'POST') {
        return res.status(405).json({ error: 'Method Not Allowed' });
    }

    const { reviews } = req.body || {};

    if (typeof reviews !== 'string' || reviews.length < 1 || reviews.length > MAX_REVIEWS_LENGTH) {
        return res.status(400).json({ error: 'Invalid reviews' });
    }

    const prompt = `Write a concise Goodreads review consensus based on the reviews below. Use 45 to 65 words total, with 65 words as a hard maximum. Prefer 2 sentences and never exceed 3. Begin with "Readers said" and focus only on the strongest points of agreement or disagreement. Do not include a title, bullets, or lengthy examples. Reviews: ${reviews}`;

    // Access your API key as an environment variable
    const API_KEY = process.env.GEMINI_API_KEY;
    const genAI = new GoogleGenerativeAI(API_KEY);
    
    // This seems like overkill, but some books were being blocked
    const safetySettings = [
        {
          category: HarmCategory.HARM_CATEGORY_HARASSMENT,
          threshold: HarmBlockThreshold.BLOCK_NONE,
        },
        {
          category: HarmCategory.HARM_CATEGORY_HATE_SPEECH,
          threshold: HarmBlockThreshold.BLOCK_NONE,
        },
        {
          category: HarmCategory.HARM_CATEGORY_SEXUALLY_EXPLICIT,
          threshold: HarmBlockThreshold.BLOCK_NONE,
        },
        {
          category: HarmCategory.HARM_CATEGORY_DANGEROUS_CONTENT,
          threshold: HarmBlockThreshold.BLOCK_NONE,
        },
      ]
      const model = genAI.getGenerativeModel({
        model: MODEL,
        safetySettings,
        generationConfig: {
          maxOutputTokens: 128,
        },
      });
    let response;
    try {
        ({ response } = await model.generateContent(prompt));
        response = await response;
    } catch (error) {
        const metadata = upstreamMetadata(error);
        const limited = metadata.providerStatus === 429;
        console.warn('Gemini summary failed', metadata);
        return res.status(limited ? 429 : 502).json({
            error: limited ? 'Gemini quota or rate limit reached' : 'Gemini request failed',
            ...metadata,
        });
    }

    const candidate = response?.candidates?.[0];
    if (candidate?.finishReason === 'MAX_TOKENS') {
        return res.status(502).json({ error: 'Gemini summary truncated', model: MODEL });
    }
    const parts = candidate?.content?.parts;
    const text = Array.isArray(parts) ? parts.filter(part => !part?.thought &&
        typeof part?.text === 'string').map(part => part.text).join('').trim() : '';
    if (candidate?.finishReason !== 'STOP' || !text) {
        return res.status(502).json({ error: 'Gemini returned no complete summary', model: MODEL });
    }
    return res.status(200).json({ text });
}
