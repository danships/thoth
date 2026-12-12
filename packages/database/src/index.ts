// Public entry point for `@thoth/database` (THOTH-058). Curated so consumers (the web adapter,
// a future job service, the migration CLI) reach package internals only through this file and
// its subpath exports (`./types`, `./schemas`, `./errors`) — never `src/**` directly.

// Context/factory + repository access
export { createDatabaseContext, setDatabaseContext, resetDatabaseContext, getDatabaseContext } from './context.js';
export type { DatabaseContext, CreateDatabaseContextOptions } from './context.js';
export {
  getDatabase,
  getContainerRepository,
  getContainerAccessRepository,
  getWorkspaceRepository,
  getDataViewRepository,
  getWorkspaceMemberRepository,
  getWorkspaceSlugRedirectRepository,
  getAppRepository,
  getApiKeyRepository,
  getAppScopedContainerRepository,
  getMemberScopedContainerRepository,
  getWebhookRepository,
  getWebhookDeliveryRepository,
  getUploadedFileRepository,
  getFileUsageRepository,
  getPageRevisionRepository,
  getSettingRepository,
  getPlatformUserRepository,
  getNotificationRuleRepository,
  getNotificationRepository,
  getPushSubscriptionRepository,
  getNotificationDeliveryRepository,
} from './repositories.js';

// Migrations (exposed for the CLI and tests)
export { migrations, backfillContainerSortOrder } from './migrations/index.js';

// Auth-free maintenance/purge primitives (THOTH-063) — also available via the curated
// `@thoth/database/maintenance` subpath for consumers that only need this surface.
export * as maintenance from './services/maintenance/index.js';

// Query helpers (THOTH-042: `addWorkspaceIdToQuery` gates CONTENT; `addUserIdToQuery` is
// reserved for per-user state such as `ContainerAccess`)
export { addUserIdToQuery, addWorkspaceIdToQuery } from './helpers.js';

// DB-pure services
export {
  toAppOwnerId,
  isAppOwnerId,
  parseAppOwnerId,
  generateApiKey,
  verifyApiKey,
  resolveContainerDescendants,
  resolvePageEmbeddedContainerIds,
  resolveHostPageIdsForDataSource,
  resolveLiveAncestorIdsBridgingDataSources,
  syncAppWorkspaceMembership,
} from './app-service.js';
export {
  assertContainerIdsBelongToWorkspace,
  replaceScopedContainers,
  clearScopedContainers,
  deleteScopedContainerReferences,
  addScopedContainer,
  removeScopedContainer,
  InvalidContainerIdsError,
} from './app-scope-service.js';
export {
  registerContainerAccessForNewPage,
  touchContainerAccess,
  syncContainerAccessParent,
} from './container-access-service.js';
export {
  reserveWorkspaceSlug,
  isWorkspaceSlugAvailable,
  generateUniqueWorkspaceSlug,
  WorkspaceSlugConflictError,
} from './workspace-slug.js';
export { createWorkspaceForUser } from './seed-workspace.js';
export {
  sortByManualOrder,
  getMaxSiblingSortOrder,
  getMinSiblingSortOrder,
  computeReorderKey,
  rebalanceSiblingGroup,
} from './sort-order-service.js';
export {
  MAX_DELIVERIES_PER_WEBHOOK,
  generateWebhookSecret,
  maskWebhookSecret,
  signPayload,
  createPendingDelivery,
  findDeliveryBySourceJobAndWebhook,
  recordDeliveryAttempt,
  scheduleDeliveryRetry,
  completeDelivery,
  resetDeliveryForResend,
  pruneTerminalDeliveries,
  deleteWebhook,
  deleteWebhooksForApp,
  listWebhooksForApp,
} from './webhook-service.js';
export type { CreatePendingDeliveryInput, DeliveryAttemptOutcome } from './webhook-service.js';
export {
  appToAccessGrant,
  memberToAccessGrant,
  grantAllowsContainer,
  filterContainersByGrant,
} from './access-grant-service.js';
export type { AccessGrant } from './access-grant-service.js';
export { RESERVED_WORKSPACE_SLUGS, slugify, isReservedWorkspaceSlug } from './utils/slug.js';

// Page-history (THOTH-058/THOTH-062): only the DB-backed synchronous recording lives here.
// The pure, environment-neutral algorithm modules it relies on (`delta`/`reconstruct`/
// `coalesce`/`constants`) moved to `@thoth/shared` — they carry no business logic tied to this
// package's persistence layer, and are consumed directly by both `apps/web` (recording on save
// via this package, plus diff rendering/reconstruction in API routes) and `apps/jobs`
// (`history.maintain`'s consolidation step), which should import them from `@thoth/shared`
// rather than through here. Business-logic orchestration for consolidation/retention
// maintenance itself, plus the consolidation-run-selection algorithm and scan-cursor discovery
// query it exclusively depends on, are NOT db-related — they live in
// `apps/jobs/src/handlers/history/` (`maintenance.ts`, `consolidate.ts`, `scan-query.ts`),
// importing repositories/types from this package and pure algorithms from `@thoth/shared`.
export {
  recordContentRevision,
  recordValuesRevision,
  createContentBaseline,
  getContentRevisions,
  getValuesRevisions,
  buildContentFields,
} from './history/revision-service.js';
export { hasCompleteContentChain, readPageRevisionSnapshot, savePageWithRevision } from './history/page-save.js';

