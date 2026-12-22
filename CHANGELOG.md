# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

> **Note**: linnkit is in `0.x` — minor versions may introduce new public exports
> but patch versions should remain compatible.
>
> Versions before 0.5.0 were internal alpha and are summarized only at a high level here.

---

## [Unreleased]

---

## [0.54.0] - 2026-12-22

### Added

- After a successful call, `ContextUsageSnapshot.used_tokens` is the input reported by the provider (uncached, cache read and cache write) instead of the local estimate. The new optional `local_estimate_tokens` keeps the local estimate of the same prompt.
- Local estimates are scaled by the ratio between the two for the next call to the same model: during a run from the last successful prompt, at the start of a run from the latest `run_execution_metrics` in history. Tool definitions, message budgeting, compaction planning and the final measurement share the ratio. Reports below half or above twice the local estimate are treated as incomplete and ignored.
- `graph.readPromptUsageCoefficient()` exposes the ratio to Hosts that estimate a prompt outside a run.

### Changed

- Host context builders must forward `GraphExecutorContextBuildInput.calibrationCoefficient` through `promptBudgetLimits`. Builders that do not forward it keep using unscaled local estimates.

### Removed

- The sample-based calibration it replaces: `TokenUsageCalibrationSample`, `contextPolicy.tokenEstimation.calibration`, `AgentOrchestratorOptions.resolveTokenCalibration`, and the sample and route fields of `TokenUsageCalibrationTrace`. It required the Host to collect samples for a declared `TokenRoute`. Existing policies that still contain `calibration` keep loading; the key is ignored.

---

## [0.53.0] - 2026-12-22

### Added

- `createDefaultTokenizerPort({ estimateText })` lets a Host supply its own text estimate. The framework still accounts for message, tool-call and replay structure, so the Host does not need to reimplement `estimateMessage`.

### Changed

- `tiktoken` is now loaded on the first count for a configured encoding instead of when Linnkit is imported. Hosts that never use an encoding no longer load its WebAssembly module. Counts are unchanged. Bundlers no longer see a static `tiktoken/lite` import, so Hosts that use an encoding must keep the `tiktoken` package available at runtime.

---

## [0.52.1] - 2026-12-21

### Changed

- Project text and image messages directly into request blocks. Tool lookup tables are built only for replay and parallel result ordering. The runtime reorders matched tool results in its own request array while keeping the input history intact.

---

## [0.52.0] - 2026-12-20

### Added

- Graph context builders can forward `deferContextCompaction` to the agent orchestrator. The runtime plans replacements only when final prompt usage triggers compaction, and releases the selector before inference. Existing builders continue to supply eager candidates.

### Changed

- With the built-in providers, synchronous estimation and tracing off, store just the calibrated budget per decision. Custom providers and traced runs retain individual calibration details. Final messages, per-message accounting and image admission use the full output as before.

---

## [0.51.6] - 2026-12-20

### Changed

- Use the lightweight tiktoken WebAssembly module and read each bundled vocabulary on first use. Node hosts should keep the full tiktoken package available at runtime, including its lite module and encoder JSON files. Supported encodings, special token handling and the estimation fallback are unchanged.

---

## [0.51.5] - 2026-12-20

### Changed

- Keep final token counts in message order and reuse those positions for budgeting, image admission and compaction. Reduce temporary arrays during history replay, fence assembly and ledger creation.

### Fixed

- Assemble very long histories and retain working memory strategies without exceeding the JavaScript function argument limit before trimming.

---

## [0.51.4] - 2026-12-20

### Fixed

- Count messages still skipped after all working memory strategies finish. Prioritizing the latest tool group after a tool call could previously produce a negative skipped count. Message selection and token budgets are unchanged.

---

## [0.51.3] - 2026-12-20

### Changed

- Reduce intermediate allocations when replaying long histories. Preserve message order, calibration details, and the position of tool groups after a provider reorders messages.
- Share implementation modules across ESM entry points. Keep the entire dist directory when deploying. CommonJS entry points remain self-contained, and browser safety checks now follow local imports through the package.

---

## [0.51.2] - 2026-12-20

### Changed

- Speed up default token estimates for ordinary text by using the built-in encoding's ordinary BPE path. Inputs containing a possible special token retain the existing validation and estimation fallback.

---

## [0.51.1] - 2026-12-19

### Changed

- Long history replay evaluates only the context admission rule and shares projection methods across events. Message state remains local to each event.
- Token calibration reuses resolved policy values. Compaction fingerprints process ordered IDs incrementally with the same delimiters and Unicode semantics.
- Corrected the realtime guide to reflect that completed thoughts do not enter the prompt as separate messages.

---

## [0.51.0] - 2026-12-19

### Added

- Hosts can supply `processing.yieldDuringTokenization` to let other work run
  while the orchestrator estimates a long history. The callback is optional.
  Providers receive the complete list in the original order.
- `formatAgentLlmMessages` accepts a read-only input list and an optional
  `onFormattedMessage` callback for mapping emitted positions to source messages.
- Low-level pipelines can specify `estimateFinalTokens` for the final view.

### Changed

- The context manager measures each final message once for both local and
  calibrated totals. Provider overrides, image costs and remote counts retain
  their separate roles. Subclasses overriding `runPipeline` should forward
  the full options object to preserve final accounting and scheduling.
- Compaction scans consecutive ranges in message order and keeps tool groups
  atomic. Plain histories no longer need a replacement source index.

---

## [0.50.2] - 2026-12-19

### Changed

- Context builds reuse calibrated token estimates for the same final message
  within one build. Image admission, compaction planning and usage breakdowns
  share those estimates. A new build always measures its own final messages.
- Text histories skip image admission calculations and tool grouping when
  there are no matching inputs. Context builds also avoid copying provider
  states when tracing is off and allocate fewer intermediate token records.

---

## [0.50.1] - 2026-12-13

### Fixed

- With a plain `Checkpointer`, the graph now confirms mid-run user input only
  after `save` succeeds for the checkpoint containing it. A failed write returns
  the input to the Host queue with its original ID.
- Repeated `runUntilYield` calls on the same `GraphExecutor` now read the
  latest checkpoint. Startup values can no longer overwrite saved history or
  restore fields a node has deleted.

### Changed

- `npm run typecheck` now checks tests and fixtures under `src/`. The
  contributor guide lists the full pre-release checks and what each covers.

---

## [0.50.0] - 2026-12-13

### Added

- Persistent Host notifications at run start and between tool batches. Register
  a persisted user fence, pass `notificationId` in `request.fences` at startup,
  and use `PendingNotificationPort` with an execution checkpoint writer during
  a run. Both paths produce a `context_injection` event with a stable ID,
  `source: 'host'` and `delivery: 'run_start'` or `'mid_run'`. SSE and replay
  preserve that identity. Each notification reaches the model in a separate
  tagged user-role message, after tool results and before any concurrent user
  input. Current-run notifications survive compaction and leave turn boundaries
  unchanged. Existing fences and user input need no migration.
- `createPendingNotificationQueue` and Graph scenario support for testing
  delivery, recovery and ordering. See [Host notifications](./docs/integration/host-notifications.md).

---

## [0.49.1] - 2026-12-01

### Changed

- The tool protocol fuse now counts rounds, not calls. A round is every tool
  call in one assistant message; `tool.protocol_fuse` fires after four
  consecutive rounds whose calls were all protocol errors. Previously each
  call counted, so a single message with four invalid parallel calls stopped
  the run before the model had seen any of the errors. A round that has at
  least one successful call, or one that failed for a non-protocol reason,
  resets the count; a cancelled round is not counted. The count is still
  stored in the checkpoint as `_consecutiveToolProtocolErrors`, now in rounds;
  a run resumed from an older checkpoint reads its stored value as rounds.

