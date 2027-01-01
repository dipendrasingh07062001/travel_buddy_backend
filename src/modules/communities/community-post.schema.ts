import { communityDestinationSchema } from '../trips/trip-destination.js';

export const postTypes = ['DISCUSSION', 'QUESTION', 'EXPERIENCE'] as const;

export const postImageSchema = {
  type: 'object',
  required: ['id', 'url', 'width', 'height'],
  properties: {
    id: { type: 'string', format: 'uuid' },
    url: { anyOf: [{ type: 'string' }, { type: 'null' }] },
    width: { type: 'integer' },
    height: { type: 'integer' },
  },
} as const;

export const communityPostSchema = {
  type: 'object',
  required: [
    'id',
    'communityId',
    'type',
    'title',
    'body',
    'images',
    'author',
    'commentCount',
    'helpfulCount',
    'viewerHelpful',
    'publishedAt',
    'editedAt',
    'createdAt',
    'updatedAt',
  ],
  properties: {
    id: { type: 'string', format: 'uuid' },
    communityId: { type: 'string', format: 'uuid' },
    type: { type: 'string', enum: postTypes },
    title: { type: 'string', description: 'Empty when the post has none.' },
    body: {
      type: 'string',
      description: 'Can be empty when there are images.',
    },
    images: { type: 'array', items: postImageSchema },
    author: {
      type: 'object',
      required: ['id', 'displayName'],
      properties: {
        id: { type: 'string', format: 'uuid' },
        displayName: { anyOf: [{ type: 'string' }, { type: 'null' }] },
      },
    },
    commentCount: { type: 'integer', minimum: 0 },
    helpfulCount: { type: 'integer', minimum: 0 },
    viewerHelpful: {
      type: 'boolean',
      description: 'Whether the signed-in viewer marked it as helpful.',
    },
    publishedAt: { type: 'string', format: 'date-time' },
    editedAt: {
      anyOf: [{ type: 'string', format: 'date-time' }, { type: 'null' }],
    },
    createdAt: { type: 'string', format: 'date-time' },
    updatedAt: { type: 'string', format: 'date-time' },
  },
} as const;

export const recentCommunityPostSchema = {
  ...communityPostSchema,
  required: [...communityPostSchema.required, 'community'],
  properties: {
    ...communityPostSchema.properties,
    community: communityDestinationSchema,
  },
} as const;