export {
  canonicalizeNotificationRules,
  getCanonicalRulesForUser,
  upsertNotificationRule,
  deleteNotificationRulesForContainer,
  resolveRulePrecedence,
  resolveNotificationRecipients,
  findNotificationBySourceJobAndRecipient,
  createNotification,
  renderActorLabel,
  renderNotificationTitleBody,
  deleteNotificationDataForUser,
} from './notification-service.js';
export type { RulePrecedenceResult, CreateNotificationInput } from './notification-service.js';

// THOTH-071: push-subscription upsert/list/disable, notification-delivery lifecycle, and the
// pure `isNotificationMutedAt` evaluator shared with `apps/jobs`.
export {
  upsertPushSubscriptionByEndpoint,
  disablePushSubscriptionForUser,
  disablePushSubscriptionById,
  listActivePushSubscriptionsForUser,
  deletePushSubscriptionsForUser,
} from './push-subscription-service.js';
export type { UpsertPushSubscriptionInput } from './push-subscription-service.js';
export {
  createOrReuseNotificationDelivery,
  completeNotificationDelivery,
  recordNotificationDeliveryAttempt,
  cancelSiblingDeliveriesForSubscription,
  recomputeParentNotificationSummary,
  setNotificationPushSummary,
  deleteNotificationDeliveriesForSubscriptionIds,
} from './notification-delivery-service.js';
export type { CompleteNotificationDeliveryInput } from './notification-delivery-service.js';
export {
  isNotificationMutedAt,
  ianaTimezoneSchema,
  quietScheduleSchema,
  quietScheduleWindowSchema,
  mutedUntilSchema,
  DEFAULT_QUIET_SCHEDULE,
  USER_TIMEZONE_SETTING_KEY,
  NOTIFICATIONS_QUIET_SCHEDULE_SETTING_KEY,
  NOTIFICATIONS_MUTED_UNTIL_SETTING_KEY,
} from './notifications/mute.js';
export type {
  QuietSchedule,
  QuietScheduleWindow,
  MutedUntil,
  NotificationMuteSettings,
  MuteEvaluation,
} from './notifications/mute.js';

// Re-exported (in addition to `@thoth/database/schemas`) so packages using `moduleResolution:
// Node10` (which cannot resolve the `exports` map's `./schemas` subpath) — e.g.
// `@thoth/job-protocol`'s webhook job schemas — can still import it from the package root.
export { pageValueSchema } from './schemas/entities/container.js';
export type { PageValue } from './schemas/entities/container.js';

// Entity definitions (for consumers that need entity/table names directly)
export * as entities from './entities/index.js';

// Types (also available via the `@thoth/database/types` subpath)
export type {
  Container,
  PageContainer,
  DataSourceContainer,
  ContainerAccess,
  DataView,
  Workspace,
  WorkspaceMember,
  WorkspaceSlugRedirect,
  App,
  ApiKey,
  AppScopedContainer,
  MemberScopedContainer,
  Webhook,
  WebhookDelivery,
  UploadedFile,
  FileUsage,
  PageRevision,
  Setting,
  PlatformUser,
  NotificationRule,
  Notification,
  PushSubscription,
  NotificationDelivery,
} from './types.js';
// Push-related schema types (THOTH-071) — root re-exports for Node10-resolvable consumers.
export { pushSubscriptionSchema } from './schemas/entities/push-subscription.js';
export {
  notificationDeliverySchema,
  notificationDeliveryStatusSchema,
  TERMINAL_NOTIFICATION_DELIVERY_STATUSES,
} from './schemas/entities/notification-delivery.js';
export type { NotificationDeliveryStatus } from './schemas/entities/notification-delivery.js';
export { notificationPushDispositionSchema } from './schemas/entities/notification.js';
export type { NotificationPushDisposition } from './schemas/entities/notification.js';
// Column/webhook-payload shapes also needed via the Node10-resolvable root entry (see the
// `pageValueSchema` comment above) — `apps/jobs`' dispatch/deliver handlers import these.
export type { Column } from './schemas/entities/container.js';
export type {
  WebhookDeliveryEvent,
  WebhookDeliveryStatus,
  WebhookPayload,
  WebhookRawValue,
} from './schemas/entities/webhook-delivery.js';
export { TERMINAL_WEBHOOK_DELIVERY_STATUSES } from './schemas/entities/webhook-delivery.js';

// Notification actor/rule-kind schemas also needed via the Node10-resolvable root entry (see
// the `pageValueSchema` comment above) — `@thoth/job-protocol`'s `notification-job.ts` reuses
// `notificationActorSchema` verbatim as its `notificationActorSchema` export.
export { notificationActorSchema } from './schemas/entities/notification-actor.js';
export type { NotificationActor } from './schemas/entities/notification-actor.js';
export { notificationRuleKindSchema } from './schemas/entities/notification-rule.js';
export type { NotificationRuleKind } from './schemas/entities/notification-rule.js';
export { notificationDispatchEventSchema } from './schemas/entities/notification.js';
export type { NotificationDispatchEvent } from './schemas/entities/notification.js';