---

## [0.49.0] - 2026-11-29

### Added

- Tool image retention. A run that keeps reading images (for example, checking
  every rendered page of a document) no longer grows each model request until
  the provider rejects it. A new default preprocessor,
  `ToolImageRetentionPreprocessor`, attaches only the most recent tool-result
  images to the request:
  - configured by `contextPolicy.toolOutput.imageRetention`
    (`keepLatest`, default 24; `removalStep`, default 8; `removalStep` must not
    exceed `keepLatest`). Once there are more than `keepLatest` tool images,
    the oldest are dropped in blocks of `removalStep`, so a request always
    carries 17–24 of them by default and its prefix only changes once every
    `removalStep` new images, which keeps prompt caching effective;
  - a tool result that loses an image keeps its observation and gets a short
    note naming the omitted file, so the model can ask for it again;
  - `user_input` images and the tool results returned after the latest
    assistant message are never dropped;
  - only the outgoing request copy changes; runtime events and persisted
    history are untouched, and `imageInputAdmissionEvidence` lists only the
    images actually sent.
- `countOmittedToolImages`, `guaranteedRetainedToolImageCount` and
  `resolveToolImageRetention` (from `linnkit/context-manager`), plus
  `DEFAULT_TOOL_IMAGE_RETENTION` and `AgentSpecToolImageRetentionPolicy`
  (from `linnkit/contracts`). A Host that skips re-attaching an image the
  model "already has" must only trust the newest
  `guaranteedRetainedToolImageCount(...)` tool images (17 by default); older
  ones may have been dropped from the request.

### Changed

- `defineContextPolicy()` now fills `toolOutput.imageRetention` with the
  defaults, and `contextPolicyToPreprocessorOptions()` /
  `contextPolicyToExecutionOptions()` carry it through.

---

## [0.48.0] - 2026-11-26

### Added

- Parallel tool calls. A tool declares `parallel: true` (new optional field on
  `ToolRuntimeDefinition` and `BaseTool`; Host tool catalogs must pass it
  through `getToolDefinition`). When one model reply contains several calls,
  `ToolNode` runs each run of adjacent `parallel` calls as a group; a call
  without the declaration is a barrier that waits for the group before it and
  finishes before the next call starts. Undeclared tools behave exactly as
  before. Within a group:
  - at most `maxParallelToolCalls` calls run at once (new optional
    `ToolNodeDependencies` field, default 3, positive integer; the model cannot
    change it), the rest queue in call order;
  - a call that returns a failure does not affect its peers; each call gets
    its own result, as in a serial batch. If a tool port throws, no further
    calls start, running peers finish and are committed, then the error is
    raised;
  - each result is published, written to working history and committed as the
    call finishes, so a crash or pause never re-runs a finished call;
  - every running call receives the cancel signal; running calls settle as
    cancelled during execution, unstarted and later calls as cancelled before
    execution;
  - consecutive protocol errors are counted in call order after the group, so
    the fuse does not depend on timing;
  - a parallel tool must not return `control.requireUser`,
    `control.terminateRun` or `control.finalAnswer`; such a result settles as a
    `TOOL_RESULT_CONTRACT_VIOLATION` error.
- `buildCanonicalInferenceRequest` puts the tool results that directly follow
  an assistant tool-call message back into call order, since parallel results
  enter history in completion order.

### Changed

- **Breaking:** the checkpoint records in-flight tool calls as
  `EngineLocalState.executingToolCallIds: ToolCallId[]` instead of the single
  `executingToolCallId`. It is always a subset of `pendingToolCalls`; settled
  calls leave it with the same commit, calls still running stay. On continue,
  each listed call is reconciled through `ToolRecoveryPort` on its own.
  `parseEngineCheckpoint` still reads checkpoints saved by 0.47.0 and earlier
  and turns `executingToolCallId` into a one-element `executingToolCallIds`;
  a checkpoint carrying both is rejected. Hosts that check "this result belongs
  to the in-flight call" must test membership in `executingToolCallIds`.
- **Breaking:** `executeTool` receives a `ToolExecutionContext` derived for that
  call, not the shared `state.local.toolContext`. `parentToolCallId` is set
  only on the derived context, so concurrent calls no longer overwrite each
  other's parent identity (which would attach child-run traces to the wrong
  tool card). The derived context reads the same run history; writes a tool
  makes to it are not seen by other calls. The model-input resolver and
  observation preview receive the same per-call context.

### Documentation

- `docs/integration/tools.md` §5.1 describes declaring parallel tools, the
  group limit, failure, cancel, result order and per-call ToolContext;
  `persistence.md` covers checkpoints with several in-flight calls and reading
  old checkpoints; `realtime.md` and `child-runs.md` describe parallel
  `tool_process` events and parallel child runs.

---

## [0.47.0] - 2026-11-26

### Removed

- Cloud quota fallback. `GraphAgentExecutorDependencies.cloudQuotaFallbackModelId`,
  `LlmCallOptions.cloud_quota_fallback_model_id`,
  `LlmFallbackObserver.onCloudQuotaFallbackApplied`, the `'cloud-quota'`
  `ModelFallbackPolicy`, `ErrorClassifier.isCloudQuotaError` and the run model
  lock (`ExecutorLocalState.runLockedModelId`) are gone. The quota detection
  matched one host's Chinese error wording and keyed off its billing mode, which
  does not belong in a general framework; a service that wants to fall back to
  another model on quota errors should do it server-side. Checkpoints saved by
  0.46.0 and earlier that carry `runLockedModelId` still load; the field is
  dropped and the run continues with the requested model.
- The two quota message patterns in `ErrorClassifier` ("已达上限", "免费期已结束").
  Such errors are now classified by the generic rules.
- `ToolExecutionContext.activeModelId`, added in 0.46.0. Without the run model
  lock it always equalled `modelId`; decide tool result delivery from `modelId`.
- `ModelCatalogEntry.billing_mode`. Linnkit no longer reads billing modes.

### Changed

- A model with `enable_client_retry: false` is never retried by the client, even
  when the call passes `retry_policy: 'client'`. This replaces the hard
  "no client retry for cloud billing" rule: hosts mark models whose every request
  is billed (or retried server-side) with `enable_client_retry: false`.

---

## [0.46.0] - 2026-11-26

### Added

- `ToolExecutionContext.activeModelId`: the model that will receive this tool
  result, set by ToolNode before each tool runs. It equals `modelId` until a
  cloud quota fallback locks the run to the fallback model, and then names the
  fallback model. Hosts deciding whether a tool result may carry images should
  read it instead of `modelId`; otherwise a text-only fallback model gets an
  image and the next LLM call fails input preflight. It is a runtime-reserved
  key, so Host tool-context patches cannot set it.

### Removed

- `ExecutorLocalState.lastSuccessfulLlmModelId` and its `ExecutorLocalPatch`
  key. The LLM stage still wrote it, but nothing has read it since 0.42.0.
  Checkpoints saved by 0.45.0 and earlier that carry the field still load; the
  value is dropped on load.

### Documentation

- Tool development guide §7.4 now spells out why the Host must decide about
  returning images before the tool runs: once an image reaches history, every
  later LLM call on a route without image input fails preflight.

---

## [0.45.0] - 2026-11-21

### Added

- Abort grace period for tools. After a pause or cancel signal, `ToolNode`
  waits at most `abortGraceMs` (new optional `ToolNodeDependencies` field,
  default 3000 ms) for the running tool to
  finish. A tool that ignores the signal is then treated as an `AbortError`,
  exactly like a tool that honoured it: a pause leaves the call for
  reconciliation before continuing, a cancel settles it as cancelled. Its late
  result is discarded and never reaches history. The deadline starts only when
  the signal fires and does not limit normal tool run time. Previously a
  pause could stay unsettled (`status=paused`, no `pausedAt`) for as long as
  such a tool ran, holding the conversation's concurrency slot.

