const EXTENSION_ORIGIN = 'chrome-extension://klpimcobgdoeidognoplffkaajjialid';
const MAX_REVIEWS_LENGTH = 50000;
const BASELINE_MODEL = 'gemini-3.1-flash-lite';
const HYDROGEN_MODEL = 'gemini-4-hydrogen';

function upstreamMetadata(error, model) {
    const providerStatus = Number.isInteger(error?.status) && error.status >= 400 &&
        error.status <= 599 ? error.status : null;
    const metadata = { model, providerStatus };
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

    const model = process.env.GEMINI_SUMMARY_MODEL === HYDROGEN_MODEL
        ? HYDROGEN_MODEL : BASELINE_MODEL;
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) return res.status(503).json({ error: 'Gemini is not configured', model });

    // Reasoning shares the generation budget. Keep the prompt's 65-word answer
    // limit, but leave room for Hydrogen to reason before emitting the answer.
    const generationConfig = model === HYDROGEN_MODEL
        ? { maxOutputTokens: 2048, thinkingConfig: { thinkingLevel: 'LOW' } }
        : { maxOutputTokens: 128 };
    const safetySettings = ['HARASSMENT', 'HATE_SPEECH', 'SEXUALLY_EXPLICIT',
        'DANGEROUS_CONTENT'].map(category => ({
        category: 'HARM_CATEGORY_' + category, threshold: 'BLOCK_NONE',
    }));
    let response;
    try {
        const upstream = await fetch(
            'https://generativelanguage.googleapis.com/v1beta/models/' + model + ':generateContent',
            {
                method: 'POST',
                redirect: 'error',
                signal: AbortSignal.timeout(25000),
                headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
                body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }],
                    generationConfig, safetySettings }),
            }
        );
        if (!upstream.ok) {
            const body = await upstream.json().catch(() => null);
            throw { status: upstream.status, errorDetails: body?.error?.details };
        }
        response = await upstream.json();
    } catch (error) {
        const metadata = upstreamMetadata(error, model);
        const limited = metadata.providerStatus === 429;
        console.warn('Gemini summary failed', metadata);
        return res.status(limited ? 429 : 502).json({
            error: limited ? 'Gemini quota or rate limit reached' : 'Gemini request failed',
            ...metadata,
        });
    }

    const candidate = response?.candidates?.[0];
    if (candidate?.finishReason === 'MAX_TOKENS') {
        return res.status(502).json({ error: 'Gemini summary truncated', model });
    }
    const parts = candidate?.content?.parts;
    const text = Array.isArray(parts) ? parts.filter(part => !part?.thought &&
        typeof part?.text === 'string').map(part => part.text).join('').trim() : '';
    if (candidate?.finishReason !== 'STOP' || !text) {
        return res.status(502).json({ error: 'Gemini returned no complete summary', model });
    }
    return res.status(200).json({ text });
}
