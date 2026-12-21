// Group names for the /docs page. Admin routes use the "Admin: ..." tags, which
// are listed last so the admin surface reads as one section. docs/admin-api.md
// indexes the same routes; test/api-docs.test.ts keeps both in sync.
export const adminApiTags = {
  accounts: 'Admin: Accounts',
  moderation: 'Admin: Moderation',
  restrictions: 'Admin: Restrictions',
  staffRoles: 'Admin: Staff roles',
  dataRequests: 'Admin: Data requests',
  communities: 'Admin: Communities',
  metrics: 'Admin: Metrics',
} as const;

export const apiTags = [
  { name: 'System', description: 'Health and readiness checks.' },
  {
    name: 'Authentication',
    description: 'Set up the local account and read the current one.',
  },
  { name: 'Policies', description: 'Published policies and acceptance.' },
  { name: 'Profiles', description: 'Your profile and public profiles.' },
  {
    name: 'Account data',
    description: 'Export your data and request access or deletion.',
  },
  { name: 'Trips', description: 'Create, browse and manage trips.' },
  { name: 'Trip alerts', description: 'Alerts for new matching trips.' },
  {
    name: 'Communities',
    description: 'Destination communities, their posts and comments.',
  },
  {
    name: 'Connections',
    description: 'Requests to join a trip, and its members.',
  },
  { name: 'Safety', description: 'Blocking and reporting.' },
  {
    name: 'Moderation',
    description: 'Feature restrictions on your own account.',
  },
  { name: 'Messaging', description: 'Direct and trip conversations.' },
  { name: 'Notifications', description: 'In-app and push notifications.' },
  { name: 'Email notifications', description: 'Email preferences.' },
  {
    name: 'Trip Room',
    description: 'Private checklist and membership for trip members.',
  },
  { name: 'Expenses', description: 'Shared trip expenses and settlements.' },
  { name: 'Realtime', description: 'Live chat and notification events.' },
  {
    name: adminApiTags.accounts,
    description:
      'Moderators and administrators. Search accounts, open an account’s moderation detail, and find the owner of a stored contact.',
  },
  {
    name: adminApiTags.moderation,
    description:
      'Moderators and administrators. Work the report queue, remove a profile photo and suspend accounts. Restoring an account and the moderation audit trail are administrators only.',
  },
  {
    name: adminApiTags.restrictions,
    description:
      'Moderators and administrators. Add, list and lift feature restrictions on an account.',
  },
  {
    name: adminApiTags.staffRoles,
    description: 'Administrators only. Grant or remove the moderator role.',
  },
  {
    name: adminApiTags.dataRequests,
    description:
      'Administrators only. Review account data requests and complete access requests.',
  },
  {
    name: adminApiTags.communities,
    description:
      'Administrators only. Create, edit, archive, merge and illustrate destination communities, and read their audit trail.',
  },
  {
    name: adminApiTags.metrics,
    description: 'Administrators only. Aggregate operational counts.',
  },
];