---

## [0.44.0] - 2026-11-18

### Added

- Mid-run user input. A Host can give the Graph an optional
  `pendingUserInputPort` (`PendingUserInput` / `PendingUserInputPort` in the
  graph exports). After a tool batch settles and before the run returns to the
  model, `ToolNode` claims the pending inputs, publishes each as a `user_input`
  fact with `delivery: 'mid_run'` after all the batch's tool outputs, and
  commits them with the same tool boundary. It confirms after the commit and
  releases them back to the Host if the commit fails. Nothing is claimed when
  the batch does not return to the model, when a pause or cancel signal has
  arrived, or when no step is left for another model call. Child runs should
  not receive the port. Hosts without the port behave as before.
- `user_input.delivery` (optional, `'mid_run'`) and the `AiMessage` type
  `user_steer`. A mid-run input enters the context as `user_steer` and is sent
  to the model as an ordinary user message. The start of the current turn is
  still the run's starting `user_input`, so current-turn fence assembly and
  cleanup, tool history grouping and working-memory protection are unchanged.
  Steers in the current run are core context and are protected from
  compaction; steers from earlier runs are treated as historical user text.
- `SSEUserInputEvent` in the `SSEEvent` union. A mid-run `user_input` goes to
  the realtime channel (`shouldEmitRuntimeEventToSse` is true) and
  `runtimeEventToSSEEvent` projects it with the user's text and
  `delivery: 'mid_run'`, so clients learn where a steer was delivered while
  the run is still going. Starting inputs are still not sent back. Clients
  that switch exhaustively over `SSEEvent['type']` need a `user_input` case.
- testkit: `createGraphScenario` runs the real Graph in memory (LlmNode,
  ToolNode, WaitUserNode, the event bus, the persistence queue and a JSON
  round-trip of every checkpoint) with a scripted model, scripted tools and an
  in-memory steering queue. A scenario can start several runs in one
  conversation, steer, pause, continue or cancel at any point, and returns the
  run status instead of throwing. Supporting exports:
  `createScriptedToolRuntime`, `createPendingUserInputQueue`,
  `createRuntimeEventRecorder`, `formatRuntimeTimeline`,
  `formatModelMessages`, `userInputText`, and the steering invariants
  `validateSteeringInvariants` / `assertSteeringInvariants` (S1–S5).
- testkit: `createScriptedInferenceHarness` also accepts a function that
  chooses each turn from the request, awaits an async `assertCall`, exposes
  `getInferencePort()`, and lets a scripted tool call omit `id` (generated per
  call) and pass `arguments` as an object instead of `argumentsJson`.

---

## [0.43.0] - 2026-11-12

### Fixed

- `GraphExecutor.resumeSession` now finishes the tool batch that an
  interactive (`requireUser`) tool interrupted before returning to the model.
  Previously a resume always went to `llm`, so calls queued after the
  interactive tool in the same batch never ran. The batch was left with calls
  that had no results, context building dropped the whole group — including
  the user's answer — and the model asked the same question again.

### Changed

- Without `nodeId`, `resumeSession` starts at `tool` when the waiting
  checkpoint still has pending tool calls, and at `llm` otherwise. Passing a
  `nodeId` other than `tool` while calls are pending now throws. Hosts that
  passed `nodeId: 'llm'` should drop it.

---

## [0.42.0] - 2026-11-11

### Breaking

- Remove the tool model-input requirement protocol. `ToolRuntimeDefinition`
  and `BaseTool` no longer accept `modelInputRequirement`,
  `modelInputDelivery` or `resolveModelInputRequirement`;
  `ToolExecutionContext.modelInputAdmission`, `ToolModelInputAdmission`,
  `ToolModelInputDelivery` and `ToolModelInputCapabilityValidatorPort` are
  gone, and `ToolNode`, `ChildRunInvoker` and the testkit no longer take a
  `modelInputCapabilityValidator`. Whether a tool returns images is the
  Host's decision: the caller may be a model or a Host-originated call with no
  model, and only the Host knows which.

### Changed

- `ToolNode` no longer checks the last successful model before running a tool
  and no longer rejects Host-originated calls that have no model. Attachments a
  tool declares are always passed to `ToolModelInputResolverPort`; cache hits
  reuse the attachments resolved at the time.
- The LLM prepare stage exposes the tool schemas the Host provides without
  filtering them by model image support or adding tool image requirements to
  the request. The input preflight still validates images actually present in
  the request against the active route.

## [0.41.0] - 2026-10-30

### Breaking

- Require Zod `^4.6.6` for all public schemas and validation results. Hosts must
  migrate their own schemas to Zod 4 before upgrading; Zod 3 schemas are no
  longer compatible with the framework's public contracts. Validation failures
  use Zod 4 issue codes and messages.

### Security

- Move contract validation to the patched Zod 4 line to address
  GHSA-mrhx-c7xc-m3w5. Zod 3 has no patched release.
- Update the locked test/build dependencies and pin esbuild 0.28.1 while
  tsup still requests the vulnerable 0.27 line. This override only affects
  development tooling; it does not add a runtime dependency for consumers.

### Changed

- Preserve recursive JSON input/output types, string-keyed metadata records,
  and caller field paths in tool-call and child-run validation. Runtime event
  and message payload shapes remain unchanged.

## [0.40.0] - 2026-10-27

### Breaking

- Remove the legacy `document_fragment`, `context_before` and `context_after`
  message types from `AiMessage` and AgentSpec must-keep policies. Host context
  must use `context_injection` with registered fences; token classification no
  longer recognizes those legacy types. Hosts must explicitly migrate any stored
  messages and policy configurations before upgrading. The framework does not
  silently rename historical messages or infer a product fence kind.

### Fixed

- Restore the host-neutrality gate after the standalone repository split: scan
  real local sources and fail on missing or empty targets. Include build entrypoints
  and test fixtures in product-name checks, replacing product-specific regression
  examples with neutral tool, run and fence scenarios.

### Integration

- Includes the dynamic output-budget fix from `0.39.0`. Hosts must use their fence
  adapter for product context, while explicit response reservations keep their
  existing meaning. This release includes the remaining changes previously held
  outside the `0.38.x` releases.

## [0.39.0] - 2026-10-27

### Changed

- Separate model output capacity from response reservation. With a prepared route
  and no explicit response reservation, build against the effective window while
  leaving at least one generation token; after measuring the complete Prompt,
  bound each request by the remaining window and the model/policy output limit.
  This intentionally changes the default input budget and compaction watermarks;
  explicit `reservedForResponse` and standalone fallback reservations are preserved.

### Fixed

- Accept routes whose maximum output equals their context window. Resolve the
  effective budget before constructing Context Manager configuration, so inherited
  response defaults cannot reject a smaller explicit window. Apply the same budget
  rules to internal compaction, retries, and fallback route admission; successful
  usage snapshots report the actual requested output limit.

### Integration

- This release is based on `0.38.1` and includes only the output-budget fix.
  Existing explicit response reservations and public message types are preserved.
  Hosts should expect default input budgets and compaction thresholds to use the
  effective window rather than subtract the model's entire output capacity.

## [0.38.1] - 2026-10-21

### Fixed

- Unknown top-level arguments rejected by the default `BaseTool` validator now list
  allowed parameter names and uniquely close spelling suggestions without changing
  arguments, echoing values, or starting tool execution.

## [0.38.0] - 2026-10-14

### Added

