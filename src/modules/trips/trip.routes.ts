import type { FastifyInstance } from 'fastify';

import { authenticateRequest } from '../auth/auth.service.js';
import type { AuthRouteDependencies } from '../auth/auth.types.js';
import { prismaTripManagementRepository } from './trip-management.repository.js';
import {
  createTrip,
  publishConfirmation,
  transitionTrip,
  updateTrip,
  type CreateTripBody,
  type TripAction,
  type UpdateTripBody,
  type VersionBody,
} from './trip-management.service.js';
import type {
  ListOwnedTripsQuery,
  TripManagementRepository,
} from './trip-management.types.js';
import { presentOwnedTrip, presentTrip } from './trip.presenter.js';
import {
  destinationNameProperty,
  sharedCommunityIdProperty,
  sharedCommunitySchema,
  tripDestinationSchema,
} from './trip-destination.js';
import { prismaTripRepository } from './trip.repository.js';
import {
  tripDateModeValues,
  tripStatusValues,
  tripTransportValues as transportValues,
  type ListTripsQuery,
  type TripRepository,
} from './trip.types.js';
import {
  normalizeTripSearchQuery,
  tripSearchQueryProperties,
} from './trip-search.query.js';

export interface TripRouteDependencies {
  repository: TripRepository;
  managementRepository: TripManagementRepository;
}

interface TripParams {
  tripId: string;
}

export const publicTripSchema = {
  type: 'object',
  required: [
    'id',
    'originCity',
    'destination',
    'sharedCommunity',
    'startDate',
    'endDate',
    'dateMode',
    'weekendsOnly',
    'flexibilityDays',
    'durationDays',
    'budget',
    'group',
    'transport',
    'description',
    'status',
    'owner',
    'publishedAt',
  ],
  properties: {
    id: { type: 'string', format: 'uuid' },
    originCity: { type: 'string' },
    destination: tripDestinationSchema,
    sharedCommunity: sharedCommunitySchema,
    startDate: { type: 'string', format: 'date' },
    endDate: { type: 'string', format: 'date' },
    dateMode: {
      type: 'string',
      enum: tripDateModeValues,
      description:
        'EXACT: the dates are the trip. WINDOW: a trip of durationDays somewhere between startDate and endDate.',
    },
    weekendsOnly: { type: 'boolean' },
    flexibilityDays: { type: 'integer' },
    durationDays: { type: 'integer' },
    budget: {
      type: 'object',
      description:
        'An approximate range per person, set by the owner; not a quote.',
      required: ['minimum', 'maximum', 'currency'],
      properties: {
        minimum: { anyOf: [{ type: 'string' }, { type: 'null' }] },
        maximum: { anyOf: [{ type: 'string' }, { type: 'null' }] },
        currency: { type: 'string' },
      },
    },
    group: {
      type: 'object',
      required: ['currentSize', 'desiredSize', 'availableSpaces'],
      properties: {
        currentSize: { type: 'integer' },
        desiredSize: { type: 'integer' },
        availableSpaces: { type: 'integer' },
      },
    },
    transport: { type: 'string', enum: transportValues },
    description: { anyOf: [{ type: 'string' }, { type: 'null' }] },
    status: { type: 'string', enum: ['PUBLISHED', 'FULL'] },
    owner: {
      type: 'object',
      required: ['id', 'displayName'],
      properties: {
        id: { type: 'string', format: 'uuid' },
        displayName: { anyOf: [{ type: 'string' }, { type: 'null' }] },
      },
    },
    publishedAt: {
      anyOf: [{ type: 'string', format: 'date-time' }, { type: 'null' }],
    },
  },
} as const;

const ownedTripSchema = {
  ...publicTripSchema,
  required: [
    ...publicTripSchema.required,
    'version',
    'moderationRemovedAt',
    'publishConfirmation',
    'createdAt',
    'updatedAt',
  ],
  properties: {
    ...publicTripSchema.properties,
    status: { type: 'string', enum: tripStatusValues },
    version: { type: 'integer', minimum: 1 },
    moderationRemovedAt: {
      anyOf: [{ type: 'string', format: 'date-time' }, { type: 'null' }],
    },
    publishConfirmation: {
      description:
        'When the owner last confirmed the plan at publish, and the wording version. null if never confirmed, including trips published before confirmations were recorded.',
      anyOf: [
        {
          type: 'object',
          required: ['confirmedAt', 'version'],
          properties: {
            confirmedAt: { type: 'string', format: 'date-time' },
            version: { type: 'string' },
          },
        },
        { type: 'null' },
      ],
    },
    createdAt: { type: 'string', format: 'date-time' },
    updatedAt: { type: 'string', format: 'date-time' },
  },
} as const;

