const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');

const source = readFileSync(join(__dirname, '../api/summarize.js'), 'utf8')
    .replace('export default async function handler', 'module.exports = async function handler');

async function summarize(generateContent) {
    const logs = [];
    const module = {};
    vm.runInNewContext(source, {
        module,
        process: { env: { GEMINI_API_KEY: 'synthetic-key' } },
        console: { warn: (...args) => logs.push(args) },
        require: () => ({
            GoogleGenerativeAI: class { getGenerativeModel() { return { generateContent }; } },
            HarmCategory: {},
            HarmBlockThreshold: {},
        }),
    });
    const res = {
        status(status) { this.code = status; return this; },
        json(json) { this.body = json; },
    };
    await module.exports({
        method: 'POST',
        headers: { origin: 'chrome-extension://klpimcobgdoeidognoplffkaajjialid' },
        body: { reviews: 'Fictional review: good characters, slow pacing.' },
    }, res);
    return JSON.parse(JSON.stringify({ status: res.code, body: res.body, logs }));
}

test('429 reports only allowlisted diagnostics including a zero quota', async () => {
    const result = await summarize(async () => {
        throw Object.assign(new Error('private-key project-id raw-provider-body'), {
            status: 429, headers: { secret: 'private-key' },
            errorDetails: [
                { '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '9.5s' },
                { '@type': 'type.googleapis.com/google.rpc.QuotaFailure', violations: [
                    { quotaValue: '0', subject: 'project-id', description: 'private-key' },
                    { quotaValue: 'project-id' },
                ] },
            ],
        });
    });
    const diagnostics = { model: 'gemini-3.1-flash-lite', providerStatus: 429,
        retryAfterSeconds: 9.5, quotaLimits: [0] };
    assert.deepEqual(result, {
        status: 429, body: { error: 'Gemini quota or rate limit reached', ...diagnostics },
        logs: [['Gemini summary failed', diagnostics]],
    });
});

test('bare 429 does not infer a quota value or a retry time', async () => {
    const { body, status } = await summarize(async () => { throw { status: 429 }; });
    assert.equal(status, 429);
    assert.equal(body.providerStatus, 429);
    assert.equal(body.quotaLimits, undefined);
    assert.equal(body.retryAfterSeconds, undefined);
});

test('successful response joins answer parts and omits thoughts', async () => {
    const result = await summarize(async () => ({ response: { candidates: [{
        finishReason: 'STOP', content: { parts: [
            { text: 'Hidden reasoning', thought: true }, { text: ' Readers said ' },
            { text: 'the fictional characters were compelling. ' },
        ] },
    }] } }));
    assert.deepEqual(result, { status: 200,
        body: { text: 'Readers said the fictional characters were compelling.' }, logs: [] });
});

test('truncation rejects partial text even when Gemini returns HTTP success', async () => {
    const { status, body } = await summarize(async () => ({ response: { candidates: [{
        finishReason: 'MAX_TOKENS', content: { parts: [{ text: 'Readers said that' }] },
    }] } }));
    assert.equal(status, 502);
    assert.equal(body.error, 'Gemini summary truncated');
    assert.equal(body.text, undefined);
});

test('no answer text cannot become a successful summary', async () => {
    const { status, body } = await summarize(async () => ({ response: { candidates: [{
        finishReason: 'STOP', content: { parts: [{ text: 'hidden', thought: true }] },
    }] } }));
    assert.equal(status, 502);
    assert.equal(body.error, 'Gemini returned no complete summary');
});
