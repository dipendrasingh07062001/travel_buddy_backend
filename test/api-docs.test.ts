import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';

// The docs routes read no data, so the real app needs no database stand-ins.
// This catches a dependency update that breaks Swagger UI or its static files.
const app = buildApp({ logger: false, storage: null, policyCatalog: null });

beforeAll(async () => app.ready());
afterAll(async () => app.close());

describe('API documentation', () => {
  it.each([
    ['/docs', 'text/html'],
    ['/docs/static/swagger-ui.css', 'text/css'],
    ['/docs/static/swagger-ui-bundle.js', 'javascript'],
    ['/docs/json', 'application/json'],
  ])('serves %s', async (url, type) => {
    const response = await app.inject({ method: 'GET', url });
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toContain(type);
    expect(response.body.length).toBeGreaterThan(0);
  });

  it('describes the API in the OpenAPI document', async () => {
    const response = await app.inject({ method: 'GET', url: '/docs/json' });
    expect(response.json()).toMatchObject({
      openapi: expect.any(String),
      info: { title: 'Travel Buddy API' },
    });
    expect(Object.keys(response.json().paths).length).toBeGreaterThan(0);
  });
});