- Optional `maxRetriesByCategory` sub-budgets for transport, model-output, rate-limit
  and other retryable failures, with optional canonical failure `retry_category` supplied
  by the Host failure owner rather than inferred from provider-specific codes. All remain bounded by the existing same-model retry
  ceiling and total upstream-attempt budget; SDK retries stay disabled.
- Durable `llm_retry` lifecycle facts with one invocation identity, category counters,
  timing and terminal state. Runtime/SSE events, UI governance, optional final-error
  linkage and child retry/error trace payloads share formal browser-safe contracts.
  Request observations persist through the existing ordered writer during backoff,
  independently of uncommitted LLM output and checkpoint state.

### Changed

- Ordinary transport failures now use the existing exponential rate-limit backoff,
  capped at 60 seconds locally while retaining longer explicit wait suggestions.
  Empty responses are classified as model-output failures (`llm.empty_response`).
- Cancelling a retry wait aborts immediately, clears its timer and records cancellation.
  Retry success/exhaustion does not replace the authoritative Agent run lifecycle.

### Integration

- Hosts must handle the additive `llm_retry` Runtime/SSE type and child trace kinds
  `llm_retry` / `error`. Rendering, localization and run-resume controls remain Host
  responsibilities. This minor release is based on 0.37.5 and contains no unrelated
  unreleased runtime boundary changes.

## [0.37.5] - 2026-10-13

### Fixed

- Honor the Host's configured retry delay as the minimum wait for ordinary retryable
  LLM failures. A classifier's shorter default suggestion no longer overrides it;
  longer error-suggested delays remain intact. Rate-limit backoff, attempt budgets,
  cancellation and non-retryable failure handling are unchanged.

## [0.37.4] - 2026-10-09

### Fixed

- Preserve complete assistant tool batches in the next canonical model request, including
  batches larger than ten calls. Successful and failed results remain paired by call ID,
  with their original observation text and message order intact.
- Count only non-batch messages toward `workingMemory.toolPairingSearchRange`; sibling
  results no longer consume the pairing window. The default remains `10`. A new user
  input or assistant message closes the previous batch regardless of that window.
- Require one result per unique call ID. Missing results, duplicate declarations or
  outputs, and conflicting explicit tool names cannot form a complete replay or
  compaction group. Low-level messages may still omit the optional result tool name.
  Protected batches remain atomic when over budget, leaving capacity admission and
  automatic compaction responsible for resolving the excess.

## [0.37.3] - 2026-09-12

### Fixed

- Keep realtime thought deltas, answer chunks/resets and tool progress out of Graph working
  history and checkpoints while preserving their complete live journal. LLM, tool and
  cancellation history merges share the existing durable-event lifecycle rule, including
  when continuing a checkpoint with earlier stream progress. Complete reasoning, control,
  error, interaction and tool terminal facts remain intact; canonical model replay and
  chunk sequence validation are unchanged.
- Remove full-history schema parsing performed only for an LLM log count or an unused
  ToolNode setup value. Strict external and checkpoint admission remains in place.

## [0.37.2] - 2026-09-12

### Fixed

- Preserve allocated answer chunk identities and sequence numbers when a Host output
  processor filters text to an empty string. Graph, realtime mapping and durable answer
  assembly now stay aligned across filtered chunks and retries, without relaxing strict
  sequence validation or canonical Provider delta admission.

## [0.37.1] - 2026-09-12

### Fixed

- Commit the complete tool batch before raising a protocol fuse. Atomic checkpoint Hosts
  retain every admitted tool's terminal output when closing the execution, and explicit
  continuation consumes the committed error history without repeating rejected calls.
  A failed checkpoint commit remains a storage error rather than a falsely settled fuse.

## [0.37.0] - 2026-09-12

### Added

- Optional GraphNode cancellation settlement hook for already-admitted work at node transitions.
  It never starts work and is not invoked for resumable pauses.

### Fixed

- Commit cancelled ToolNode batches before AbortError leaves the graph, preserving completed
  tool outcomes and pairing unstarted calls. Durable Hosts no longer discard their staged
  terminal results when closing the execution checkpoint writer.

## [0.36.0] - 2026-09-11

### Added

- Explicit Host ownership of awaiting-user lifecycle for atomic checkpoint integrations.
  Provisional interaction events no longer have to change execution ownership before commit.
- Pause commands can fence the expected execution identity inside the Supervisor control
  lock, so a queued stale pause cannot interrupt a newly continued execution.

## [0.35.1] - 2026-09-11

### Fixed

- Initialize durable graph budgets before the first checkpoint, including child runs
  with execution policies. Every initial checkpoint now passes the public storage parser.

## [0.35.0] - 2026-09-11

### Added

- Child invocation accepts a Host-admitted initial request and turn identity. Frozen Host
  inputs, original model and step budget survive a crash before the first graph commit;
  continuation continues to consume only the original durable checkpoint.
- Paused child activation can attach the current parent execution's abort signal.

## [0.34.0] - 2026-09-11

### Added

- Atomic Host admission hooks for initial requests, replacement of settled paused runs,
  and human-interaction responses. Failed replacement leaves the original run resumable.
- Paused activation can require the previous execution identity as well as the timestamp,
  rejecting stale commands even when multiple transitions occur within one millisecond.
- Public `graph.parseEngineCheckpoint` validates stored execution state without Host casts
  or copied framework schemas, including budget, event and tool-call fields.

### Clarified

- Graph result `stepCount` is the current execution's increment; durable cumulative steps
  remain in the checkpoint. A yielded checkpoint continues with zero new execution steps.

## [0.33.0] - 2026-09-11

### Added

- Opt-in durable Graph execution boundaries, atomic event/checkpoint writer integration,
  and same-run `continueSession` preserving request, model and cumulative step budget.
- Tool intent barriers and owner reconciliation for unknown external outcomes. Completed
  calls and yielded nodes are not re-executed when reading a committed checkpoint.
- Pause intent and settlement, explicit paused-run activation, Host-driven boot restoration,
  atomic registry transitions and stale execution identity rejection.
- Persistent synchronous child execution using the original run, turn and input identities.
  Host descriptors, activation fences, capability validation and effect owners remain required.

### Fixed

- Cache hits retain durable terminal facts for each new tool call, including attachments.
- Checkpoint revisions now advance through every Graph route.

### Changed

- Removed the unimplemented `RunHandle.resume()` placeholder. Use the Supervisor's
  `resumePausedRun()` followed by Graph `continueSession`; interaction responses continue
  to use `claimResume()`. Existing non-recoverable Hosts remain opt-in and keep their policy.

## [0.32.3] - 2026-09-11

### Changed

- Allow testkit consumers to use Vitest 4 while preserving compatibility with
  existing Vitest 2 and 3 hosts.

## [0.32.2] - 2026-09-07

### Fixed

- Keep answer chunk sequence allocation transactional across the streaming adapter and Graph runtime event bridge. A failed downstream publish no longer consumes the current `final_answer_chunk.seq`, so a subsequent retry can publish the same chunk without creating a sequence gap.

## [0.32.1] - 2026-09-05

### Fixed

- Preserve type and value exports inside published namespaces, including nested
  `runtimeKernel.graph`, generic child-run contracts and Host ports. The previous
  declaration bundler emitted some imported types as value-only aliases, causing
  downstream TypeScript errors despite valid source contracts.
- Preserve one declaration module graph with pinned `rollup-plugin-dts`, independently
  of tsup's JavaScript bundles; avoid cross-chunk namespace flattening and duplicate
  class identities. Public entrypoints and runtime behavior are unchanged.
- Verify all public declaration entrypoints with strict Bundler and NodeNext consumers,
  without source aliases or `skipLibCheck`, in CI and the release gate.

