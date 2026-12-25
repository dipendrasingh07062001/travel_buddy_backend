import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import type * as EnvModule from '../src/config/env.js';

const allowedOrigin = 'https://app.example.test';
vi.mock('../src/config/env.js', async (importOriginal) => {
  const original = await importOriginal<typeof EnvModule>();
  return {
    ...original,
    env: { ...original.env, CORS_ORIGINS: 'https://app.example.test' },
  };
});

const { buildApp } = await import('../src/app.js');
const app = buildApp({ logger: false });

function preflight(origin: string, method: string) {
  return app.inject({
    method: 'OPTIONS',
    url: '/api/v1/me/profile',
    headers: {
      origin,
      'access-control-request-method': method,
      'access-control-request-headers': 'authorization,content-type',
    },
  });
}

describe('CORS', () => {
  beforeAll(async () => {
    await app.ready();
  });
  afterAll(async () => {
    await app.close();
  });

  it.each(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'])(
    'lets an allowed web app send %s',
    async (method) => {
      const response = await preflight(allowedOrigin, method);
      expect(response.statusCode).toBe(204);
      expect(response.headers['access-control-allow-origin']).toBe(
        allowedOrigin,
      );
      expect(
        String(response.headers['access-control-allow-methods']).split(/,\s*/),
      ).toContain(method);
    },
  );

  it('does not allow other origins', async () => {
    const response = await preflight('https://other.example.test', 'PATCH');
    expect(response.headers['access-control-allow-origin']).toBeUndefined();
  });
});
