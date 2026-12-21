import { readFile } from 'node:fs/promises';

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

interface Operation {
  tags?: string[];
}
interface OpenApiDocument {
  tags: Array<{ name: string }>;
  paths: Record<string, Record<string, Operation>>;
}

// Written out, not imported, so a typo or reordering in api-tags.ts fails too.
const adminTagNames = [
  'Admin: Accounts',
  'Admin: Moderation',
  'Admin: Restrictions',
  'Admin: Staff roles',
  'Admin: Data requests',
  'Admin: Communities',
  'Admin: Metrics',
];
const rootTagOrder = [
  'System',
  'Authentication',
  'Policies',
  'Profiles',
  'Account data',
  'Trips',
  'Trip alerts',
  'Communities',
  'Connections',
  'Safety',
  'Moderation',
  'Messaging',
  'Notifications',
  'Email notifications',
  'Trip Room',
  'Expenses',
  'Realtime',
  ...adminTagNames,
];
const httpMethods = [
  'get',
  'put',
  'post',
  'delete',
  'patch',
  'options',
  'head',
  'trace',
];

async function openApi(): Promise<OpenApiDocument> {
  return (await app.inject({ method: 'GET', url: '/docs/json' })).json();
}

function operations(document: OpenApiDocument) {
  return Object.entries(document.paths).flatMap(([path, item]) =>
    httpMethods
      .filter((method) => item[method])
      .map((method) => ({ method, path, operation: item[method]! })),
  );
}

// Endpoint rows in docs/admin-api.md: | `GET` | `/api/v1/admin/...` | ...
function indexedAdminEndpoints(markdown: string): string[] {
  const endpoints: string[] = [];
  for (const line of markdown.split(/\r?\n/)) {
    const match =
      /^\|\s*`([A-Z]+)`\s*\|\s*`(\/api\/v1\/admin\/[^`]*)`\s*\|/.exec(line);
    if (match) endpoints.push(`${match[1]} ${match[2]}`);
  }
  return endpoints;
}

describe('admin API grouping', () => {
  it('lists every tag in order, with the admin tags last', async () => {
    const document = await openApi();
    expect(document.tags.map((tag) => tag.name)).toEqual(rootTagOrder);
    const listed = new Set(rootTagOrder);
    for (const { operation } of operations(document)) {
      for (const tag of operation.tags ?? []) expect(listed).toContain(tag);
    }
  });

  it('tags every admin endpoint, and only admin endpoints, as Admin', async () => {
    for (const { path, operation } of operations(await openApi())) {
      const adminTags = (operation.tags ?? []).filter((tag) =>
        adminTagNames.includes(tag),
      );
      if (path.startsWith('/api/v1/admin/')) {
        expect(operation.tags, path).toHaveLength(1);
        expect(adminTags, path).toHaveLength(1);
      } else {
        expect(adminTags, path).toEqual([]);
      }
    }
  });

  it('keeps the user restrictions route under Moderation', async () => {
    const document = await openApi();
    expect(document.paths['/api/v1/me/restrictions']?.get?.tags).toEqual([
      'Moderation',
    ]);
  });

  it('lists exactly the admin endpoints in docs/admin-api.md', async () => {
    const indexed = indexedAdminEndpoints(
      await readFile(new URL('../docs/admin-api.md', import.meta.url), 'utf8'),
    );
    expect(new Set(indexed).size, 'duplicate rows in the index').toBe(
      indexed.length,
    );
    const actual = operations(await openApi())
      .filter(({ path }) => path.startsWith('/api/v1/admin/'))
      .map(({ method, path }) => `${method.toUpperCase()} ${path}`);
    expect({
      missingFromIndex: actual.filter((entry) => !indexed.includes(entry)),
      notInApi: indexed.filter((entry) => !actual.includes(entry)),
    }).toEqual({ missingFromIndex: [], notInApi: [] });
    expect(indexed).toHaveLength(28);
  });
});