## [0.32.0] - 2026-09-04

### Added

- Added the host-controlled `yield_after_batch` tool completion mode. Host-originated
  runs can now return a fully settled tool batch without invoking the LLM or changing
  the reusable tool's own `terminateRun` semantics.

## [0.31.1] - 2026-09-03

### Fixed

- Fixed `ToolContext` runtime capability identity across the package root, `runtime-kernel`, and `testkit` bundles. ESM and CommonJS consumers can now admit a context through one public entry and read or derive it through another without creating isolated hidden-binding registries.

## [0.31.0] - 2026-09-03

### Added

- Added ordered durable attachment refs to successful child `tool_output` parent-trace projections. Runtime→SSE mapping preserves the refs for Host compact history and full Subrun UI admission without copying resource bytes or exposing them to the parent Agent context.
- Added explicit tool model-input delivery semantics. `required` remains the default, while `when_supported` keeps the main tool operation available to incompatible models and exposes the active-model admission decision through `ToolExecutionContext.modelInputAdmission` before tools create temporary attachment grants.
- Added the ephemeral `context_usage_snapshot` Runtime/SSE contract. `LlmNode` publishes one snapshot through the existing RuntimeEventSink after every successful Provider attempt, while final durable recovery remains owned by `run_execution_metrics.context_usage`.
- Added unified automatic context compaction. `contextPolicy.compaction` resolves the trigger/target ratios, retained tool groups, summary output cap, and per-run commit limit; Context Manager exposes pure plan/validate/rebuild contracts while Graph owns the internal current-model call, remeasurement, admission, and `history_summary` commit.
- Added typed `llm.context.compaction_failed` / `llm.context.compaction_insufficient` errors, `context_compaction` telemetry (including Provider-attempt index and raw compression ratio), and run terminal step facts for observing soft suppression, hard-limit recovery, token release, duration, cache usage, and step-budget exhaustion.
- Added `RuntimeEventCommitPort` so root and child Graph runs can durably commit a pending `history_summary` before realtime fan-out. After Host ack, Graph emits summarization end and publishes the same fact through the existing RuntimeEvent publisher; persistence consumers deduplicate by fact ID. Durable commit is the non-rollback boundary: only commit failure emits summarization error, while production progress callbacks are no-throw and post-commit fan-out failure preserves the committed summary.
- Added canonical inference cache breakpoints at the end of the system prompt and latest history summary. Provider adapters may project these stable anchors to native prompt-cache controls without changing request semantics.

### Changed

- Context projection now treats ordered Assistant replay as the sole model-facing owner of canonical reasoning. Complete thought events remain durable for UI and audit but never become a second model message; all replay reasoning stays in its original Assistant order until formal compaction. Local token estimation now follows that same replay shape.
- Replaced the product-shaped tool Schema context with `ToolSchemaBuildRequest`. Linnkit now forwards the generic invocation to the Host schema provider without naming or projecting Host model-purpose fields.
- Replaced the OpenAI-shaped `AgentAiEngine` callbacks with the structured `CanonicalInferencePort`; `LlmCaller`, retry/fallback, quickstart and testkit now share the same canonical request/event stream.
- Renamed the scripted provider fixture to `createScriptedInferenceHarness` and changed quickstart configuration from `llm` to `inference`.
- Provider continuation replay now requires the versioned payload and full producer route identity; usage enters telemetry only through actual canonical `usage` events.
- Prompt admission now uses the prepared model's formal inference route as its capacity baseline. Agent policy capacity fields are optional explicit caps, and `defineContextPolicy()` plus policy merging preserve their absence instead of materializing hidden limits. Only standalone integrations without a model route use the 256K context / 16K output framework fallback.
- The effective input budget reserves the resolved output limit and prepared Tool definitions before Context Manager message trimming; the same output limit is then applied to the provider request.
- Graph now measures the final reminder-applied messages and prepared tools through the active token route. Every successful provider attempt produces a strict `ContextUsageSnapshot` with normalized System prompt, Conversation, and Tool definitions attribution; failed attempts do not commit snapshots.
- Policy and quota fallback candidates are rejected before provider execution when their route cannot hold the active Prompt and output limit. A successful fallback is remeasured against its own route, tokenizer calibration, and served model identity.
- The latest successful Prompt snapshot is stored in Graph local checkpoint state so Host projections can rebuild it without replaying tokenization.
- Context build is now side-effect free with respect to LLM calls and durable facts. A compaction candidate contains only serializable plan data and formatted anchors; `applyCompaction()` validates a fixed-format checkpoint, rebuilds through the normal Context Manager pipeline, and returns a pending summary draft.
- Automatic compaction uses the run-locked main model, sampling/reasoning settings, stable tool schema order, and `tool_choice=none`; Provider or route differences remain confined to canonical inference adapters rather than creating alternate compaction algorithms.
- Graph step accounting now has one `maxSteps` limit. Context compaction no longer resets or expands the step budget, and wait-user resume preserves only the current run's compaction attempt count, committed count, and last committed fingerprint while reassembling execution-scoped policy.

### Removed

- Removed the legacy Summary pipeline and its dedicated model surface: `SummarizationProvider`, `AISummaryGenerator`, candidate/trigger helpers, `CheckpointSummarizationProvider`, `SummaryGenerationRequest` / `SummaryGenerationResponse`, and the context-build `summaryEvents` / `internalLlmCalls` sidecars.
- Removed `AgentSpec.contextPolicy.summarization`, `AgentSpec.contextPolicy.checkpoint`, the `budget-warning` reminder trigger and `budgetWarningRatio`; use the new `contextPolicy.compaction` group.
- Removed `ContextCheckpointTool` / `createContextCheckpointTool`, checkpoint marker exports, `GraphExecutorConfig.maxCheckpoints`, and checkpoint-driven step-reset behavior.
- Removed `contextPolicy.reasoningRetention`, `keepLatestThoughts`, and `MAX_THOUGHTS_TO_KEEP`; UI thought projection is no longer a model-context retention policy.
- Removed `InternalLlmCallUsage`; context-internal compaction calls now emit the normal `llm_call` telemetry and token-ledger usage directly from the Graph stage that performs the call.

### Compatibility

- `ToolSchemaContext` and `AgentInvocationRequest.imageGenerationModelId` were removed. Host `ToolCatalogPort` implementations must accept `ToolSchemaBuildRequest`, validate their own invocation extensions, and derive concrete-tool Schema context outside Linnkit.
- This is an intentional breaking Host contract change. `AgentAiEngine`, its callback stream types, `createScriptedAiEngineHarness`, and `LinnkitQuickstartConfig.llm` were removed without aliases or a dual-port bridge. Hosts must implement `CanonicalInferencePort` and migrate tests/configuration in the same upgrade.
- The source version is bumped to `0.31.0` because the automatic compaction contracts and durable commit port change the public Context Manager, Graph, and Host integration surfaces. This Unreleased train also includes the route-driven Prompt budget and final usage snapshot changes prepared after `0.28.0`.
- Hosts that previously relied on Linnkit's implicit 232K context / 2.4K response policy defaults must provide real model-route capacities. With a default `256000 / 16384` route and no Agent caps, the provider output limit is `16384` and the pre-tool input budget is `239616`.
- `contextPolicy.budget.reservedForResponse` must now be positive. `AgentProcessingResult.metadata` no longer duplicates context token usage; consumers must read `contextBuildResult.tokenUsage` for build-time messages and the Graph `contextUsage` snapshot for the final successful Prompt.
- This compaction convergence is an intentional breaking `0.x` minor change. Hosts must replace `summarization` / `checkpoint` policy fields with `compaction`, provide the new context-builder apply port and durable-before-fanout `RuntimeEventCommitPort`, and remove manual checkpoint tool registration. The superseded `RuntimeEventCommitBarrier` is removed without an alias; no migration adapter or dual-read path is provided.

