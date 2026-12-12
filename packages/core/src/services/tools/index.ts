import type { TaskDetail, ControllerSignal, InquireQuestion, ActiveWorkerInfo, WorkerLiveStatus } from '@wayang-ai/protocol';
import type { PermissionConfig } from '@wayang-ai/protocol/types/config';
import type { ConversationEntry } from '@wayang-ai/protocol/types/conversation';
import { SKIP_REPLY_TOOL_NAME } from '@wayang-ai/shared/tool-names';
import type { Logger } from '../../infra/logger';
import { resolveSensitiveDirs } from '../../infra/permission/permission-config';
import { addTaskTool } from './add-task';
import { listTasksTool } from './list-tasks';
import { cancelTaskTool } from './cancel-task';
import { disposeWorkerTool } from './dispose-worker';
import { getTaskDetailTool } from './get-task-detail';
import { readWorkerConversationTool } from './read-worker-conversation';
import { getWorkerStatusTool } from './get-worker-status';
import { updateTaskTool } from './update-task';
import { querySignalsTool } from './query-signals';
import { skipReplyTool } from './skip-reply';
import { bashTool } from './bash';
import { runProcessTool } from './run-process';
import { readFileTool } from './read-file';
import { inspectJsonTool } from './inspect-json';
import { writeFileTool } from './write-file';
import { editFileTool } from './edit-file';
import { searchFilesTool } from './search-files';
import { searchContentTool } from './search-content';
import { webSearchTool } from './web-search';
import { readNotebookTool, updateNotebookTool } from './notebook';
import { askUserQuestionTool } from './ask-user-question';
import { doneTool } from './done';
import { failTool } from './fail';
import { updateProgressTool } from './update-progress';
import { chatWorkerTool } from './chat-worker';
import { respondPermissionTool } from './respond-permission';
import { respondInquiryTool } from './respond-inquiry';
import type { PermissionResolutionStatus } from '../permission/permission-transport';
import { useSkillTool } from './use-skill';
import type { SkillRegistry } from '../skills/registry';

