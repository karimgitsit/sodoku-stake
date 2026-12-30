import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildMiniAppPath,
  MAX_NOTIFICATION_MESSAGE_LENGTH,
  MAX_NOTIFICATION_TITLE_LENGTH,
  NOTIFICATION_API_URL,
  sendBatchToWorldApp,
  sendToWorldApp,
  truncateNotificationText,
} from '../notifications';
import {
  DEFAULT_BROADCAST_MESSAGE,
  DEFAULT_BROADCAST_TITLE,
} from '../../../scripts/send-broadcast';

test('buildMiniAppPath builds valid worldapp:// deeplinks', () => {
  assert.equal(
    buildMiniAppPath('app_123'),
    'worldapp://mini-app?app_id=app_123'
  );
  assert.equal(
    buildMiniAppPath('app_123', '/'),
    'worldapp://mini-app?app_id=app_123'
  );
  assert.equal(
    buildMiniAppPath('app_123', '/?screen=profile'),
    'worldapp://mini-app?app_id=app_123&path=%2F%3Fscreen%3Dprofile'
  );
  assert.equal(
    buildMiniAppPath('app_123', 'rewards'),
    'worldapp://mini-app?app_id=app_123&path=%2Frewards'
  );
  assert.equal(
    buildMiniAppPath('app_123', 'worldapp://mini-app?app_id=app_123&path=/custom'),
    'worldapp://mini-app?app_id=app_123&path=/custom'
  );
  assert.equal(
    buildMiniAppPath('app_123', 'worldid://mini-app?app_id=app_123'),
    'worldid://mini-app?app_id=app_123'
  );
});

test('truncateNotificationText enforces maxLength without splitting surrogate pairs', () => {
  assert.equal(truncateNotificationText('Short', 30), 'Short');
  assert.equal(truncateNotificationText('12345', 5), '12345');

  const truncated = truncateNotificationText('A very long notification title that exceeds thirty characters', 30);
  assert.ok(truncated.length <= 30);
  assert.ok(truncated.endsWith('…'));

  // Emoji sits right on the UTF-16 boundary (2 code units)
  const emojiText = 'a'.repeat(28) + '🧩extra';
  const safeEmoji = truncateNotificationText(emojiText, 30);
  assert.ok(safeEmoji.length <= 30);
  assert.equal(safeEmoji.endsWith('…'), true);
  // Ensure no lone high surrogate (0xD800..0xDBFF)
  assert.equal(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(safeEmoji), false);
});

test('default broadcast copy fits within World API character limits', () => {
  assert.ok(
    DEFAULT_BROADCAST_TITLE.length <= MAX_NOTIFICATION_TITLE_LENGTH,
    `Title length ${DEFAULT_BROADCAST_TITLE.length} exceeds ${MAX_NOTIFICATION_TITLE_LENGTH}`
  );
  assert.ok(
    DEFAULT_BROADCAST_MESSAGE.length <= MAX_NOTIFICATION_MESSAGE_LENGTH,
    `Message length ${DEFAULT_BROADCAST_MESSAGE.length} exceeds ${MAX_NOTIFICATION_MESSAGE_LENGTH}`
  );
});