## [0.28.0] - 2026-08-09

> Published release. This is the first npm / GitHub Release after `0.21.0`; it includes the unpublished `0.22.0`-`0.27.0` internal milestones below.

### Changed

- Execution-time observation governance now publishes the host-owned durable blob reference as `tool_output.metadata.observationTruncation.blobId` instead of injecting a runtime field into each tool owner's structured `data`.
- Historical truncation metadata without `blobId` remains readable; every newly truncated live output carries the reference returned by `ObservationPreviewPort`.

### Included milestones

- `0.22.0`-`0.23.0`: unified context-internal LLM usage contracts and telemetry.
- `0.24.0`: centralized runtime identity ownership, host-originated tool-call bootstrap, and turn-scoped raw tool retention.
- `0.25.0`: canonicalized durable `tool_output` results and removed duplicate output representations.
- `0.26.0`: made `subrun_trace` an explicitly ephemeral realtime projection.
- `0.27.0`: removed host-specific product semantics from public runtime and context-manager contracts.

### Compatibility

- Minor bump because `ObservationTruncationMeta` adds the optional durable `blobId` contract and new live truncation results publish that reference in runtime metadata rather than tool-owner `data`.
- Consumers upgrading from the last published version (`0.21.0`) must also apply the compatibility notes in the included `0.22.0`-`0.27.0` milestone sections below.

## [0.27.0] - 2026-08-08 (unpublished milestone; included in 0.28.0)

### Changed

- Removed the host-specific `citationOffset` field from `ToolExecutionContext` and execution metadata.
- ToolNode no longer interprets `tool_output.data.citations` or computes citation numbering; hosts now own citation sequencing as product semantics.
- Replaced the product-shaped context-manager `GenerateRequest` / `GenerateResponse` hook with the summary-specific `generateSummary` port and `SummaryGenerationRequest` / `SummaryGenerationResponse` contracts.
- Removed project, document, editor-block, quote, rejection, autocomplete-intent, and behavior fields from Linnkit's public context-manager surface; hosts retain those fields in their own invocation contracts.
- Observation preview metadata now passes any validated non-empty host document type to `ObservationPreviewPort` instead of recognizing a built-in product document-type list.
- Production comments and active integration examples now use host-neutral terminology; a package-wide no-host-leakage contract test prevents product names and rich host request fields from returning to production source.

### Fixed

- Runtime Agent observation admission now preserves valid tool output boundary whitespace (for example, a trailing newline in file content) while continuing to reject blank observations, keeping the contract aligned with `StructuredToolResult` and durable `tool_output`.

### Compatibility

- Minor bump because `@linnlabs/linnkit/runtime-kernel` removes the public `citationOffset` field and its runtime behavior, while `@linnlabs/linnkit/context-manager` replaces the generic generate hook with a summary-specific port. Hosts must own citation sequencing and adapt registered summary execution to `{ agentId, content, modelId }`; no alias or fallback is provided.

## [0.26.0] - 2026-08-05 (unpublished milestone; included in 0.28.0)

### Changed

- `subrun_trace` now requires `ephemeral: true`; it remains a realtime parent-display protocol while Host-owned compact trace history is the only reload source.
- Runtime event lifecycle governance rejects every `subrun_trace` from EventStore persistence and durable UI replay, even if an unparsed caller attempts to override the flag.

### Compatibility

- Minor bump because the public RuntimeEvent schema no longer accepts durable `subrun_trace` values. Hosts must persist child RuntimeEvents and project parent trace history separately; there is no legacy dual-read or fallback.

## [0.25.0] - 2026-08-05 (unpublished milestone; included in 0.28.0)

### Changed

- `tool_output` now has one canonical durable result contract: governed `observation`, structured `data`, explicit `error`, attachments, duration, and runtime metadata. The duplicate top-level `output`, open `payload`, `payload.output`, and `payload.result` representations were removed.
- Tool messages keep the model-facing observation in `content` and programmatic data in `metadata.data`; checkpoint detection no longer depends on a serialized `raw_output` shadow copy.
- Tool idempotency reconstructs structured results from canonical history fields and reuses already admitted attachment references without persisting execution-only `control`, `modelInput`, or observation preview declarations.
- Child-run trace projection uses canonical tool `data` for tool-card output while preserving the existing trace DTO and UI behavior.

### Compatibility

- Minor bump because Runtime/SSE tool-output schemas and creator signatures changed. Callers must provide either `{ status: 'success', observation, data }` or `{ status: 'error', observation, error }`; legacy tool-output fields are rejected without dual-read or fallback.

## [0.24.0] - 2026-07-26 (unpublished milestone; included in 0.28.0)

### Added

- Added `createHostToolCallBootstrap` to `@linnlabs/linnkit/runtime-kernel`. It constructs one host-originated standard tool call, its matching `tool_call_decision`, and the typed `tool` node prime patch from a single identity source while leaving event publication, persistence, runtime context, and execution ownership with the host.
- Added the public Runtime identity contract with centralized schemas, identity ownership, cross-field invariants, and explicit legacy history reference semantics.

### Changed

- Tool idempotency keys now use a 32-hex (128-bit) SHA-256 prefix instead of the legacy 16-hex prefix. Missing `conversation` or `turn` scope identity now fails explicitly rather than falling back to another scope.
- Tool pair retention now uses a turn-scoped raw tool window: current tool turn plus the latest historical tool turn are kept as original `tool_calls -> tool_output` groups, while older raw tool groups remain dropped.
- Context build no longer rewrites `tool_calls.function.arguments` or summarizes `tool_output`; tool output size governance is centralized in execution-time `toolOutput.observationGovernance`.
- Added `workingMemory.maxRecentToolRuns` as the canonical turn-window field; `maxRecentToolInteractions` remains as a deprecated compatibility alias.
- New `final_answer` facts now use one canonical identity across `RuntimeEvent.id`, `answer_id`, realtime seal, durable projection, and UI message identity.
- `createFinalAnswerEvent` and `createSSEFinalAnswerEvent` now accept `answerId` as their sole event/answer identity and no longer accept a separate event ID.
- `createSSEHistorySummaryEvent` now derives the wire `summary_id` from the Runtime event ID instead of accepting a second independently assignable identity.
- Runtime and SSE event creators now expose narrow options that cannot override identities or payload fields already owned by explicit creator arguments, including for direct JavaScript callers.

### Compatibility

- Minor bump because `@linnlabs/linnkit/runtime-kernel` adds a new public helper and contracts add identity exports while final-answer creator signatures change.
- Legacy 16-hex tool idempotency keys are not prefix-matched or dual-read. A retry of a pre-0.24 tool call is treated as a cache miss and uses the 32-hex contract for the new result.
- Breaking for explicit `AgentSpec.contextPolicy.toolHistory` configs: `maxPairTokens` and `maxOutputSummaryTokens` were removed. Remove those fields and configure output preview limits via `toolOutput.observationGovernance` instead.
- Breaking for direct final-answer creator callers: remove the separate event ID argument and pass the stable answer segment ID once. Immutable legacy events remain readable at host durable rebuild boundaries.
- Breaking for direct SSE history-summary creator callers: remove the separate `summaryId` argument; `summary_id` is now always the event ID.

## [0.23.0] - 2026-06-23 (unpublished milestone; included in 0.28.0)

### Added

- Added `InternalLlmCallUsage` to `@linnlabs/linnkit/contracts` as the single public DTO for context-internal LLM usage sidecar data.

### Changed