const nullableBudget = {
  anyOf: [
    { type: 'number', minimum: 0, maximum: 9999999999.99 },
    { type: 'null' },
  ],
  description: 'Approximate amount per person in INR; not a quote.',
} as const;

const tripWriteProperties = {
  communityId: {
    type: 'string',
    format: 'uuid',
    description:
      'Older form: makes one active community both the destination and the community the trip is shared with. Prefer destinationName with sharedCommunityId.',
  },
  destinationName: destinationNameProperty,
  sharedCommunityId: sharedCommunityIdProperty,
  originCity: { type: 'string', minLength: 1, maxLength: 120 },
  startDate: { type: 'string', format: 'date' },
  endDate: { type: 'string', format: 'date' },
  flexibilityDays: { type: 'integer', minimum: 0, maximum: 30 },
  dateMode: {
    type: 'string',
    enum: tripDateModeValues,
    description:
      'Defaults to EXACT. A WINDOW spans at most 92 days, needs durationDays and has no flexibilityDays.',
  },
  weekendsOnly: {
    type: 'boolean',
    description:
      'WINDOW only: the trip falls on a weekend (at most 4 days; the window must include a Saturday or Sunday).',
  },
  durationDays: {
    type: 'integer',
    minimum: 1,
    maximum: 92,
    description:
      'WINDOW only: the trip length. Exact trips calculate it from the dates.',
  },
  budgetMin: nullableBudget,
  budgetMax: nullableBudget,
  currentGroupSize: { type: 'integer', minimum: 1, maximum: 100 },
  desiredGroupSize: { type: 'integer', minimum: 1, maximum: 100 },
  transport: { type: 'string', enum: transportValues },
  description: {
    anyOf: [
      { type: 'string', minLength: 20, maxLength: 2000 },
      { type: 'null' },
    ],
    description: 'Optional. null clears it on update.',
  },
} as const;

const ownedTripResponse = {
  type: 'object',
  required: ['data'],
  properties: { data: ownedTripSchema },
} as const;