test('sendBatchToWorldApp sends valid worldapp:// payload, deduplicates wallets, and parses per-wallet results', async () => {
  const calls: Array<{ url: string; body: Record<string, unknown>; auth: string | null }> = [];

  const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    calls.push({
      url: String(input),
      body: JSON.parse(String(init?.body)) as Record<string, unknown>,
      auth: headers.get('Authorization'),
    });

    return new Response(
      JSON.stringify({
        success: true,
        status: 200,
        result: [
          { walletAddress: '0xAAA', sent: true },
          { walletAddress: '0xBBB', sent: false, reason: 'user_not_opted_in' },
        ],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  }) as typeof fetch;

  const res = await sendBatchToWorldApp(
    ['0xAAA', '0xaaa', '0xBBB'],
    '🧩 Title that is way too long for World thirty char limit',
    'Hello players!',
    '/?screen=profile',
    {
      appId: 'app_test_123',
      apiKey: 'secret_key',
      fetchImpl: mockFetch,
    }
  );

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, NOTIFICATION_API_URL);
  assert.equal(calls[0].auth, 'Bearer secret_key');
  assert.deepEqual(calls[0].body.wallet_addresses, ['0xAAA', '0xBBB']);
  assert.equal(
    calls[0].body.mini_app_path,
    'worldapp://mini-app?app_id=app_test_123&path=%2F%3Fscreen%3Dprofile'
  );
  assert.ok(String(calls[0].body.title).length <= MAX_NOTIFICATION_TITLE_LENGTH);

  assert.equal(res.success, true);
  assert.equal(res.results.length, 2);
  assert.deepEqual(res.results[0], { walletAddress: '0xAAA', sent: true, reason: undefined });
  assert.deepEqual(res.results[1], {
    walletAddress: '0xBBB',
    sent: false,
    reason: 'user_not_opted_in',
  });
});

test('sendBatchToWorldApp captures structured World 400 error details instead of bare status code', async () => {
  const mockFetch = (async () =>
    new Response(
      JSON.stringify({
        code: 'validation_error',
        detail: 'mini_app_path must be a valid worldapp deeplink',
        attribute: 'mini_app_path',
      }),
      { status: 400, headers: { 'Content-Type': 'application/json' } }
    )) as typeof fetch;

  const res = await sendBatchToWorldApp(
    ['0xAAA'],
    'Test',
    'Body',
    '/',
    { appId: 'app_test_123', apiKey: 'secret_key', fetchImpl: mockFetch }
  );

  assert.equal(res.success, false);
  assert.equal(res.status, 400);
  assert.match(res.error || '', /API error 400 \(validation_error on mini_app_path\): mini_app_path must be/);
  assert.equal(res.results[0].sent, false);
});

test('sendBatchToWorldApp chunks batches larger than 1000 wallets', async () => {
  const batchSizes: number[] = [];
  const mockFetch = (async (_input: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as { wallet_addresses: string[] };
    batchSizes.push(body.wallet_addresses.length);
    return new Response(
      JSON.stringify({
        success: true,
        status: 200,
        result: body.wallet_addresses.map((walletAddress) => ({ walletAddress, sent: true })),
      }),
      { status: 200 }
    );
  }) as typeof fetch;

  const wallets = Array.from({ length: 1050 }, (_, idx) => `0x${idx.toString(16).padStart(40, '0')}`);
  const res = await sendBatchToWorldApp(wallets, 'Test', 'Body', '/', {
    appId: 'app_test_123',
    apiKey: 'secret_key',
    fetchImpl: mockFetch,
  });

  assert.deepEqual(batchSizes, [1000, 50]);
  assert.equal(res.success, true);
  assert.equal(res.results.length, 1050);
});

test('sendToWorldApp marks HTTP 200 with sent=false as failed with World reason', async () => {
  const prevAppId = process.env.NEXT_PUBLIC_APP_ID;
  const prevKey = process.env.WORLD_API_KEY;
  const prevFetch = globalThis.fetch;

  process.env.NEXT_PUBLIC_APP_ID = 'app_test_123';
  process.env.WORLD_API_KEY = 'secret_key';
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({
        success: true,
        status: 200,
        result: [{ walletAddress: '0x123', sent: false, reason: 'user_not_opted_in' }],
      }),
      { status: 200 }
    )) as typeof fetch;

  try {
    const res = await sendToWorldApp('0x123', 'Hello', 'World', '/?screen=profile');
    assert.equal(res.success, false);
    assert.equal(res.error, 'Not delivered: user_not_opted_in');
    assert.equal(
      res.deepLink,
      'worldapp://mini-app?app_id=app_test_123&path=%2F%3Fscreen%3Dprofile'
    );
  } finally {
    process.env.NEXT_PUBLIC_APP_ID = prevAppId;
    process.env.WORLD_API_KEY = prevKey;
    globalThis.fetch = prevFetch;
  }
});