- `ProviderResult`, context build results, and `GraphExecutorContextBuildOutput` now share the contracts-level `InternalLlmCallUsage` type instead of repeating the same shape across layers.

### Compatibility

- Minor bump because `@linnlabs/linnkit/contracts` exposes a new public schema/type and internal context usage contracts now have a single source of truth.

## [0.22.0] - 2026-06-23 (unpublished milestone; included in 0.28.0)

### Added

- `GenerateResponse` can now carry optional `canonicalUsage` so host-provided context-internal generation hooks do not drop provider usage.
- Context provider results and `GraphExecutorContextBuildOutput` can now expose context-internal LLM usage sidecar data without writing audit usage into model context.
- `llm_call` telemetry events now accept optional `phase` and `purpose` fields; `buildContextStage` emits `phase: 'context-internal'` events for internal context LLM usage such as summarization.

### Compatibility

- Minor bump because `@linnlabs/linnkit/context-manager` and `@linnlabs/linnkit/runtime-kernel` expose new optional public contract fields.

## [0.21.0] - 2026-06-20

> Published release. This is the first npm / GitHub Release after `0.10.0`; it includes the unpublished `0.11.0`-`0.20.0` internal milestones below.

### Added

- `GraphExecutorContextBuildOutput` can now carry context token components and context component ledger entries.
- `context_build` telemetry events now accept `tokenComponents` and `tokenLedgerEntry`.
- The build context stage creates a `context-component` ledger entry from kept context components and emits it with context build telemetry.

### Compatibility

- Minor bump because runtime-kernel context builder and telemetry contracts expose new optional context component accounting fields.

## [0.20.0] - 2026-06-20 (unpublished milestone; included in 0.21.0)

### Added

- Context trace now records build-time `ContextTokenComponent[]` for final message states when token breakdown tracing is enabled.
- Added context token component derivation for system, user, assistant, tool, fence, context injection, and history summary messages.
- Tool components with execution-time observation truncation metadata now expose build-time `originalTokensEstimate` and `droppedTokensEstimate`.

### Compatibility

- Minor bump because `@linnlabs/linnkit/context-manager` context traces expose new token component breakdown data.

## [0.19.0] - 2026-06-20 (unpublished milestone; included in 0.21.0)

### Added

- `ContextTokenComponent` can now carry execution-time tool observation truncation estimates: `truncatedAtExecution`, `originalTokensEstimate`, and `droppedTokensEstimate`.

### Compatibility

- Minor bump because `@linnlabs/linnkit/contracts` exposes new optional context component accounting fields.

## [0.18.0] - 2026-06-20 (unpublished milestone; included in 0.21.0)

### Added

- Added `ObservationTruncationMeta` in `@linnlabs/linnkit/contracts` for execution-time tool observation truncation character metrics.
- `ObservationPreviewResult` can now return optional `originalChars`, `previewChars`, `originalLines`, and `previewLines` when a host truncates and stores a tool observation.
- `ToolNode` writes execution-time observation truncation metrics to `tool_output.metadata.observationTruncation`; token estimation remains deferred to context build.

### Compatibility

- Minor bump because `@linnlabs/linnkit/contracts` and runtime-kernel tool ports expose new optional observation truncation metadata.

## [0.17.0] - 2026-06-19 (unpublished milestone; included in 0.21.0)

### Added

- Added `ContextBuildTokenEstimate` from `@linnlabs/linnkit/contracts` to expose build-time local and calibrated context token estimates.
- `GraphExecutorContextBuildOutput` can now carry `tokenEstimate`, and runtime-kernel emits a `context_build` telemetry event when it is present.
- Exported pure `addUsageTotals` and `addLedgerAggregate` helpers from `@linnlabs/linnkit/runtime-kernel` for host-side collectors.

### Changed

- `contextPolicy.tokenEstimation.calibration` now supports `minCoefficient`; the default lower bound is `1` to avoid under-budgeting from noisy samples.

### Compatibility

- Minor bump because `@linnlabs/linnkit/contracts`, `@linnlabs/linnkit/runtime-kernel`, and telemetry event types expose new public APIs.

## [0.16.0] - 2026-06-18 (unpublished milestone; included in 0.21.0)

### Added

- Added the optional `TokenCounterPort` from `@linnlabs/linnkit/ports` for route-aware preflight token counts.
- `contextPolicy.tokenEstimation.remoteCount` can now opt into remote preflight counting during context build.
- `AgentMessageOrchestrator` accepts a host-supplied `tokenCounter` and `resolveTokenRoute` hook without changing default behavior.
- `ContextTrace` records whether remote count was enabled, attempted, applied, and which route was used.

### Changed

- Remote count is only attempted when the policy is enabled, a counter is injected, and the current `TokenRoute` explicitly declares `supportsRemoteTokenCount`.
- `mergeContextPolicy` now merges nested token estimation calibration and remote count policies field-by-field.

### Compatibility

- Minor bump because `@linnlabs/linnkit/ports` and `@linnlabs/linnkit/context-manager` expose new public token counting APIs.

## [0.15.0] - 2026-06-18 (unpublished milestone; included in 0.21.0)

### Added

- Added opt-in token usage calibration contracts from `@linnlabs/linnkit/contracts` for route-scoped actual-usage samples and auditable calibration traces.
- `AgentMessageOrchestrator` can now receive route-scoped calibration samples for context budgeting, while default behavior remains unchanged.
- `ContextTrace` now records token calibration status, coefficient, sample count, and sample ledger entry IDs when trace is enabled.

### Changed

- Context token estimates only apply calibration when `contextPolicy.tokenEstimation.calibration.enabled` is true and enough same-route actual samples are available.

### Compatibility

- Minor bump because `@linnlabs/linnkit/contracts` and `@linnlabs/linnkit/context-manager` expose new public token calibration APIs.

## [0.14.0] - 2026-06-18 (unpublished milestone; included in 0.21.0)

### Changed

- `RunCost` now uses `tokenUsage` as the canonical run-level token aggregate and no longer exposes the ambiguous single-call `canonicalUsage` field.
- Legacy `RunCost.tokensInput` and `RunCost.tokensOutput` remain for compatibility and should be read as projections from the run-level token aggregate.

### Compatibility

- Minor bump because `@linnlabs/linnkit/runtime-kernel` changes the public `RunCost` shape by removing the ambiguous `canonicalUsage` field.

## [0.13.0] - 2026-06-18 (unpublished milestone; included in 0.21.0)

### Added

- Added `TokenPricing`, `CostBreakdown`, and `TokenCostComponent` contracts for host-supplied effective per-million token prices.
- Added pure `computeCost(usage, pricing)` from `@linnlabs/linnkit/runtime-kernel` for input/output/reasoning/cache cost breakdowns.

### Changed

- `computeCost` reports `status: 'unknown'` when a required price is missing instead of treating missing prices as zero.

### Compatibility

- Minor bump because `@linnlabs/linnkit/contracts` and `@linnlabs/linnkit/runtime-kernel` expose new public cost accounting APIs.

## [0.12.0] - 2026-06-18 (unpublished milestone; included in 0.21.0)

### Added

- Added token ledger contracts from `@linnlabs/linnkit/contracts`: `TokenLedgerEntry`, `LlmUsageTokenLedgerEntry`, `ContextComponentTokenLedgerEntry`, `ContextTokenComponent`, `TokenUsageTotals`, `TokenLedgerAggregate`, and `RunTokenUsageAggregate`.
- Added `tokenAccounting` helpers from `@linnlabs/linnkit/runtime-kernel` for pure canonical usage aggregation, ledger entry creation, and parent/child run token aggregation without double counting.
- `llm_call` telemetry and `RunCost` can now carry optional token ledger references/aggregates while preserving the existing prompt/completion fields.

