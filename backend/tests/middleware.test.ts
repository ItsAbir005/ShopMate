import { test, mock, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';

process.env.JWT_SECRET = 'test-secret';

import { authMiddleware } from '../src/middleware/auth.middleware';
import { adminMiddleware } from '../src/middleware/admin.middleware';
import { User } from '../src/models/User';

function fakeRes() {
    const res: any = { statusCode: 200, body: undefined };
    res.status = (code: number) => { res.statusCode = code; return res; };
    res.json = (body: unknown) => { res.body = body; return res; };
    return res;
}

function stubUser(found: unknown) {
    mock.method(User, 'findById', () => ({ select: async () => found }));
}

beforeEach(() => mock.restoreAll());

test('auth: rejects a request with no Authorization header', async () => {
    const res = fakeRes();
    let called = false;
    await authMiddleware({ headers: {} } as any, res, () => { called = true; });
    assert.equal(res.statusCode, 401);
    assert.equal(called, false);
});

test('auth: rejects a token that is not a Bearer token', async () => {
    const res = fakeRes();
    await authMiddleware({ headers: { authorization: 'Basic abc' } } as any, res, () => {});
    assert.equal(res.statusCode, 401);
});

test('auth: rejects a token signed with the wrong secret', async () => {
    const res = fakeRes();
    const bad = jwt.sign({ id: 'u1' }, 'another-secret');
    await authMiddleware({ headers: { authorization: `Bearer ${bad}` } } as any, res, () => {});
    assert.equal(res.statusCode, 401);
});

test('auth: rejects a valid token whose user no longer exists', async () => {
    stubUser(null);
    const res = fakeRes();
    const token = jwt.sign({ id: 'u1' }, 'test-secret');
    await authMiddleware({ headers: { authorization: `Bearer ${token}` } } as any, res, () => {});
    assert.equal(res.statusCode, 401);
});

test('auth: blocks a blocked account with 403', async () => {
    stubUser({ _id: 'u1', isBlocked: true });
    const res = fakeRes();
    let called = false;
    const token = jwt.sign({ id: 'u1' }, 'test-secret');
    await authMiddleware({ headers: { authorization: `Bearer ${token}` } } as any, res, () => { called = true; });
    assert.equal(res.statusCode, 403);
    assert.equal(called, false);
});

test('auth: attaches the user and calls next for a valid token', async () => {
    const user = { _id: 'u1', isBlocked: false, role: 'user' };
    stubUser(user);
    const res = fakeRes();
    const req: any = { headers: { authorization: `Bearer ${jwt.sign({ id: 'u1' }, 'test-secret')}` } };
    let called = false;
    await authMiddleware(req, res, () => { called = true; });
    assert.equal(called, true);
    assert.equal(req.user, user);
});

test('admin: lets admins through', () => {
    let called = false;
    adminMiddleware({ user: { role: 'admin' } } as any, fakeRes(), () => { called = true; });
    assert.equal(called, true);
});

test('admin: returns 403 for a normal user and for no user', () => {
    for (const user of [{ role: 'user' }, undefined]) {
        const res = fakeRes();
        let called = false;
        adminMiddleware({ user } as any, res, () => { called = true; });
        assert.equal(res.statusCode, 403);
        assert.equal(called, false);
    }
});
