import assert from 'node:assert/strict';
import test from 'node:test';
import { onRequestPost } from '../functions/api/auth.ts';

function request(key: string) {
  return new Request('https://mfhry.store/api/auth', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ key }),
  });
}

test('管理员口令校验接受正确密钥', async () => {
  const response = await onRequestPost({ env: { ADMIN_KEY: 'correct-key' }, request: request('correct-key') });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true });
});

test('管理员口令校验拒绝错误密钥', async () => {
  const response = await onRequestPost({ env: { ADMIN_KEY: 'correct-key' }, request: request('wrong-key') });
  assert.equal(response.status, 403);
});

test('管理员口令校验在未配置时返回服务端错误', async () => {
  const response = await onRequestPost({ env: {}, request: request('correct-key') });
  assert.equal(response.status, 500);
});