### Changed

- `ContextTrace` now has optional token ledger sidecars for component breakdowns without depending on runtime-kernel internals.

### Compatibility

- Minor bump because `@linnlabs/linnkit/contracts` and `@linnlabs/linnkit/runtime-kernel` expose new public token accounting APIs.

## [0.11.0] - 2026-06-18 (unpublished milestone; included in 0.21.0)

### Added

- Added token usage contracts from `@linnlabs/linnkit/contracts`: `CanonicalLlmUsage`, `TokenRoute`, `TokenRouteCapabilities`, `TokenCountSource`, and `TokenCountConfidence`.
- `llm_call` telemetry now carries canonical usage alongside the legacy prompt/completion token shape when provider usage can be normalized.
- `AgentAiEngine` responses can now return `canonicalUsage`, and `@linnlabs/linnkit/ports` exposes the optional `UsageNormalizer` type for hosts that centralize usage mapping.

### Changed

- Local LLM telemetry estimates now use the injected `TokenizerPort` instead of calling `TokenCalculator` directly.
- Legacy `NormalizedLlmUsage` no longer fabricates prompt/completion tokens from a total-only `usage.tokens` payload; unknown input/output stays unknown and falls back to local estimates.
- OpenAI-compatible default usage normalization now splits cached input tokens out of `prompt_tokens` and preserves `completion_tokens_details.reasoning_tokens` when reported.

### Compatibility

- Minor bump because `@linnlabs/linnkit/contracts` exposes new public runtime schemas and the `AgentAiEngine` port accepts canonical usage metadata.

## [0.10.0] - 2026-06-15

### Changed

- `GraphExecutor` / `Checkpointer` now name engine-state snapshot keys as `checkpointKey`, and graph telemetry reads the runtime `conversationId` from graph local state instead of treating the checkpoint key as a host conversation.
- Synchronous child runs can now receive an explicit host `conversationId` while still using an internal checkpoint key for GraphExecutor state isolation. This keeps RuntimeEvent / Audit / Telemetry scope aligned with the child run registered by the host and prevents EventStore-backed audit writes from mixing a child `runId` with an internal conversation key.
- Detached runs now execute against the `AgentSpec`, request, and metadata snapshots captured during `spawnDetached()` registration, so later caller-side object mutations cannot change the background run context.

### Compatibility

- Minor bump because `Checkpointer` / `CheckpointMeta` host adapter contracts now use `checkpointKey` for graph persistence identity. Host adapters that previously treated the graph checkpoint key as a user conversation id should pass host `conversationId` explicitly and reserve `checkpointKey` for engine snapshots.

---

## [0.9.0] - 2026-05-22

### Added

- `appendStreamingProviderReasoningDetails` / `compactProviderReasoningDetails` / `compactReasoningDetailsInValue` in `@linnlabs/linnkit/runtime-kernel` — provider-agnostic helpers for merging adjacent streaming `reasoning_content` fragments.

### Fixed

- Streaming `reasoning_details` now merges adjacent pure text reasoning fragments before returning the final LLM result and before emitting provider sidecar updates, preventing audit records from storing token-by-token reasoning fragments.
- `ToolNode` now drains every pending `assistant.tool_calls` item in the current batch before returning to the LLM, even when an earlier tool call fails. This preserves the protocol invariant that each tool call receives a corresponding tool output and avoids incomplete tool-call groups being dropped by downstream context assembly.
- Tool protocol fuse handling now waits until the current batch has been fully consumed before throwing, so one repeated protocol error cannot strand later tool calls in the same assistant message.

### Compatibility

- Minor bump because `@linnlabs/linnkit/runtime-kernel` has new public exports and ToolNode batch execution behavior is stricter.

---

## [0.8.0] - 2026-05-13

### Added

- `TokenizerPort` interface in `@linnlabs/linnkit/ports` — host-injectable token estimation contract
- `DefaultTokenizerPort` + `createDefaultTokenizerPort(config)` in `@linnlabs/linnkit/runtime-kernel` — wraps the existing `TokenCalculator` (tiktoken + char-ratio fallback) behind the new interface
- `ContextManagerBaseOptions.tokenizer` / `tokenizerModelId` on `AgentContextManager`, `ChatContextManager`, `AgentMessageOrchestrator`, `ChatMessageOrchestrator` — inject once at assembly time, drives all budget decisions
- `updateTokenizerModelId(modelId)` on `ContextManagerBase` — required when reusing one context manager across multiple models
- `createMockTokenizerPort()` in `@linnlabs/linnkit/testkit` — fixed-token-per-message mock for deterministic budget / trimming tests
- `C12_HOST_TOKENIZER_DRIVES_BUDGET` strict invariant in testkit `context-harness` — proves injected tokenizer actually drives `message-decision.tokens` and `trace.finalTokens`

### Compatibility

- Non-breaking. Hosts not injecting `tokenizer` continue using `TokenCalculator` with 0.7.x behavior unchanged.
- `contextPolicy.tokenEstimation` (encoding / avgCharsPerToken / toolCallOverhead) continues to configure the default tokenizer when no custom tokenizer is injected.

---

## [0.7.0] - 2026-05-12 (pre-npmjs milestone; superseded by 0.8.0)

### Added

- `defineAgent` / `runAgent` / `defineConfig` quickstart helpers
- `@linnlabs/linnkit/quickstart` public sub-entrypoint
- CLI v0: `linnkit init` / `linnkit run` / `linnkit doctor`
- `README.zh-CN.md` Chinese documentation

### Compatibility

- Non-breaking. All 0.6.x public APIs remain unchanged.

---

## [0.6.0] - 2026-05-11 (pre-npmjs milestone; superseded by 0.8.0)

### Added

- 12-group `AgentSpec.contextPolicy`: `budget` / `toolHistory` / `toolOutput` / `providerReplay` / `summarization` / `mustKeep` / `workingMemory` / `checkpoint` / `reasoningRetention` / `tokenEstimation` / `systemReminder` / `contextTrace`
- `defineContextPolicy()` helper — merges defaults and validates group combination constraints
- `ContextTrace` machine-readable sidecar of every context build decision
- `SystemReminder` registry + trigger/template extension points
- `ContextCheckpointTool` / `createContextCheckpointTool()` — host-neutral active checkpoint tool
- 11 additional strict invariants in testkit `context-harness` (total: 26 — 15 run + 11 contextPolicy + C12 tokenizer added in 0.8.0)
- `docs/integration/` restructured: 18 topic-specific guides each with Front Matter

### Compatibility

- Non-breaking. Hosts using the pre-0.6.0 flat `contextPolicy` shape are auto-migrated via `defineContextPolicy()`.

---

## [0.5.0] - 2026-05-10 (pre-npmjs milestone; superseded by 0.8.0)

### Added

- `AgentSpec` — first-class serializable agent blueprint (id / version / capabilities / tools / contextPolicy / modelHints / audit / metadata)
  - Note: `modelHints` was removed from the current contract on 2026-06-22 because it was never consumed by runtime model routing.
- `RunSupervisor` + `RunHandle` v2: `cancel` / `observe` / `cost` / `spawnDetached` / `waitForTerminal` / `drain` / `recoverOnBoot`
- `invokeChildRun` — synchronous child run with cost roll-up to parent
- `AuditEnvelope` + `AuditPort` — structured logging for non-deterministic decisions
- Tool history compression: `per-pair` / `per-run` / `none` strategies + `overflowStrategy`
- testkit with 15 strict run invariants
- Documentation reorganized: 17 topic-specific guides under `docs/integration/`

### Compatibility

- First stable public API surface. Sub-entrypoints locked.