export interface ControllerToolDeps {
  /**
   * Add a task and attempt to schedule it. Returns the engine worker id when
   * scheduled immediately, or undefined when the task is queued (all
   * concurrency slots busy). See AddTaskToolDeps.addTask.
   */
  addTask: (task: TaskDetail) => string | undefined;
  /** Validate workerType. Returns null if valid, error message if invalid. */
  validateWorkerType?: (workerType: string) => string | null;
  /** Assign a task to an existing idle worker. Returns true if assigned. */
  assignToWorker?: (workerId: string, task: TaskDetail) => boolean;
  /** Validate that a worker exists and is idle. Returns error message or null. */
  validateIdleWorker?: (workerId: string) => string | null;
  /**
   * Validate that an idle worker was created in the workspace the task targets.
   * Returns error message or null (see AddTaskToolDeps.validateWorkerWorkspace).
   */
  validateWorkerWorkspace?: (workerId: string, workspacePath: string) => string | null;
  listTasks: (status?: TaskDetail['status']) => TaskDetail[];
  getTask: (taskId: string) => TaskDetail | undefined;
  cancelTask: (taskId: string) => boolean;
  abortWorker: (taskId: string) => void;
  updateTask: (taskId: string, updates: Partial<Pick<TaskDetail, 'description' | 'priority'>>) => boolean;
  queryMessages: (filter: {
    status?: ControllerSignal['status'];
    source?: ControllerSignal['source'];
    type?: ControllerSignal['type'];
  }) => ControllerSignal[];
  /**
   * The controller's workspace — the INJECTED `controllerWorkspace` (design
   * 4.2): the root `search_files` searches by default and the base its
   * relative paths resolve against. Required: core never falls back to the
   * process startup directory.
   */
  cwd: string;
  /**
   * The user's home directory — the read scope for search_files, and the
   * boundary add_task's `allowedDirs` must stay inside. Only third-party
   * credentials and tool config stay unreadable; ~/.wayang is not on that list
   * (0.8.3) because it holds wayang's own runtime data (sessions, audit logs,
   * worker temp files). This is NOT ~/.wayang; it is the home that contains it.
   */
  userHome?: string;
  /**
   * User-config permission section, injected into add_task so its
   * `sensitiveDirs` extend the built-in sensitive list when validating
   * `allowedDirs`.
   */
  permissionConfig?: PermissionConfig;
  /**
   * Session logger — add_task records every workspace admitted through
   * `permission.extraWorkspaceRoots` on it (issue #77 audit trail).
   */
  logger?: Logger;
  /** Get worker conversation entries for a task. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- mirrors TaskExecuteEngine.getWorkerConversation's defensive any[]
  getWorkerConversation?: (taskId: string) => any[];
  /** Read a worker's on-disk transcript (works after the worker is gone). */
  readTranscript: (workerId: string) => ConversationEntry[] | null;
  /** Live in-memory conversation of an engine-tracked worker, by worker id. */
  getWorkerConversationByWorkerId?: (workerId: string) => ConversationEntry[] | undefined;
  /** The worker instance's own id (on-disk transcript dir name), while tracked. */
  getWorkerTranscriptId?: (workerId: string) => string | undefined;
  /** Windowed (tail-bounded) read of an on-disk transcript. */
  readTranscriptWindow?: (workerId: string, opts: import('../worker-transcript').TranscriptReadOptions) => import('../worker-transcript').WorkerTranscriptWindow | null;
  /** Session directory holding `workers/<workerId>/conversation.jsonl`. */
  sessionDir: string;
  /** Currently tracked workers (for status listings / loud not-found messages). */
  getActiveWorkers?: () => ActiveWorkerInfo[];
  /** Live run flags of an in-memory worker instance, when the type reports them. */
  getWorkerLiveStatus?: (workerId: string) => WorkerLiveStatus | undefined;
  /** Read the controller's private notebook. */
  getNotebook: () => string;
  /** Write to the controller's private notebook. */
  setNotebook: (content: string, mode: 'replace' | 'append') => void;
  /** Ask the user 1–5 structured questions; resolves with one answer per question (skipped ones are `[SKIPPED]`). */
  inquire: (questions: InquireQuestion[]) => Promise<string[]>;
  /** Send a message to a running worker's inbox. */
  sendMessageToWorker: (workerId: string, message: string) => import('../task-execute-engine').WorkerMessageDelivery;
  /** Respond to a worker's permission request. Every status is terminal (issue #69). */
  resolvePermission: (requestId: string, approved: boolean, reason?: string) => PermissionResolutionStatus;
  /** Answer a worker's pending ask_question question. */
  resolveInquiry: (inquiryId: string, answer: string) => import('./respond-inquiry').RespondInquiryStatus;
  /** Shared skill registry backing the use_skill tool. */
  registry: SkillRegistry;
  /** Dispose a worker by id (running or idle). Returns true if found. */
  disposeWorker: (workerId: string) => boolean;
  /** Current controller turn lineage — stamped onto tasks created by add_task. */
  getTurnContext?: () => { turnId?: string; rootTurnId?: string; causationId?: string } | undefined;
  /** Notify the agent that an add_task call dispatched a task (toolCall→task link). */
  onTaskDispatched?: (info: { toolCallId?: string; taskId: string }) => void;
  /**
   * Workspace this process runs in (ctx.workspaceDir). add_task uses it as the
   * default target; a declared workspace may point elsewhere and the engine
   * executes the task there.
   */
  workspaceDir?: string;
  /** Wayang home dir for workspace-registry lookups (path + stable slug). */
  wayangDir?: string | null;
  /**
   * Absolute path of the general workspace (`<wayangDir>/workspace`) — where
   * tasks that belong to no codebase run. Advertised in add_task's workspace
   * description.
   */
  generalWorkspaceDir?: string;
  /**
   * HARD default for add_task calls with NO workspace declaration
   * (`WorkspacePolicy.undeclaredTaskWorkspace`). Absent → the legacy
   * dispatch-baseline default (`workspaceDir`).
   */
  undeclaredWorkspace?: string;
  /**
   * Query-and-consume marker for add_task calls whose title was auto-completed
   * by the controller's tool-call repair hook (issue #133): true exactly once
   * per repaired call, so the tool can append the "write the title key
   * yourself next time" note.
   */
  isTitleAutoCompleted?: (toolCallId: string) => boolean;
  /**
   * The session-persisted directory (`<dataDir>/sessions` — issue #122). The
   * controller read tools refuse paths under it: worker transcripts have
   * their own dedicated tools, never direct file reads.
   */
  sessionsDir?: string;
}