export async function registerTripRoutes(
  app: FastifyInstance,
  auth: AuthRouteDependencies,
  dependencies: Partial<TripRouteDependencies> = {},
): Promise<void> {
  const repository = dependencies.repository ?? prismaTripRepository;
  const managementRepository =
    dependencies.managementRepository ?? prismaTripManagementRepository;

  app.post<{ Body: CreateTripBody }>(
    '/trips',
    {
      schema: {
        tags: ['Trips'],
        summary: 'Create a private draft trip',
        security: [{ bearerAuth: [] }],
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['originCity', 'startDate', 'endDate', 'desiredGroupSize'],
          properties: {
            ...tripWriteProperties,
            currency: { type: 'string', enum: ['INR'], default: 'INR' },
          },
          examples: [
            {
              destinationName: 'Kasol',
              originCity: 'Jaipur',
              startDate: '2026-11-10',
              endDate: '2026-11-17',
              desiredGroupSize: 4,
              budgetMin: 5000,
              budgetMax: 12000,
            },
          ],
        },
        response: { 201: ownedTripResponse },
      },
    },
    async (request, reply) => {
      const user = await authenticateRequest(request, auth);
      const trip = await createTrip(
        user.id,
        request.body,
        managementRepository,
      );
      return reply.code(201).send({ data: presentOwnedTrip(trip) });
    },
  );

  app.get<{ Querystring: ListOwnedTripsQuery }>(
    '/me/trips',
    {
      schema: {
        tags: ['Trips'],
        summary: 'List trips owned by the current user',
        security: [{ bearerAuth: [] }],
        querystring: {
          type: 'object',
          additionalProperties: false,
          properties: {
            status: { type: 'string', enum: tripStatusValues },
            page: { type: 'integer', minimum: 1, default: 1 },
            pageSize: {
              type: 'integer',
              minimum: 1,
              maximum: 100,
              default: 20,
            },
          },
        },
        response: {
          200: {
            type: 'object',
            required: ['data', 'pagination'],
            properties: {
              data: { type: 'array', items: ownedTripSchema },
              pagination: {
                type: 'object',
                required: ['page', 'pageSize', 'totalItems', 'totalPages'],
                properties: {
                  page: { type: 'integer' },
                  pageSize: { type: 'integer' },
                  totalItems: { type: 'integer' },
                  totalPages: { type: 'integer' },
                },
              },
            },
          },
        },
      },
    },
    async (request) => {
      const user = await authenticateRequest(request, auth);
      const query = {
        ...(request.query.status && { status: request.query.status }),
        page: request.query.page ?? 1,
        pageSize: request.query.pageSize ?? 20,
      };
      const result = await managementRepository.listOwned(user.id, query);
      return {
        data: result.trips.map(presentOwnedTrip),
        pagination: {
          page: query.page,
          pageSize: query.pageSize,
          totalItems: result.totalItems,
          totalPages: Math.ceil(result.totalItems / query.pageSize),
        },
      };
    },
  );

  app.patch<{ Params: TripParams; Body: UpdateTripBody }>(
    '/trips/:tripId',
    {
      schema: {
        tags: ['Trips'],
        summary: 'Edit a trip owned by the current user',
        security: [{ bearerAuth: [] }],
        params: {
          type: 'object',
          required: ['tripId'],
          properties: { tripId: { type: 'string', format: 'uuid' } },
        },
        body: {
          type: 'object',
          minProperties: 2,
          additionalProperties: false,
          required: ['expectedVersion'],
          properties: {
            expectedVersion: { type: 'integer', minimum: 1 },
            ...tripWriteProperties,
          },
        },
        response: { 200: ownedTripResponse },
      },
    },
    async (request) => {
      const user = await authenticateRequest(request, auth);
      const trip = await updateTrip(
        user.id,
        request.params.tripId,
        request.body,
        managementRepository,
      );
      return { data: presentOwnedTrip(trip) };
    },
  );

  const actionSummaries: Record<TripAction, string> = {
    publish: 'Publish a draft or paused trip',
    pause: 'Pause a published trip',
    'mark-full': 'Mark a published trip as full',
    cancel: 'Cancel a trip',
    complete: 'Complete a trip after its end date',
  };
  const actions = Object.keys(actionSummaries) as TripAction[];
  for (const action of actions) {
    app.post<{ Params: TripParams; Body: VersionBody }>(
      `/trips/:tripId/${action}`,
      {
        schema: {
          tags: ['Trips'],
          summary: actionSummaries[action],
          security: [{ bearerAuth: [] }],
          params: {
            type: 'object',
            required: ['tripId'],
            properties: { tripId: { type: 'string', format: 'uuid' } },
          },
          body: {
            type: 'object',
            additionalProperties: false,
            required: ['expectedVersion'],
            properties: {
              expectedVersion: { type: 'integer', minimum: 1 },
              ...(action === 'publish' && {
                confirmsPersonalPlan: {
                  type: 'boolean',
                  description: `Required on every publish, including after a pause: true when the owner confirms "${publishConfirmation.statement}" Otherwise 400 PUBLISH_CONFIRMATION_REQUIRED.`,
                },
              }),
            },
          },
          response: { 200: ownedTripResponse },
        },
      },
      async (request) => {
        const user = await authenticateRequest(request, auth);
        if (action === 'publish') {
          await app.policyGate.require(user.id, 'publishing a trip');
        }
        const trip = await transitionTrip(
          user,
          request.params.tripId,
          action,
          request.body,
          managementRepository,
        );
        return { data: presentOwnedTrip(trip) };
      },
    );
  }

  app.get<{ Querystring: ListTripsQuery }>(
    '/trips',
    {
      schema: {
        tags: ['Trips'],
        summary: 'Browse public trips',
        querystring: {
          type: 'object',
          additionalProperties: false,
          properties: {
            ...tripSearchQueryProperties,
            destination: {
              type: 'string',
              minLength: 1,
              maxLength: 120,
              pattern: '^[a-z0-9]+(?:-[a-z0-9]+)*$',
            },
          },
        },
        response: {
          200: {
            type: 'object',
            required: ['data', 'pagination'],
            properties: {
              data: { type: 'array', items: publicTripSchema },
              pagination: {
                type: 'object',
                required: ['page', 'pageSize', 'totalItems', 'totalPages'],
                properties: {
                  page: { type: 'integer' },
                  pageSize: { type: 'integer' },
                  totalItems: { type: 'integer' },
                  totalPages: { type: 'integer' },
                },
              },
            },
          },
        },
      },
    },
    async (request) => {
      const query = normalizeTripSearchQuery(request.query);
      const result = await repository.listPublic(query);
      return {
        data: result.trips.map(presentTrip),
        pagination: {
          page: query.page,
          pageSize: query.pageSize,
          totalItems: result.totalItems,
          totalPages: Math.ceil(result.totalItems / query.pageSize),
        },
      };
    },
  );

  app.get<{ Params: TripParams }>(
    '/trips/:tripId',
    {
      schema: {
        tags: ['Trips'],
        summary: 'Get one public trip',
        params: {
          type: 'object',
          required: ['tripId'],
          properties: { tripId: { type: 'string', format: 'uuid' } },
        },
        response: {
          200: {
            type: 'object',
            required: ['data'],
            properties: { data: publicTripSchema },
          },
        },
      },
    },
    async (request, reply) => {
      const trip = await repository.findPublicById(request.params.tripId);
      if (!trip) {
        return reply.code(404).send({
          error: {
            code: 'NOT_FOUND',
            message: 'Trip not found.',
            requestId: request.id,
          },
        });
      }
      return { data: presentTrip(trip) };
    },
  );
}
