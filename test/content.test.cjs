const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');

const root = join(__dirname, '..', 'extension');
const manifest = JSON.parse(readFileSync(join(root, 'manifest.json')));
const url = 'https://www.goodreads.com/book/show/123.fixture';
const { js } = manifest.content_scripts.find(({ matches }) =>
    matches.includes('*://www.goodreads.com/book/show/*'));
const readScript = file => readFileSync(join(root, file), 'utf8');

function fixture({ anchorAt = 0, reviewsAt = 0, reply, fail = false } = {}) {
    const timers = [];
    const requests = [];
    const elements = [];
    let rounds = 0;
    let listener;
    const description = { parentNode: { insertBefore(element) { elements.push(element); } } };
    const anchor = {
        nextElementSibling: {
            querySelectorAll(selector) {
                assert.equal(selector, '.ReviewText__content .TruncatedContent__text .Formatted');
                return rounds >= reviewsAt ? [{ innerText: 'A memorable book.' }] : [];
            }
        }
    };
    const runtime = {
        onMessage: { addListener(fn) { listener = fn; } },
        sendMessage(message, cb) {
            requests.push(JSON.parse(JSON.stringify(message)));
            if (reply === 'missing') cb(undefined);
            else if (reply === 'empty') cb({ consensus: '  ' });
            else if (reply === 'disconnected') {
                runtime.lastError = { message: 'No receiver' };
                cb({ consensus: 'Stale response' });
                delete runtime.lastError;
            } else {
                assert.equal(listener(message, {}, cb), true);
            }
        }
    };
    vm.runInNewContext(readScript(manifest.background.service_worker), {
        chrome: { runtime },
        async fetch(endpoint, options) {
            assert.equal(endpoint, 'https://goodreads-tan.vercel.app/api/summarize');
            assert.equal(options.method, 'POST');
            assert.deepEqual(JSON.parse(options.body), { reviews: 'A memorable book.' });
            return { ok: !fail, status: fail ? 503 : 200, async json() {
                return { text: 'Fixture consensus.' };
            } };
        }
    });
    const document = {
        createElement() {
            return { style: {}, children: [], setAttribute() {}, appendChild(child) {
                this.children.push(child);
            } };
        },
        querySelector(selector) {
            if (selector === '#CommunityReviews') return rounds >= anchorAt ? anchor : null;
            assert.equal(selector, '.BookPageMetadataSection__description');
            return description;
        }
    };
    const context = vm.createContext({
        window: { location: { href: url } },
        chrome: { runtime },
        document,
        setTimeout(fn, delay) { timers.push({ fn, delay }); }
    });
    return {
        requests,
        async run() {
            for (const file of js) vm.runInContext(readScript(file), context);
            while (timers.length) {
                assert.ok(++rounds <= 10, 'polling exceeded the fixture limit');
                const { fn, delay } = timers.shift();
                assert.equal(delay, 1000);
                fn();
                await new Promise(setImmediate);
            }
            await new Promise(setImmediate);
            assert.equal(elements.length, 1);
            return elements[0].children[0].children[0].children[0].children[1].innerText;
        }
    };
}

test('manifest content script finds a late anchor and late reviews, then renders worker output', async () => {
    const page = fixture({ anchorAt: 2, reviewsAt: 3 });
    assert.equal(await page.run(), 'Fixture consensus.');
    assert.deepEqual(page.requests, [{ reviews: ['A memorable book.'] }]);
});

for (const [label, timing] of [
    ['no reviews anchor', { anchorAt: Infinity }],
    ['no review text', { reviewsAt: Infinity }]
]) {
    test(label + ' stops polling without messaging the worker', async () => {
        const page = fixture(timing);
        assert.equal(await page.run(), 'No community reviews available to summarize.');
        assert.deepEqual(page.requests, []);
    });
}

for (const reply of ['missing', 'empty', 'disconnected']) {
    test(reply + ' response leaves a readable fallback', async () => {
        const page = fixture({ reply });
        assert.equal(await page.run(), 'Review consensus unavailable.');
        assert.equal(page.requests.length, 1);
    });
}

test('worker reports a failed HTTP request back to the content script', async () => {
    const page = fixture({ fail: true });
    assert.equal(await page.run(), 'Review consensus unavailable.');
    assert.equal(page.requests.length, 1);
});