export interface WorkerToolDeps {
  listTasks: (status?: TaskDetail['status']) => TaskDetail[];
  /** One explicit update_progress (message only, length already validated by the tool). */
  reportProgress: (message: string) => void;
  /**
   * The worker's workspace (its cwd and file-tool root) — REQUIRED since
   * monorepo-design 4.2: core never falls back to the process startup
   * directory.
   */
  cwd: string;
  /** Called when worker calls the done tool. */
  onComplete: (summary: string) => void;
  /** Called when worker calls the fail tool. */
  onFail: (error: string) => void;
  /** Tavily API key for web_search. Optional — tool returns error if unset. */
  tavilyApiKey?: string;
  /** Shared skill registry backing the use_skill tool. */
  registry: SkillRegistry;
}

export function createControllerTools(deps: ControllerToolDeps) {
  return {
    add_task: addTaskTool({
      addTask: deps.addTask,
      validateWorkerType: deps.validateWorkerType,
      assignToWorker: deps.assignToWorker,
      validateIdleWorker: deps.validateIdleWorker,
      validateWorkerWorkspace: deps.validateWorkerWorkspace,
      getTurnContext: deps.getTurnContext,
      onTaskDispatched: deps.onTaskDispatched,
      isTitleAutoCompleted: deps.isTitleAutoCompleted,
      workspaceDir: deps.workspaceDir,
      wayangDir: deps.wayangDir,
      generalWorkspaceDir: deps.generalWorkspaceDir,
      undeclaredWorkspace: deps.undeclaredWorkspace,
      userHome: deps.userHome,
      permissionConfig: deps.permissionConfig,
      logger: deps.logger,
    }),
    list_tasks: listTasksTool({ listTasks: deps.listTasks }),
    cancel_task: cancelTaskTool({
      cancelTask: deps.cancelTask,
      abortWorker: deps.abortWorker,
    }),
    get_task_detail: getTaskDetailTool({
      getTask: deps.getTask,
      getWorkerConversation: deps.getWorkerConversation,
      readTranscriptWindow: deps.readTranscriptWindow,
    }),
    read_worker_conversation: readWorkerConversationTool({
      sessionDir: deps.sessionDir,
      getWorkerConversationByWorkerId: deps.getWorkerConversationByWorkerId,
      getWorkerTranscriptId: deps.getWorkerTranscriptId,
      readTranscriptWindow: (workerId, opts) => {
        const reader = deps.readTranscriptWindow;
        if (!reader) throw new Error('readTranscriptWindow dep not wired');
        return reader(workerId, opts);
      },
      listWorkers: () => deps.getActiveWorkers?.() ?? [],
      listTasks: () => deps.listTasks(),
    }),
    get_worker_status: getWorkerStatusTool({
      listWorkers: () => deps.getActiveWorkers?.() ?? [],
      listTasks: () => deps.listTasks(),
      readTranscript: deps.readTranscript,
      // Same layered activity source read_worker_conversation uses: live
      // memory while tracked, on-disk jsonl (under the instance's OWN id)
      // otherwise. Without these the tool reads workers/<engine-id>/ which
      // never exists and reports null activity for busy workers.
      getWorkerConversationByWorkerId: deps.getWorkerConversationByWorkerId,
      getWorkerTranscriptId: deps.getWorkerTranscriptId,
      getLiveStatus: deps.getWorkerLiveStatus,
    }),
    update_task: updateTaskTool({ updateTask: deps.updateTask }),
    query_signals: querySignalsTool({ querySignals: deps.queryMessages }),
    [SKIP_REPLY_TOOL_NAME]: skipReplyTool(),
    read_notebook: readNotebookTool({ getNotebook: deps.getNotebook }),
    update_notebook: updateNotebookTool({ setNotebook: deps.setNotebook }),
    search_files: searchFilesTool({
      cwd: deps.cwd,
      userHome: deps.userHome,
      // Config-configured sensitive dirs join the built-in list at the shared
      // read gate (issue #122 §2.1): the controller has no approval channel,
      // so a hit — built-in or configured — is a refusal.
      extraSensitiveDirs: resolveSensitiveDirs(deps.permissionConfig),
      sessionsDir: deps.sessionsDir,
    }),
    // read_file / search_content controller forms (issue #122 §2.2/§2.3):
    // same factory, same parameter face, stricter defaults — the shared read
    // gate inside (§2.1), 200-line/6000-char result budgets, redaction ON,
    // and search_content requires an explicit path (the controller's cwd on
    // the desktop is the whole home). 6000 keeps the truncation note inside
    // the transport layer's 8000-char cap.
    read_file: readFileTool({
      cwd: deps.cwd,
      userHome: deps.userHome,
      extraSensitiveDirs: resolveSensitiveDirs(deps.permissionConfig),
      sessionsDir: deps.sessionsDir,
      defaultMaxLines: 200,
      defaultMaxChars: 6000,
      defaultMaxLineChars: 1000,
      defaultRedact: true,
      maxFileBytes: 16 * 1024 * 1024,
    }),
    search_content: searchContentTool({
      cwd: deps.cwd,
      userHome: deps.userHome,
      extraSensitiveDirs: resolveSensitiveDirs(deps.permissionConfig),
      sessionsDir: deps.sessionsDir,
      requirePath: true,
      excludeDirs: ['node_modules', '.git'],
      maxResultLines: 200,
      maxResultChars: 6000,
    }),
    ask_user_question: askUserQuestionTool({ inquire: deps.inquire }),
    chat_worker: chatWorkerTool({
      sendMessageToWorker: deps.sendMessageToWorker,
    }),
    respond_permission: respondPermissionTool({
      respondPermission: deps.resolvePermission,
    }),
    respond_inquiry: respondInquiryTool({
      respondInquiry: deps.resolveInquiry,
    }),
    use_skill: useSkillTool({ registry: deps.registry }),
    dispose_worker: disposeWorkerTool({ disposeWorker: deps.disposeWorker }),
  };
}

export function createWorkerTools(deps: WorkerToolDeps) {
  return {
    bash: bashTool({ cwd: deps.cwd }),
    run_process: runProcessTool({ cwd: deps.cwd }),
    read_file: readFileTool({ cwd: deps.cwd }),
    inspect_json: inspectJsonTool({ cwd: deps.cwd }),
    write_file: writeFileTool({ cwd: deps.cwd }),
    edit_file: editFileTool({ cwd: deps.cwd }),
    search_files: searchFilesTool({ cwd: deps.cwd }),
    search_content: searchContentTool({ cwd: deps.cwd }),
    web_search: webSearchTool({ tavilyApiKey: deps.tavilyApiKey }),
    list_tasks: listTasksTool({ listTasks: deps.listTasks }),
    update_progress: updateProgressTool({ reportProgress: deps.reportProgress }),
    done: doneTool({ onComplete: deps.onComplete }),
    fail: failTool({ onFail: deps.onFail }),
    use_skill: useSkillTool({ registry: deps.registry }),
  };
}
