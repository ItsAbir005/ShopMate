import { test, mock, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import axios from 'axios';

process.env.PAYPAL_CLIENT_ID = 'id';
process.env.PAYPAL_CLIENT_SECRET = 'secret';
process.env.PAYPAL_WEBHOOK_ID = 'WH-1';
process.env.PAYPAL_ENV = 'sandbox';

import { PayPalProvider } from '../src/modules/payment/providers/paypal.provider';

type Call = { url: string; body: any; config: any };

/** Replace axios so no network is used: the token call and the API client are both faked. */
function fakeAxios(apiReply: (url: string, body: any) => any) {
    const calls: Call[] = [];
    const tokenCalls: unknown[] = [];
    mock.method(axios, 'post', async (...args: unknown[]) => {
        tokenCalls.push(args);
        return { data: { access_token: 'tok', expires_in: 3600 } };
    });
    mock.method(axios, 'create', () => ({
        post: async (url: string, body: any, config: any) => {
            calls.push({ url, body, config });
            return { data: apiReply(url, body) };
        },
    }));
    return { calls, tokenCalls };
}

beforeEach(() => mock.restoreAll());

const HEADERS = {
    'paypal-auth-algo': 'SHA256withRSA',
    'paypal-cert-url': 'https://api.sandbox.paypal.com/cert.pem',
    'paypal-transmission-id': 't1',
    'paypal-transmission-sig': 'sig',
    'paypal-transmission-time': '2026-01-01T00:00:00Z',
};
const EVENT = JSON.stringify({ id: 'E1', event_type: 'PAYMENT.CAPTURE.COMPLETED', resource: { id: 'C1' } });

test('createPayment: server-side 2-decimal amount and idempotency key', async () => {
    const { calls } = fakeAxios(() => ({ id: 'PP-ORDER-1', status: 'CREATED' }));
    const result = await new PayPalProvider().createPayment({ _id: 'abc123', total_amount: 49.5 } as any);
    assert.equal(result.paypalOrderId, 'PP-ORDER-1');
    assert.equal(calls[0].url, '/v2/checkout/orders');
    assert.equal(calls[0].body.purchase_units[0].amount.value, '49.50');
    assert.equal(calls[0].config.headers['PayPal-Request-Id'], 'order-abc123');
});

test('access token is cached between calls', async () => {
    const { tokenCalls } = fakeAxios(() => ({ id: 'X', status: 'CREATED' }));
    const provider = new PayPalProvider();
    await provider.createPayment({ _id: 'a', total_amount: 1 } as any);
    await provider.createPayment({ _id: 'b', total_amount: 2 } as any);
    assert.equal(tokenCalls.length, 1);
});

test('capture: success only when the capture status is COMPLETED, with a stable idempotency key', async () => {
    const reply = (status: string) => () => ({
        id: 'PP1', status, purchase_units: [{ reference_id: 'o1', payments: { captures: [{ id: 'CAP1', status }] } }],
    });
    let f = fakeAxios(reply('COMPLETED'));
    const ok = await new PayPalProvider().capture('PP1');
    assert.equal(ok.success, true);
    assert.equal(ok.captureId, 'CAP1');
    assert.equal(f.calls[0].config.headers['PayPal-Request-Id'], 'capture-PP1');

    mock.restoreAll();
    f = fakeAxios(reply('PENDING'));
    assert.equal((await new PayPalProvider().capture('PP1')).success, false);
});

test('refund: sends the partial amount and treats PENDING as accepted', async () => {
    const { calls } = fakeAxios(() => ({ id: 'R1', status: 'PENDING', amount: { value: '5.00', currency_code: 'USD' } }));
    const r = await new PayPalProvider().refund('CAP1', 5);
    assert.equal(r.success, true);
    assert.equal(r.amount, 5);
    assert.deepEqual(calls[0].body.amount, { value: '5.00', currency_code: 'USD' });
});

test('webhook: rejects invalid JSON', async () => {
    const r = await new PayPalProvider().verifyWebhook(HEADERS, 'not json');
    assert.equal(r.isValid, false);
});

test('webhook: rejects a request that is missing signature headers', async () => {
    const { calls } = fakeAxios(() => ({ verification_status: 'SUCCESS' }));
    const r = await new PayPalProvider().verifyWebhook({}, EVENT);
    assert.equal(r.isValid, false);
    assert.equal(calls.length, 0);
});

test('webhook: valid only when PayPal answers SUCCESS', async () => {
    fakeAxios(() => ({ verification_status: 'SUCCESS' }));
    assert.equal((await new PayPalProvider().verifyWebhook(HEADERS, EVENT)).isValid, true);
    mock.restoreAll();
    fakeAxios(() => ({ verification_status: 'FAILURE' }));
    assert.equal((await new PayPalProvider().verifyWebhook(HEADERS, EVENT)).isValid, false);
});

test('webhook: live mode without PAYPAL_WEBHOOK_ID rejects the event', async () => {
    const saved = { id: process.env.PAYPAL_WEBHOOK_ID, env: process.env.PAYPAL_ENV };
    delete process.env.PAYPAL_WEBHOOK_ID;
    process.env.PAYPAL_ENV = 'live';
    try {
        const r = await new PayPalProvider().verifyWebhook(HEADERS, EVENT);
        assert.equal(r.isValid, false);
        assert.match(r.error ?? '', /PAYPAL_WEBHOOK_ID/);
    } finally {
        process.env.PAYPAL_WEBHOOK_ID = saved.id;
        process.env.PAYPAL_ENV = saved.env;
    }
});

test('webhook: sandbox without PAYPAL_WEBHOOK_ID still allows local testing', async () => {
    const saved = process.env.PAYPAL_WEBHOOK_ID;
    delete process.env.PAYPAL_WEBHOOK_ID;
    try {
        const r = await new PayPalProvider().verifyWebhook(HEADERS, EVENT);
        assert.equal(r.isValid, true);
    } finally {
        process.env.PAYPAL_WEBHOOK_ID = saved;
    }
});
