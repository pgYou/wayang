// Types barrel — re-export all for backward compatibility

export type { ProviderConfig, ModelConfig, ModelRef, WayangConfig, WorkerConfig, WorkerType, AcpProtocolConfig, ToolChoice, PermissionConfig, SensitiveMode, LoggingConfig } from './config';
export { validateConfig, workerEntryProblem, collectWorkerWarnings, WORKER_TYPES } from './config';

// --- Extra request-body fields (#153 follow-up): role-level `requestParams` + its validator ---
export type { JsonValue, RequestParams } from './request-params';
export { REQUEST_PARAMS_RESERVED_KEYS, requestParamsProblem } from './request-params';

// --- Prompt injection (issue #120): the one injection an agent's built-in prompt gets, its merge rule, and the host's config-entry merge ---
export type { PromptInjection } from './prompts';
export { PROMPT_MAX_BYTES, PROMPT_APPEND_MAX_BYTES, applyPromptInjection, promptTextProblem, utf8ByteLength } from './prompts';
export type { HostPromptText } from './host-prompts';
export { withHostPrompts } from './host-prompts';

// --- Config normalization (legacy spellings → canonical shape; hosts call it at their config entry) ---
export type { NormalizeConfigResult } from './config-normalize';
export { normalizeConfig, findLegacyConfigKeys, validateCanonicalConfig, LEGACY_GLOBAL_ALLOWED_DIRS_KEYS } from './config-normalize';

// --- Config hot-update (monorepo-design 4.1 运行时热更) ---
export type {
  ProviderPatch,
  ModelPatch,
  ProviderDefinition,
  ModelDefinition,
  WorkerSettingsPatch,
  RoleModelPatch,
  ConfigUpdateRequest,
  ConfigUpdateMethod,
  ConfigUpdateAffected,
  ConfigUpdateResult,
  ConfigUpdateBlocker,
  ConfigUpdateRejection,
  BindingSite,
} from './config-update';
export { parseConfigUpdateRequest, isConfigUpdateMethod, bindingSites, modelRefProvider, modelRefKey } from './config-update';

// --- Reasoning effort (#153): role-level `reasoningEffort` vocabulary, the built-in recommendation and a model's reasoning spec ---
export type { ReasoningEffort, ReasoningLevelMap, ModelReasoning, ReasoningSpec } from './reasoning-effort';
export {
  REASONING_EFFORTS,
  isReasoningEffort,
  reasoningEffortRank,
  REASONING_EFFORT_MODELS,
  reasoningEffortsFor,
  REASONING_EFFORT_MAPS,
  reasoningMapFor,
  passthroughReasoningEffort,
  resolveReasoning,
  modelReasoningProblem,
} from './reasoning-effort';

export type {
  ConversationEntry,
  UserEntry,
  AssistantEntry,
  SignalEntry,
  SystemEntry,
  ToolCallRecord,
  ToolResultRecord,
  ToolRecordStatus,
  ConversationEntryEnvelope,
  EntryActor,
  ETurnStatus,
  TurnView,
  TurnToolCallView,
  TurnUsage,
  ConversationIndex,
  ConversationListRef,
  ConversationEntryType,
  ListReadRequest,
  ListLocateRequest,
  ListLocation,
  ListPage,
  ListChange,
  PermissionRequestMeta,
  WorkerInquiryMeta,
  CompactionOutcome,
  /** @deprecated Alias of TurnToolCallView. */
  TurnViewToolCall,
  /** @deprecated Alias of TurnUsage. */
  TurnViewUsage,
} from './conversation';
export { EEntryType, ESystemSubtype, ESignalSubtype, isSystemEntry, isSignalEntry, isCompactMarker, isCompactionSummary, getEntryContent } from './conversation';

export type { TaskDetail } from './task';

export type {
  ControllerSignal,
  NewSignalInput,
  SignalStatus,
  SignalSource,
  SignalType,
  SignalPayloadMap,
  SignalTurnLineage,
  InputSignalPayload,
  CompletedSignalPayload,
  FailedSignalPayload,
  ProgressSignalPayload,
  CancelledSignalPayload,
  TaskCancelledSignalPayload,
  TaskQueuedSignalPayload,
  WorkerStartedSignalPayload,
  HeartbeatSignalPayload,
  PermissionRequestSignalPayload,
  WorkerInquirySignalPayload,
  InquiryTimeoutSignalPayload,
  MessageUndeliveredSignalPayload,
  PreviousSessionTasksSignalPayload,
} from './signal';
export { getSignalField, isMessageUuid, MESSAGE_UUID_PATTERN } from './signal';

export type { StateEvent } from './state';

export type { WorkerResult, ActiveWorkerInfo, WorkerLiveStatus } from './worker';

export type { WayangLanguageModel as WayangModel } from './agent';

export type { InquireQuestion, PendingInquiry, InquireAnswer } from './inquiry';
export {
  INQUIRE_OTHER_OPTION,
  INQUIRE_CUSTOM_ANSWER_PREFIX,
  INQUIRE_SKIPPED_ANSWER,
  INQUIRE_MAX_QUESTIONS,
  buildSelectChoices,
  isOtherChoice,
  formatCustomAnswer,
  isCustomAnswer,
  isPendingInquiry,
  formatInquireAnswers,
  parseInquireAnswers,
} from './inquiry';

export type { ContextUsage, ContextBreakdown, ContextLastUsage } from './context-usage';

// --- Deployment storage & workspace contracts (monorepo-design 4.2 改造二) ---
export type { StoragePaths, WorkspacePolicy } from './paths';

export * from './worker-record';
