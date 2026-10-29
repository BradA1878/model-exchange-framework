/**
 * Copyright 2024 Brad Anderson
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 *
 * @author Brad Anderson <BradA1878@pm.me>
 * @repository https://github.com/BradA1878/model-exchange-framework
 * @documentation https://mxf-dev.github.io/mxf/
 */

/**
 * Model agent lifecycle and execution loop. Task and message admission share
 * provider, tool, prompt, and memory services while retaining separate turn
 * ownership so cancellation cannot advance a replacement session.
 */

import { v4 as uuidv4 } from 'uuid';
import { MxfClient } from "./MxfClient.js";
import type { SimpleTaskRequest } from '@mxf-dev/core/interfaces/TaskInterfaces';
import { Logger } from '@mxf-dev/core/utils/Logger';
import { MxfStructuredPromptBuilder } from './services/MxfStructuredPromptBuilder.js';
import { createStrictValidator } from '@mxf-dev/core/utils/validation';
import { ConversationMessage } from '@mxf-dev/core/interfaces/ConversationMessage';
import { AgentConfig } from '@mxf-dev/core/interfaces/AgentInterfaces';
import { validateAgentExecutionConfig } from '@mxf-dev/core/config/AgentExecutionConfig';
import { MessageActivationQueue, type MessageActivation } from './services/MessageActivationQueue.js';

// Import the extracted services
import { MxfEventHandlerService, EventHandlerCallbacks } from './services/MxfEventHandlerService.js';
import { MxfSystemPromptManager, PromptManagerCallbacks } from './managers/MxfSystemPromptManager.js';
import {
    MxfMemoryManager,
    MemoryManagerConfig,
    ConversationMessageInput
} from './managers/MxfMemoryManager.js';
import { MxfTaskExecutionManager, TaskExecutionCallbacks } from './managers/MxfTaskExecutionManager.js';
import { MxfMcpClientManager } from './managers/MxfMcpClientManager.js';
import { MxfContextBuilder } from './services/MxfContextBuilder.js';
import { TaskHelper } from './services/internal/TaskHelper.js';
import { ToolCallFailedError } from './handlers/McpToolHandlers.js';
import { MxfMessageAggregator } from '@mxf-dev/core/services/MxfMessageAggregator';
import { ReasoningToolParser } from '@mxf-dev/core/services/ReasoningToolParser';

// Import helpers (keeping these for utilities)
import { 
    ToolHelpers, 
    ToolExecutionHelpers, 
    ConversationHelpers, 
    TaskHelpers,
    AgentContext as LegacyAgentContext  // Renamed to avoid conflict with new AgentContext
} from './MxfAgentHelpers.js';

// Import new AgentContext interface
import { AgentContext } from '@mxf-dev/core/interfaces/AgentContext';
import { IntentFormulationHelper } from './helpers/IntentFormulationHelper.js';

// Import types
import {
    IMcpClient,
    McpMessage,
    McpRole,
    McpContentType,
    McpToolUseContent,
    McpToolResultContent,
    McpTextContent,
    McpTool,
    McpApiResponse,
    McpStreamChunk,
    McpRequestOptions
} from '@mxf-dev/core/protocols/mcp/IMcpClient';
import { McpToolDefinition } from '@mxf-dev/core/protocols/mcp/McpServerTypes';

import { 
    Observation, 
    Reasoning, 
    PlanAction,
    ActionStatus,
    Plan
} from '@mxf-dev/core/types/ControlLoopTypes';
import { EventBus } from '@mxf-dev/core/events/EventBus';
import { Events, ControlLoopEvents, AgentEvents } from '@mxf-dev/core/events/EventNames';
import {
    BaseEventPayload,
    ControlLoopEventPayload,
    ControlLoopSpecificData,
    createBaseEventPayload,
    createControlLoopEventPayload,
    createLlmReasoningEventPayload,
    createLlmReasoningToolsSynthesizedEventPayload,
    createLlmUsageEventPayload,
    createLlmStreamChunkEventPayload,
    createLlmRequestEventPayload,
    createAgentIterationLimitEventPayload,
    EventCorrelation,
    LlmReasoningEventData,
    LlmReasoningToolsSynthesizedEventData,
    LlmStreamChunkEventData
} from '@mxf-dev/core/schemas/EventPayloadSchema';
import { reflectionService } from '@mxf-dev/core/services/ReflectionService';
import { Subscription } from 'rxjs';
import { UserInputEvents } from '@mxf-dev/core/events/event-definitions/UserInputEvents';
import { ReactiveCompactionService } from './services/ReactiveCompactionService.js';
import { loadPromptCompactionConfig } from '@mxf-dev/core/config/PromptCompactionConfig';

/**
 * An error's message cut to its first line, for a log line. A rejected tool
 * input's message is hundreds of lines (the tool's schema and the input as
 * received); its first line names the tool and the first errors.
 */
const firstLineOf = (error: unknown): string => {
    const message = error instanceof Error ? error.message : String(error);
    const lines = message.split('\n');
    return lines.length === 1 ? message : `${lines[0]} (+${lines.length - 1} lines)`;
};

// Define a minimal ControlLoopStateEnum if needed
export enum ControlLoopStateEnum {
    IDLE = 'idle',
    INITIALIZING = 'initializing',
    READY = 'ready',
    RUNNING = 'running',
    STOPPED = 'stopped',
    ERROR = 'error'
}

/**
 * MxfAgent - Clean service-based architecture
 */
export class MxfAgent extends MxfClient {
    // Core components
    private modelLogger: Logger;
    private modelValidator = createStrictValidator('ModelAgent');
    private modelConfig: AgentConfig;
    
    // Service instances - each handles a specific responsibility
    private eventHandlerService!: MxfEventHandlerService;
    private systemPromptManager!: MxfSystemPromptManager;
    private memoryManager!: MxfMemoryManager;
    private taskExecutionManager!: MxfTaskExecutionManager;
    private mcpClientManager!: MxfMcpClientManager;
    private contextBuilder!: MxfContextBuilder;  // Context-based approach (production architecture)
    private messageAggregator?: MxfMessageAggregator;
    private reasoningToolParser?: ReasoningToolParser;
    private messageActivations!: MessageActivationQueue;
    /** A transport reconnect retains this session's history and admitted turns. */
    private agentSessionInitialized = false;
    
    // Current state tracking (minimal)
    /** The task manager is the sole owner of accepted task identity. */
    private get currentTask(): SimpleTaskRequest | null {
        return this.taskExecutionManager?.getCurrentTask() ?? null;
    }
    private disableToolGatekeeping: boolean = false;
    private activeControlLoopId: string | null = null;
    private taskCompleted: boolean = false; // Prevent further LLM calls after task completion
    private isGenerating: boolean = false; // Concurrency guard — prevents concurrent generateResponse calls
    /** Includes message-triggered turns that outlive the original assigned-task call. */
    private responseDrain: Promise<void> | null = null;
    /** Messages may join a task only after its prepared first response has entered. */
    private firstResponseGeneration = -1;
    /**
     * Set for the rest of the session once disconnect() begins. A turn that is
     * still finishing then ends quietly instead of reporting a failure nothing
     * can send; a socket that merely dropped (auto-reconnect follows) stays loud.
     */
    private disconnecting: boolean = false;

    /**
     * Subscriptions created by performAgentInitialization(). That method runs on every
     * connect(), so without tracking these they doubled on every reconnect — the
     * LLM_REASONING listener in particular stored each reasoning entry N times.
     * Guarded + torn down in disconnect().
     */
    private agentSubscriptions: Subscription[] = [];
    private agentListenersSetup: boolean = false;

    // User input pause gate — blocks the work loop when another agent has a pending user_input request.
    // The requesting agent's own loop is already blocked inside tool execution.
    private userInputPausePromise: Promise<void> | null = null;
    private userInputPauseResolve: (() => void) | null = null;
    private activeUserInputRequestIds: Set<string> = new Set();
    private userInputPauseSubscriptions: Subscription[] = [];

    // Circuit breaker pattern for detecting stuck behavior
    private recentToolCalls: Array<{toolName: string, timestamp: number, iteration: number, paramsHash: string}> = [];
    private stuckLoopDetections: number = 0;
    private readonly CIRCUIT_BREAKER_WINDOW_MS = 30000; // 30 seconds (increased from 10s to catch slower loops)
    private readonly MAX_SAME_TOOL_CALLS = 3; // Max runs of one call (same tool, same params) in the window
    private readonly MAX_CONSECUTIVE_SAME_TOOL = 3; // Max consecutive runs of one call (same tool, same params)
    private readonly MAX_CONSECUTIVE_SAME_TOOL_WITH_DIFFERENT_PARAMS = 15; // Allow more if params are different (e.g., multiple API calls, creating multiple tasks)

    // Default MXF tools that legitimately need multiple consecutive calls (exempt from strict loop detection)
    private readonly DEFAULT_EXEMPT_TOOLS = [
        'web_navigate',      // Fetching from multiple URLs
        'web_search',        // Multiple search queries
        'task_create',       // Creating multiple tasks
        'messaging_send',    // Sending to multiple agents
        'read_file',         // Reading multiple files
        'filesystem_read',   // Reading multiple files
        // ORPAR control loop tools - legitimately called multiple times per cognitive cycle
        'orpar_status',      // Called to check phase status
        'orpar_observe',     // Called during observe phase
        'orpar_reason',      // Called during reason phase
        'orpar_plan',        // Called during plan phase
        'orpar_act',         // Called during act phase
        'orpar_reflect'      // Called during reflect phase
    ];
    // Combined list of exempt tools (default + injected via config)
    private circuitBreakerExemptTools: string[] = [];
    private lastToolName: string | null = null;
    private consecutiveSameToolCount: number = 0;
    private lastToolParamsHash: string | null = null;
    private consecutiveSameParamsCount: number = 0;
    
    // In-memory reasoning storage for conversation prompts
    private recentReasoning: Array<{
        content: string;
        timestamp: number;
        truncated?: boolean;
    }> = [];
    private readonly MAX_REASONING_ENTRIES = 5; // Keep last 5 reasoning entries
    
    /**
     * Create a new MxfAgent instance with service-based architecture
     */
    constructor(config: AgentConfig) {
        validateAgentExecutionConfig(config);
        // Initialize base client
        super(config);
        
        // Validate model-specific requirements
        this.modelValidator.assertIsNonEmptyString(config.llmProvider, 'llmProvider is required for MxfAgent');
        if (config.memoryMode !== undefined && config.memoryMode !== 'persistent' && config.memoryMode !== 'session') {
            throw new Error('memoryMode must be persistent or session');
        }
        
        // Store configuration with defaults
        this.modelConfig = {
            ...config,
            temperature: config.temperature ?? 0.7,
            maxTokens: config.maxTokens ?? 8000,
            maxHistory: config.maxHistory ?? 500, // Increased from 50 to support tool-heavy workflows
            maxObservations: config.maxObservations ?? 10,
            cycleInterval: config.cycleInterval ?? 30000,
            enableTooling: config.enableTooling ?? true
        };
        
        // Initialize circuit breaker exempt tools (combine defaults with any injected from config)
        this.circuitBreakerExemptTools = [
            ...this.DEFAULT_EXEMPT_TOOLS,
            ...(config.circuitBreakerExemptTools || [])
        ];
        
        // Initialize logger
        this.modelLogger = new Logger('debug', `MxfAgent:${this.agentId}`, 'client');
        
        // Initialize all service managers
        this.initializeServices();
    }

    /**
     * Initialize all service managers with their callbacks
     */
    private initializeServices(): void {
        // Initialize MCP Client Manager
        this.mcpClientManager = new MxfMcpClientManager(this.agentId, this.modelConfig);
        
        // Initialize Memory Manager
        const memoryConfig: MemoryManagerConfig = {
            agentId: this.agentId,
            channelId: this.channelId!,
            maxHistory: this.modelConfig.maxHistory!,
            maxObservations: this.modelConfig.maxObservations!,
            enablePersistence: true,
            memoryMode: this.modelConfig.memoryMode,
            maxMessageSize: this.modelConfig.maxMessageSize,
            backfillSearchIndexOnLoad: this.modelConfig.backfillSearchIndexOnLoad
        };
        this.memoryManager = new MxfMemoryManager(memoryConfig);
        this.messageActivations = new MessageActivationQueue(
            message => this.memoryManager.addConversationMessage(message),
            async activation => {
                // A reconnect may admit a message while the old provider call
                // still drains. Keep the new turn reserved until that owner exits.
                if (this.responseDrain) await this.responseDrain;
                if (!this.messageActivations.isCurrent(activation)) return;
                // Each activation is its own turn, bounded by maxIterations, so it
                // starts with a fresh circuit breaker the way a new task does. Only a
                // task used to reset it, so a call an agent makes once per activation
                // was refused from the third activation on, however far apart.
                this.resetCircuitBreaker();
                await this.generateResponse(undefined, undefined, undefined, activation);
            },
            (error, activation) => {
                const message = error instanceof Error ? error.message : String(error);
                this.modelLogger.error(`Message activation failed: ${message}`);
                EventBus.client.emitOn(this.agentId, Events.Agent.ERROR, createBaseEventPayload(
                    Events.Agent.ERROR, this.agentId, this.config.channelId,
                    { message, phase: 'message_activation' }, { activationId: activation.activationId }
                ));
            }
        );
        
        // Initialize System Prompt Manager
        const promptCallbacks: PromptManagerCallbacks = {
            getConversationHistory: () => this.memoryManager.getConversationHistory(),
            updateConversationMessage: (index, message) => this.memoryManager.updateConversationMessage(index, message),
            getCachedTools: () => this.toolService?.getCachedTools() || []
        };
        this.systemPromptManager = new MxfSystemPromptManager(this.agentId, this.modelConfig, promptCallbacks);
        
        // Initialize Context Builder (production architecture)
        this.contextBuilder = new MxfContextBuilder(this.agentId);

        // Initialize Message Aggregator if enabled in config
        if (this.modelConfig.useMessageAggregate === true) {
            this.messageAggregator = new MxfMessageAggregator(
                this.agentId,
                (fromAgents: string[], aggregatedContent: string): void => {
                    void this.handleAggregatedMessage(fromAgents, aggregatedContent)
                        .catch((error: unknown) => {
                            const message = error instanceof Error ? error.message : String(error);
                            this.modelLogger.error(`Aggregated message persistence failed: ${message}`);
                            EventBus.client.emitOn(
                                this.agentId,
                                AgentEvents.ERROR,
                                createBaseEventPayload(
                                    AgentEvents.ERROR,
                                    this.agentId,
                                    this.config.channelId,
                                    { message, phase: 'aggregated_message_persistence' }
                                )
                            );
                        });
                },
                this.modelLogger
            );
        }
        
        // Initialize ReasoningToolParser if reasoning is enabled
        if (this.modelConfig.reasoning?.enabled === true) {
            this.reasoningToolParser = ReasoningToolParser.getInstance();
        }
        
        // Initialize Task Execution Manager
        const taskCallbacks: TaskExecutionCallbacks = {
            generateResponse: (prompt, tools, taskPrompt) => this.generateResponse(prompt || undefined, tools, taskPrompt),
            getCachedTools: () => this.toolService?.getCachedTools() || [],
            onTaskStarted: (task) => {
                // Reset completion flag, circuit breaker, and action history when new task starts
                if (task) {
                    this.taskCompleted = false;
                    this.resetCircuitBreaker();
                    // Clear action history so agent doesn't see old actions from previous turns
                    this.contextBuilder?.actionHistoryService?.clearHistory(this.agentId);
                    this.modelLogger.debug('🔄 TASK FLAG: Reset completion flag for new task');
                }
            },
            updateSystemPromptForTask: (task) => this.prepareAssignedTask(task),
            isToolGatekeepingDisabled: () => this.disableToolGatekeeping,
            getAllowedTools: () => this.modelConfig.allowedTools
        };
        this.taskExecutionManager = new MxfTaskExecutionManager(this.agentId, taskCallbacks);
        // Assignment admission follows the same owner used by cancellation and reconnect cleanup.
        this.taskHandlers?.setActiveTaskIdProvider(() => this.taskExecutionManager.getCurrentTask()?.taskId ?? null);

        // Initialize Event Handler Service
        const eventHandlerCallbacks: EventHandlerCallbacks = {
            addConversationMessage: (msg) => this.memoryManager.addConversationMessage(msg),
            acceptMessage: (trigger, message) => this.messageActivations.accept(trigger, message),
            provideImmediateToolFeedback: (fromAgent, tool, data, type) => this.provideImmediateToolFeedback(fromAgent, tool, data, type),
            generateResponse: (prompt, tools) => this.generateResponse(prompt, tools, undefined),
            getContextualTools: (history, tools) => this.getContextualTools(history, tools),
            getConversationHistory: () => this.memoryManager.getConversationHistory(),
            getAvailableTools: () => this.toolService?.getCachedTools() || [],
            getCurrentTask: () => this.currentTask,
            isToolGatekeepingDisabled: () => this.disableToolGatekeeping,
            hasActiveTask: () => this.taskExecutionManager.hasActiveTask(),
            getAgentCapabilities: () => this.config.capabilities || [],
            tryAggregateMessage: (fromAgent, content) => this.tryAggregateMessage(fromAgent, content)
        };
        this.eventHandlerService = new MxfEventHandlerService(this.agentId, eventHandlerCallbacks, this.modelConfig);
    }

    /**
     * Perform agent-specific initialization after connection
     */
    protected async performAgentInitialization(): Promise<void> {
        // The base client restores socket registration and tools on a transport
        // reconnect. Reinitializing local state here would discard pending turns
        // and invent missing results for a tool that is still about to run.
        if (this.agentSessionInitialized && !this.disconnecting) return;
        // This runs on every connect(); a disconnect from the previous session ends here.
        this.disconnecting = false;
        this.messageActivations.resume();

        // Initialize MCP client
        await this.mcpClientManager.initializeMcpClient();
        
        // Initialize memory
        await this.memoryManager.initialize();
        if (this.modelConfig.promptMode === 'bare') await this.recordInterruptedToolResults();
        
        // Reconnect updates the existing system message; appending one on every
        // connection would crowd task context out of the bounded local history.
        const minimalPrompt = this.systemPromptManager.generateMinimalPrompt();
        const history = this.memoryManager.getConversationHistory();
        const systemIndex = history.findIndex(message => message.role === 'system');
        if (systemIndex >= 0) {
            await this.memoryManager.updateConversationMessage(systemIndex, {
                ...history[systemIndex], content: minimalPrompt
            });
        } else {
            await this.memoryManager.addConversationMessage({ role: 'system', content: minimalPrompt });
        }

        // Initialize event handlers
        this.eventHandlerService.initializeEventHandlers();

        // Agent-level EventBus listeners. Guarded because performAgentInitialization()
        // runs on every connect(): without the guard these doubled on each reconnect.
        if (!this.agentListenersSetup) {
            this.agentListenersSetup = true;

            // Pause this agent's work loop when another agent requests user input
            this.setupUserInputPauseGate();

            // Store LLM reasoning for use in later prompts
            this.agentSubscriptions.push(
                EventBus.client.on(AgentEvents.LLM_REASONING, (payload) => {
                    if (payload.agentId === this.agentId) {
                        this.storeReasoningInMemory(payload.data);
                    }
                })
            );
        }

        // Set up task request handler with ORPAR integration
        // The server broadcasts a task's outcome to the channel. Once the task
        // this agent was assigned is over, the agent is idle until the next
        // assignment — the same state task_complete leaves it in. Before this,
        // a finished task stayed active and every later message re-entered
        // its loop.
        this.setTaskEndedHandler((taskId, outcome) => {
            const currentTaskId = this.currentTask?.taskId;
            if (currentTaskId !== taskId) {
                return;
            }
            this.taskCompleted = true;
            this.taskExecutionManager.clearCurrentTask(outcome);
        });

        this.setTaskRequestHandler(async taskRequest => {
            // Message activation has one admission source. Task notifications
            // remain data; disableTaskHandling also skips automatic task handling.
            if (this.modelConfig.activation === 'message') {
                return {
                    taskId: taskRequest.taskId,
                    toAgentId: taskRequest.fromAgentId,
                    content: 'This agent activates only on incoming messages; this assignment did not start a turn.'
                };
            }
            return this.taskExecutionManager.executeTask(taskRequest);
        });

        // Reload the tool list before building the system prompt. The list the
        // server serves can change during memory initialization: it hides
        // memory_search_* until this agent's memory-load backfill has settled,
        // and the load above just reported that. The list MxfClient fetched
        // before memory was loaded is therefore not the one to build the prompt
        // from. (The server used to push a refreshed list itself; that push was
        // dropped when tool discovery became credential-scoped, so the client
        // asks again.) A reload the server does not answer is logged and the
        // agent keeps the list it has — the same policy as the load at connect.
        if (this.toolService) {
            await this.toolService.reloadTools();
        } else {
            this.modelLogger.error('CRITICAL: toolService not available during initialization');
        }

        // Load complete system prompt with tools
        await this.systemPromptManager.loadCompleteSystemPrompt();
        this.agentSessionInitialized = true;
    }

    /** Close incomplete tool pairs recovered from a previous session with a factual record. */
    private async recordInterruptedToolResults(): Promise<void> {
        const history = this.memoryManager.getConversationHistory();
        const recorded = new Set(history.filter(message => message.role === 'tool')
            .map(message => message.metadata?.tool_call_id));
        for (const message of history) {
            for (const call of message.tool_calls ?? []) {
                if (recorded.has(call.id)) continue;
                // The previous session ended without recording a result. This
                // says nothing about whether its external side effects finished.
                await this.memoryManager.addConversationMessage({
                    role: 'tool',
                    content: `No result was recorded for ${call.function.name} before this session started.`,
                    metadata: {
                        tool_call_id: call.id, toolName: call.function.name,
                        contextLayer: 'tool-result', isToolResult: true, error: true, interrupted: true
                    }
                });
                recorded.add(call.id);
            }
        }
    }

    /** Prepare one admitted task before any generation starts. */
    private async prepareAssignedTask(taskRequest: SimpleTaskRequest): Promise<void> {
        if (this.disconnecting) return;
        const generation = this.taskExecutionManager.getExecutionGeneration();
        const isActive = (): boolean => !this.disconnecting &&
            generation === this.taskExecutionManager.getExecutionGeneration() && this.currentTask !== null;
        try {
            // A contributor can resume from a message after its assigned loop returns.
            // Drain that response too before preparing another task on this instance.
            if (this.responseDrain) await this.responseDrain;
            if (!isActive()) return;
            const description = taskRequest.description || taskRequest.content || '';
            if (description && this.modelConfig.promptMode !== 'bare') {
                await this.memoryManager.addConversationMessage({
                    role: 'user',
                    content: `## Current Task\n${description}`,
                    metadata: { contextLayer: 'task' }
                });
            }
            if (!isActive()) return;
            await this.systemPromptManager.updatePromptForTask({ ...taskRequest, id: taskRequest.taskId });
            if (!isActive()) return;
            // Check if channel has systemLlmEnabled for ORPAR orchestration
            const channelConfig = this.mxfService.getChannelConfig();
            const systemLlmEnabled = channelConfig?.systemLlmEnabled ?? false;

            if (systemLlmEnabled && this.controlLoopHandlers) {
                try {
                    // Initialize ControlLoop if not already active
                    let loopId = this.controlLoopHandlers.getActiveControlLoopId();
                    if (!loopId) {
                        loopId = await this.controlLoopHandlers.initializeControlLoop({
                            agentId: this.agentId,
                            channelId: this.config.channelId
                        });
                        if (!isActive()) return;
                        this.modelLogger.info(`[ORPAR] Initialized ControlLoop: ${loopId}`);

                        // Start the control loop so it processes observations through full ORPAR cycle
                        await this.controlLoopHandlers.startControlLoop(loopId);
                        if (!isActive()) return;
                        this.modelLogger.info(`[ORPAR] Started ControlLoop: ${loopId}`);
                    }

                    // Submit task as observation to trigger ORPAR cycle
                    if (loopId) {
                        const observation = {
                            type: 'task_assigned',
                            content: `Task assigned: ${taskRequest.title || taskRequest.content}`,
                            taskId: taskRequest.taskId,
                            description: taskRequest.description || taskRequest.content,
                            timestamp: Date.now()
                        };
                        await this.controlLoopHandlers.submitObservation(loopId, observation);
                        this.modelLogger.info(`[ORPAR] Submitted task observation to ControlLoop`);
                    }
                } catch (error) {
                    this.modelLogger.warn(`[ORPAR] Failed to initialize/submit observation: ${error}`);
                    // Continue with task execution even if ORPAR setup fails
                }
            }

        } catch (error) {
            if (this.disconnecting || generation !== this.taskExecutionManager.getExecutionGeneration()) return;
            const message = error instanceof Error ? error.message : String(error);
            this.modelLogger.error(`Task preparation failed: ${message}`);
            EventBus.client.emitOn(this.agentId, AgentEvents.ERROR, createBaseEventPayload(
                AgentEvents.ERROR, this.agentId, this.config.channelId,
                { message: `Task preparation failed: ${message}`, phase: 'task_preparation', taskId: taskRequest.taskId }
            ));
            throw error;
        }
    }

    /**
     * Set up subscriptions that pause this agent's work loop when another agent
     * in the same channel requests user input, and resume when the request is
     * resolved (responded, cancelled, or timed out).
     */
    private setupUserInputPauseGate(): void {
        // Pause when a user_input request arrives from a different agent in the same channel
        const requestSub = EventBus.client.on(UserInputEvents.REQUEST, (payload: any) => {
            const data = payload.data || payload;
            const requestAgentId = data.agentId || payload.agentId;
            const requestChannelId = data.channelId || payload.channelId;
            const requestId = data.requestId;

            // Only pause for requests from OTHER agents on the SAME channel
            if (!requestId || requestAgentId === this.agentId || requestChannelId !== this.channelId) {
                return;
            }

            this.activeUserInputRequestIds.add(requestId);
            this.modelLogger.debug(`[UserInputPause] Pausing for user input request ${requestId} from agent ${requestAgentId}`);

            // Create a new pause promise if one isn't already active
            if (!this.userInputPausePromise) {
                this.userInputPausePromise = new Promise<void>((resolve) => {
                    this.userInputPauseResolve = resolve;
                });
            }
        });

        // Resume handler — shared for response, cancelled, and timeout events
        const createResumeSub = (eventName: string) => {
            return EventBus.client.on(eventName, (payload: any) => {
                const data = payload.data || payload;
                const requestId = data.requestId;

                if (!requestId || !this.activeUserInputRequestIds.has(requestId)) {
                    return;
                }

                this.activeUserInputRequestIds.delete(requestId);
                this.modelLogger.debug(`[UserInputPause] User input request ${requestId} resolved (${eventName}), ${this.activeUserInputRequestIds.size} remaining`);

                // Only resolve the pause promise when ALL pending requests are cleared
                if (this.activeUserInputRequestIds.size === 0 && this.userInputPauseResolve) {
                    this.userInputPauseResolve();
                    this.userInputPausePromise = null;
                    this.userInputPauseResolve = null;
                }
            });
        };

        const responseSub = createResumeSub(UserInputEvents.RESPONSE);
        const cancelledSub = createResumeSub(UserInputEvents.CANCELLED);
        const timeoutSub = createResumeSub(UserInputEvents.TIMEOUT);

        this.userInputPauseSubscriptions.push(requestSub, responseSub, cancelledSub, timeoutSub);
    }

    /**
     * Generate response using the MCP client with tool execution
     */
    private async generateResponse(
        userMessage?: string, tools?: McpTool[], taskPrompt?: string, messageActivation?: MessageActivation
    ): Promise<string> {
        if (this.disconnecting) return '';
        const messageDriven = messageActivation !== undefined;
        if (this.modelConfig.activation === 'message' && !messageDriven) return '';
        const bare = this.modelConfig.promptMode === 'bare';
        const activationId = messageActivation?.activationId ?? uuidv4();
        const generation = this.taskExecutionManager.getExecutionGeneration();
        // Incoming messages are already in history for the first assigned turn.
        // They must not start a model call while its task prompt is still preparing.
        if (!messageDriven && !taskPrompt && this.firstResponseGeneration !== generation) return '';
        // CRITICAL: Check if agent has completed its task
        // Only allow new responses if:
        // 1. Agent has not completed a task (taskCompleted = false), OR
        // 2. This is a new task assignment (taskPrompt provided)
        if (!messageDriven && this.taskCompleted && !taskPrompt) {
            return 'Task already completed - agent is idle';
        }

        // Concurrency guard: prevent multiple generateResponse calls from running simultaneously.
        // Events (agent messages, channel messages, system events) can trigger generateResponse
        // while a task-driven loop is already active, leading to duplicate tool calls.
        if (this.isGenerating) {
            this.modelLogger.debug('⏳ generateResponse already in progress — skipping concurrent invocation');
            return 'Response generation already in progress';
        }
        this.isGenerating = true;
        if (taskPrompt) this.firstResponseGeneration = generation;
        let releaseResponse!: () => void;
        const drain = new Promise<void>(resolve => { releaseResponse = resolve; });
        this.responseDrain = drain;
        const isCurrent = (): boolean => messageActivation
            ? this.messageActivations.isCurrent(messageActivation)
            : generation === this.taskExecutionManager.getExecutionGeneration();

        try {
        const maxIterations = this.modelConfig.maxIterations ?? 10;
        
        // Notify aggregator that agent is starting to process
        if (this.messageAggregator) {
            this.modelLogger.debug('🎯 Agent starting generateResponse - aggregator notified');
        }
        
        // Initialize conversation with user message if provided (but NOT task prompts)
        if (userMessage && userMessage.trim() && !taskPrompt) {
            await this.memoryManager.addConversationMessage({
                role: 'user',
                content: userMessage
            });
            if (!isCurrent()) return '';
        }

        // Execute synchronous tool loop
        let iteration = 0;
        let taskComplete = false;
        let endedWithoutTools = false;

        while (iteration < maxIterations && !taskComplete) {
            iteration++;

            // Check if task was canceled externally (e.g., disconnect() or cancelCurrentTask())
            // When currentTask is cleared, stop the loop regardless of whether taskPrompt was set.
            // Previously, the `&& !taskPrompt` guard prevented this check from firing during
            // task-based execution, causing the loop to continue after disconnect.
            if (!isCurrent() || (!messageDriven && !this.currentTask)) {
                this.modelLogger.debug('🛑 Task canceled externally - stopping LLM loop');
                break;
            }

            // Pause the work loop if another agent is waiting for user input
            if (this.userInputPausePromise) {
                this.modelLogger.debug('[UserInputPause] Work loop paused — waiting for user input');
                await this.userInputPausePromise;
                if (!isCurrent()) return '';
                this.modelLogger.debug('[UserInputPause] Work loop resumed');
                // Re-check task cancellation after waking up from pause
                if (!isCurrent() || (!messageDriven && !this.currentTask)) {
                    this.modelLogger.debug('Task canceled while paused for user input');
                    break;
                }
            }

            // CRITICAL FIX: When phase-gated (allowedTools set), get FRESH tools from server each iteration
            // The passed `tools` parameter may be pre-filtered for a different phase (e.g., OBSERVE)
            // When phase transitions to ACT, we need game tools that weren't in the original filtered set
            // Also: getCachedTools() only has internal MXF tools - external MCP server tools require a refresh
            let availableTools: any[];

            if (this.modelConfig.allowedTools !== undefined) {
                // Phase-gated mode: Force refresh tools from server to include external MCP server tools
                // This is critical because external tools (game_setSecret) aren't in the initial cache
                try {
                    availableTools = await this.toolService?.loadTools(undefined, true) || [];
                    if (!isCurrent()) return '';
                } catch (error) {
                    if (bare) throw error;
                    this.modelLogger.warn(`Failed to refresh tools, using cached: ${error}`);
                    availableTools = this.toolService?.getCachedTools() || [];
                }
                const originalCount = availableTools.length;
                availableTools = availableTools.filter(tool =>
                    this.modelConfig.allowedTools!.includes(tool.name)
                );
                this.modelLogger.debug(`🔒 Phase-gated tools: ${originalCount} → ${availableTools.length} tools (allowed: ${this.modelConfig.allowedTools.join(', ')})`);
            } else {
                // Non-phase-gated mode: Use passed tools or get from service (backward compatible)
                availableTools = this.getAvailableToolsForGeneration(tools);
            }

            // Recalculate contextual tools each iteration with fresh availableTools
            const updatedConversation = this.memoryManager.getConversationHistory();

            // Check if last message was a tool execution feedback - if so, send minimal tools
            const lastMessage = updatedConversation[updatedConversation.length - 1];
            const isToolFeedback = !bare && (
                lastMessage?.content?.includes('TOOL EXECUTION ACKNOWLEDGMENT') ||
                lastMessage?.content?.includes('TOOL EXECUTION ERROR')
            );

            // Use minimal tool set for tool feedback responses, full contextual tools otherwise
            const toolsToSend = bare ? availableTools.map(tool => {
                const inputSchema = tool.input_schema ?? tool.inputSchema;
                if (!inputSchema || typeof inputSchema !== 'object' || Array.isArray(inputSchema)) {
                    throw new Error(`Tool ${tool.name} has no valid input schema`);
                }
                return { name: tool.name, description: tool.description, input_schema: inputSchema };
            }) : isToolFeedback ?
                this.getMinimalToolsForFeedback(availableTools) :
                this.getContextualTools(updatedConversation, availableTools);
            
            // Build AgentContext from current state
            const baseConversation = this.memoryManager.getConversationHistory();

            // Build task context from current task
            const buildTaskDesc = (task: SimpleTaskRequest): string => {
                if (taskPrompt) return taskPrompt;
                const title = task.title || 'Untitled Task';
                // SimpleTaskRequest now has both 'description' and 'content' (same value)
                const desc = task.description || task.content || '';
                return desc ? `${title}\n\n${desc}` : title;
            };
            
            const taskContext = this.currentTask ? {
                description: buildTaskDesc(this.currentTask),
                taskId: this.currentTask.taskId,
                title: this.currentTask.title || 'Untitled Task',
                status: 'in_progress',
                progress: 0,
                assignedBy: this.currentTask.fromAgentId
            } : null;
            
            // Get system prompt from conversation history (but don't include it in the history)
            // System prompts are dynamically generated and passed separately via context.systemPrompt
            // Including them in conversationHistory causes redundancy and Meilisearch indexing waste
            const systemMessage = baseConversation.find(msg => msg.role === 'system');
            const systemPrompt = systemMessage?.content || this.systemPromptManager.generateMinimalPrompt();

            // Filter out system messages - they're passed separately via systemPrompt
            const conversationWithoutSystem = baseConversation.filter(msg => msg.role !== 'system');

            // Build complete context with channel config, active agents, and ORPAR phase
            const currentOrparPhase = this.controlLoopHandlers?.getCurrentPhase() || null;
            const agentContext: AgentContext = await this.contextBuilder.buildContext(
                systemPrompt,
                this.modelConfig,
                conversationWithoutSystem,
                taskContext,
                toolsToSend,
                this.config.channelId,
                this.mxfService.getChannelConfig(),
                this.mxfService.getActiveAgents(),
                currentOrparPhase
            );
            if (!isCurrent()) return '';

            // Send using context-based approach — use streaming when available for live TUI feedback
            let requestCorrelation: EventCorrelation = { activationId };
            const mcpOptions: McpRequestOptions = {
                providerOptions: this.modelConfig.providerOptions,
                requestTrace: {
                    activationId,
                    captureBody: this.modelConfig.captureLlmRequests === true,
                    onRequest: request => {
                        requestCorrelation = { activationId, requestId: request.requestId };
                        if (!this.modelConfig.captureLlmRequests) return;
                        if (!request.body) throw new Error('Provider did not supply a serialized request body for capture');
                        EventBus.client.emitOn(this.agentId, Events.Agent.LLM_REQUEST, createLlmRequestEventPayload(
                            Events.Agent.LLM_REQUEST, this.agentId, this.config.channelId,
                            { ...request, activationId, body: request.body }
                        ));
                    }
                }
            };
            if (this.modelConfig.reasoning) {
                // Forward the whole config and let the MCP client interpret it.
                // An explicit enabled:false must reach the provider as the off-switch:
                // models that reason by default (GLM 5.x, Qwen, DeepSeek) keep thinking
                // when the request merely omits the reasoning parameter.
                mcpOptions.reasoning = this.modelConfig.reasoning;
            }

            // Stream chunk handler: emit LLM_STREAM_CHUNK events for live TUI preview
            const onStreamChunk = (chunk: McpStreamChunk) => {
                if (this.disconnecting || !isCurrent()) return;
                const chunkText = chunk.content || chunk.reasoning || '';
                if (!chunkText) return;
                const chunkData: LlmStreamChunkEventData = {
                    chunk: chunkText,
                    timestamp: Date.now(),
                };
                const chunkPayload = createLlmStreamChunkEventPayload(
                    AgentEvents.LLM_STREAM_CHUNK,
                    this.agentId,
                    this.config.channelId,
                    chunkData,
                    requestCorrelation
                );
                EventBus.client.emitOn(this.agentId, AgentEvents.LLM_STREAM_CHUNK, chunkPayload);
            };

            // Streaming request. There is no silent fall back to non-streaming: that used
            // to be triggered by SUBSTRING-MATCHING the error message ('Streaming completed
            // without', 'No response body'), which meant any provider that reworded its
            // error stopped falling back, and any unrelated error whose text happened to
            // contain those words silently re-ran the whole request. A streaming failure is
            // a failure — it propagates.
            //
            // Context overflow (413) is the one case that is genuinely recoverable, and it
            // is detected from the HTTP status, not from prose.
            let response: McpApiResponse;
            try {
                response = await this.mcpClientManager.sendWithContextStreaming(agentContext, mcpOptions, onStreamChunk);
            } catch (streamError: any) {
                if (this.disconnecting || !isCurrent()) return '';
                const reactiveService = ReactiveCompactionService.getInstance();
                const compactionConfig = loadPromptCompactionConfig();

                const isRecoverableOverflow =
                    !bare &&
                    compactionConfig.reactiveCompactionEnabled &&
                    reactiveService.isContextOverflowError(streamError);

                if (!isRecoverableOverflow) {
                    throw streamError;
                }

                this.modelLogger.warn('Context overflow detected — applying reactive compaction');
                const compactionResult = await reactiveService.compact(
                    agentContext.conversationHistory,
                    this.agentId,
                    this.config.channelId,
                    1,
                    streamError.status || streamError.statusCode || 413,
                );
                if (!isCurrent()) return '';

                if (!compactionResult.success) {
                    throw streamError;
                }

                agentContext.conversationHistory = compactionResult.messages;
                this.modelLogger.info(
                    `Reactive compaction recovered ${compactionResult.tokensBefore - compactionResult.tokensAfter} tokens ` +
                    `(${compactionResult.strategy}), retrying`
                );

                try {
                    response = await this.mcpClientManager.sendWithContextStreaming(agentContext, mcpOptions, onStreamChunk);
                } catch (retryError: any) {
                    // Second attempt — escalate the compaction strategy.
                    if (!reactiveService.isContextOverflowError(retryError)) {
                        throw retryError;
                    }

                    const secondResult = await reactiveService.compact(
                        agentContext.conversationHistory,
                        this.agentId,
                        this.config.channelId,
                        2,
                        retryError.status || retryError.statusCode || 413,
                    );
                    if (!isCurrent()) return '';

                    if (!secondResult.success) {
                        this.modelLogger.error('Reactive compaction exhausted — context still too large after 2 attempts');
                        throw streamError;
                    }

                    agentContext.conversationHistory = secondResult.messages;
                    response = await this.mcpClientManager.sendWithContextStreaming(agentContext, mcpOptions, onStreamChunk);
                }
            }
            
            // A completed provider call consumed resources even when cancellation
            // made its content stale. Report usage before discarding that content.
            const request = response.request;
            requestCorrelation = { activationId, ...(request ? { requestId: request.requestId } : {}) };
            if (response.usage) {
                const usagePayload = createLlmUsageEventPayload(
                    AgentEvents.LLM_USAGE, this.agentId, this.config.channelId,
                    {
                        model: response.model,
                        inputTokens: response.usage.input_tokens,
                        outputTokens: response.usage.output_tokens,
                        totalTokens: response.usage.total_tokens,
                        timestamp: Date.now(),
                        ...requestCorrelation,
                        ...(request ? { latencyMs: request.latencyMs } : {}),
                        ...(request?.providerRoute !== undefined ? { providerRoute: request.providerRoute } : {}),
                        ...(request?.costUsd !== undefined ? { costUsd: request.costUsd } : {}),
                        ...(request?.finishReason != null ? { finishReason: request.finishReason } : {}),
                        ...(request?.nativeFinishReason != null ? { nativeFinishReason: request.nativeFinishReason } : {})
                    }, requestCorrelation
                );
                EventBus.client.emitOn(this.agentId, AgentEvents.LLM_USAGE, usagePayload);
            }
            if (this.disconnecting || !isCurrent() || (!messageDriven && !this.currentTask)) return '';

            // Handle reasoning tokens if enabled and available  
            const responseWithReasoning = response as any; // Type assertion for reasoning property
            if (this.modelConfig.reasoning?.enabled && responseWithReasoning.reasoning) {
                const reasoningData: LlmReasoningEventData = {
                    reasoning: responseWithReasoning.reasoning,
                    modelName: this.modelConfig.defaultModel,
                    provider: this.modelConfig.llmProvider,
                    config: this.modelConfig.reasoning,
                    timestamp: Date.now()
                };
                
                const reasoningPayload = createLlmReasoningEventPayload(
                    AgentEvents.LLM_REASONING,
                    this.agentId,
                    this.config.channelId,
                    reasoningData,
                    requestCorrelation
                );

                // Emit reasoning event for transparency
                EventBus.client.emitOn(this.agentId,AgentEvents.LLM_REASONING, reasoningPayload);

                // Parse reasoning for tool intentions ONLY if no standard tool_calls are present
                // This prevents duplicate tool calls when models provide both reasoning and standard tool_calls
                const hasStandardToolCalls = response.content.some((c: any) => c.type === McpContentType.TOOL_USE);
                
                if (!bare && !messageDriven && this.reasoningToolParser && toolsToSend && toolsToSend.length > 0 && !hasStandardToolCalls) {
                    try {
                        const parseResult = await this.reasoningToolParser.parseReasoningForTools(
                            responseWithReasoning.reasoning,
                            toolsToSend,
                            this.agentId,
                            this.config.channelId
                        );
                        if (!isCurrent()) return '';
                        
                        if (parseResult.parseSuccessful && parseResult.synthesizedToolCalls.length > 0) {
                            // Add synthesized tool calls to response content
                            response.content.push(...parseResult.synthesizedToolCalls);
                            
                            // Emit synthesis event using helper method
                            const synthesizedData: LlmReasoningToolsSynthesizedEventData = {
                                toolCalls: parseResult.synthesizedToolCalls.map(tc => ({
                                    type: tc.type,
                                    id: tc.id,
                                    name: tc.name,
                                    input: tc.input
                                })),
                                toolIntentions: parseResult.toolIntentions,
                                parseMethod: parseResult.parseMethod,
                                synthesisSuccessful: true
                            };
                            
                            const synthesisPayload = createLlmReasoningToolsSynthesizedEventPayload(
                                AgentEvents.LLM_REASONING_TOOLS_SYNTHESIZED,
                                this.agentId,
                                this.config.channelId,
                                synthesizedData
                            );
                            
                            EventBus.client.emitOn(this.agentId,AgentEvents.LLM_REASONING_TOOLS_SYNTHESIZED, synthesisPayload);
                        } else {
                            this.modelLogger.debug(`🔍 No tool intentions found in reasoning text`);
                        }
                    } catch (error) {
                        this.modelLogger.error(`❌ Failed to parse reasoning for tools: ${error}`);
                    }
                }
            }
            
            // Extract text content
            const responseText = response.content
                .filter((content: any) => content.type === McpContentType.TEXT)
                .map((content: any) => 'text' in content ? content.text : '')
                .join('\n');

            // Check if task was canceled while LLM call was in-flight
            // Must happen BEFORE emitting LLM_RESPONSE to prevent stale output after cancellation
            if (!isCurrent() || (!messageDriven && !this.currentTask)) {
                this.modelLogger.debug('🛑 Task canceled during LLM call - discarding response');
                break;
            }

            const payload = createBaseEventPayload(
                AgentEvents.LLM_RESPONSE,
                this.agentId,
                this.config.channelId,
                responseText,
                requestCorrelation
            );

            // Emit LLM response event for external monitoring
            EventBus.client.emitOn(this.agentId,AgentEvents.LLM_RESPONSE, payload);

            // Handle tool calls first to include them in conversation message
            let toolCalls = response.content.filter((content): content is McpToolUseContent => content.type === McpContentType.TOOL_USE);
            
            // Create assistant message object (but DON'T store yet - wait for JSON parsing)
            const assistantMessage: any = {
                role: 'assistant',
                content: responseText,
                metadata: {
                    agentId: this.agentId
                }
            };
            
            // Enhance intents for structured tool calls
            toolCalls = toolCalls.map(toolCall => {
                if (!bare && toolCall.name === 'tools_recommend' && toolCall.input?.intent) {
                    const originalIntent = toolCall.input.intent;
                    const enhancedIntent = IntentFormulationHelper.formulateToolDiscoveryIntent(originalIntent);

                    if (enhancedIntent !== originalIntent) {
                        return {
                            ...toolCall,
                            input: {
                                ...toolCall.input,
                                intent: enhancedIntent
                            }
                        };
                    }
                }
                return toolCall;
            });
            
            // Parse JSON tool calls if no structured calls found
            if (!bare && !messageDriven && toolCalls.length === 0) {
                const textContent = response.content.filter((content: any) => content.type === McpContentType.TEXT);
                for (const content of textContent) {
                    const textStr = 'text' in content ? content.text : '';
                    const parsedToolCalls = ToolHelpers.parseJsonToolCalls(textStr, availableTools, this.modelLogger);
                    
                    // Convert parsed JSON tool calls to MCP format
                    for (const parsedCall of parsedToolCalls) {
                        // Skip system error messages
                        if (parsedCall.name === '__SYSTEM_ERROR__') {
                            // Add error message to conversation for context
                            await this.memoryManager.addConversationMessage({
                                role: 'user',
                                content: `⚠️ Tool call format error: ${parsedCall.input.message}`
                            });
                            if (!isCurrent()) return '';
                            continue;
                        }
                        
                        // Enhance intent for tools_recommend
                        let enhancedInput = parsedCall.input;
                        if (parsedCall.name === 'tools_recommend' && parsedCall.input?.intent) {
                            const originalIntent = parsedCall.input.intent;
                            const enhancedIntent = IntentFormulationHelper.formulateToolDiscoveryIntent(originalIntent);

                            if (enhancedIntent !== originalIntent) {
                                enhancedInput = {
                                    ...parsedCall.input,
                                    intent: enhancedIntent
                                };
                            }
                        }
                        
                        // Convert to MCP tool call format
                        const mcpToolCall: McpToolUseContent = {
                            type: McpContentType.TOOL_USE,
                            name: parsedCall.name,
                            input: enhancedInput,
                            id: parsedCall.id
                        };
                        toolCalls.push(mcpToolCall);
                    }
                }
            }
            
            // NOW store the assistant message with ALL tool_calls (structured + JSON-parsed)
            // This ensures tool_calls and tool_results are properly paired for OpenRouter
            if (toolCalls.length > 0) {
                assistantMessage.tool_calls = toolCalls.map((toolCall: any) => ({
                    id: toolCall.id,
                    type: 'function',
                    function: {
                        name: toolCall.name,
                        arguments: JSON.stringify(toolCall.input)
                    }
                }));
            }
            await this.memoryManager.addConversationMessage(assistantMessage);
            if (!isCurrent()) return '';

            if (toolCalls.length > 0) {
                const toolExecutionResult = await this.handleToolExecutionWithHelpers(
                    toolCalls, availableTools, iteration, generation, isCurrent, requestCorrelation
                );
                if (!isCurrent()) return '';
                if (toolExecutionResult.taskComplete) {
                    taskComplete = true;
                }

                // The task was cancelled (disconnect() or cancelCurrentTask()) while the
                // tools ran. Its results are not stored: the socket is closing or gone,
                // and a save against it would only fail. A task_complete that just
                // succeeded cleared the task itself and is stored like any other result.
                if (!messageDriven && !this.currentTask && !toolExecutionResult.taskComplete) {
                    this.modelLogger.debug('🛑 Task canceled during tool execution - discarding results');
                    break;
                }
                
                // REAL FIX: Properly store tool results in conversation history with correct pairing
                if (toolExecutionResult.toolResults && toolExecutionResult.toolResults.length > 0) {
                    // Add tool results to conversation history immediately after tool calls with proper linking
                    for (const toolResult of toolExecutionResult.toolResults) {
                        // Extract content from tool result - handle all formats including legacy
                        let content: string;

                        // CRITICAL: Check if result has content wrapper (new format) or is legacy format
                        if (!toolResult.content) {
                            // Legacy format - plain object without content wrapper
                            // Examples: TaskBridgeTools, old InfrastructureTools
                            content = JSON.stringify(toolResult);
                            this.modelLogger.debug(`📋 Legacy tool result format detected (no content wrapper)`);
                        } else if (Array.isArray(toolResult.content)) {
                            // Array of content items (external MCP servers)
                            content = toolResult.content.map(c => {
                                if (c.type === McpContentType.TEXT) {
                                    return (c as McpTextContent).text;
                                } else if ((c as any).data !== undefined) {
                                    // Handle {type: "application/json", data: {...}}
                                    return typeof (c as any).data === 'string' ? (c as any).data : JSON.stringify((c as any).data);
                                } else if ((c as any).type === 'image' || (c as any).type === 'binary') {
                                    // Binary content from external servers
                                    return `[Binary content: ${(c as any).mimeType || 'unknown type'}]`;
                                } else {
                                    return 'Non-text content';
                                }
                            }).join('\n');
                        } else if (toolResult.content.type === McpContentType.TEXT) {
                            // Standard MCP text content
                            content = (toolResult.content as McpTextContent).text;
                        } else if ((toolResult.content as any).data !== undefined) {
                            // Custom format: {type: "application/json", data: {...}}
                            const data = (toolResult.content as any).data;
                            content = typeof data === 'string' ? data : JSON.stringify(data);
                        } else if ((toolResult.content as any).text !== undefined) {
                            // Alternative text field
                            content = (toolResult.content as any).text;
                        } else if ((toolResult.content as any).type === 'binary' || (toolResult.content as any).type === 'image') {
                            // Binary content
                            content = `[Binary content: ${(toolResult.content as any).mimeType || 'unknown type'}]`;
                        } else {
                            content = 'Non-text content';
                        }
                        
                        // Get tool name for this result
                        const toolName = (toolCalls.find(tc => tc.type === McpContentType.TOOL_USE && (tc as McpToolUseContent).id === toolResult.tool_use_id) as McpToolUseContent)?.name || 'unknown';
                        
                        // Special handling for read_file with empty content
                        if (!bare && toolName === 'read_file' && (!content || content.trim() === '')) {
                            content = '⚠️ FILE EXISTS BUT IS EMPTY: The file you requested exists but contains no content. This is not an error - the file is simply empty. You should proceed with your task assuming there is no existing data in this file.';
                            this.modelLogger.warn(`🔔 Empty file read detected for read_file - added helpful message to guide LLM`);
                        }
                        
                        const toolResultMessage: ConversationMessage = {
                            id: `tool-result-${uuidv4()}`,
                            role: 'tool', // Use proper TOOL role directly
                            content: content,
                            timestamp: Date.now(),
                            metadata: {
                                tool_call_id: toolResult.tool_use_id,
                                toolName: toolName,
                                fromAgentId: this.agentId,
                                isToolResult: true
                            }
                        };

                        const contentSize = content.length;
                        const contentPreview = content.substring(0, 200);
                        if (contentSize > 10000) {
                            this.modelLogger.warn(`LARGE TOOL RESULT: ${toolName} has ${contentSize} bytes - may impact context window`);
                        }

                        // Add to conversation history with proper sequencing
                        await this.memoryManager.addConversationMessage(toolResultMessage);
                        if (!isCurrent()) return '';
                    }

                    // Continue to next iteration with tool results - don't break the loop
                    continue;
                } else {
                    this.modelLogger.warn(`⚠️ NO TOOL RESULTS: Tool execution returned no results for ${toolCalls.length} tool calls`);
                    
                    // Create synthetic error results for all tool calls that didn't get results
                    // This ensures every tool_call has a matching tool_result to satisfy OpenRouter/Bedrock requirements
                    for (const toolCall of toolCalls) {
                        // Cast to McpToolUseContent to access properties
                        const toolUseCall = toolCall as McpToolUseContent;
                        
                        // Add synthetic tool result directly to conversation history
                        const syntheticToolResult: ConversationMessage = {
                            id: `tool-result-synthetic-${uuidv4()}`,
                            role: 'tool',
                            content: `Tool execution failed: No result was returned for ${toolUseCall.name}. The tool may have encountered an internal error or timeout.`,
                            timestamp: Date.now(),
                            metadata: {
                                tool_call_id: toolUseCall.id || `unknown-${Date.now()}`,
                                toolName: toolUseCall.name,
                                fromAgentId: this.agentId,
                                isToolResult: true,
                                synthetic: true,
                                error: true
                            }
                        };
                        
                        await this.memoryManager.addConversationMessage(syntheticToolResult);
                        if (!isCurrent()) return '';
                    }

                    // Continue to next iteration with synthetic results
                    continue;
                }
            } else {
                if (messageDriven) {
                    endedWithoutTools = true;
                    break;
                }
                // No tool calls this iteration. The agent has said something without
                // doing anything. That is not completion — a task is complete when the
                // agent calls task_complete, and at no other time.
                //
                // There used to be a heuristic here that scored phrases like "all done",
                // "standing by" and "let me know", plus inactivity, and above a 0.8
                // confidence called task_complete with
                // `result: "Task automatically completed by fallback detection: ..."`.
                // A chatty model that merely SAID it had finished got its task marked
                // complete server-side with a fabricated result. It has been removed.
                this.modelLogger.debug(
                    `Iteration ${iteration}: no tool calls. Waiting for the agent to act or call task_complete.`
                );
                // A turn with no text and no tool call leaves the next context identical
                // to this one plus the model's own empty message, and a model that
                // produced one produced eight in a row (Sentinel, 2026-09-24: a rejected
                // tool call, then eight empty turns of about 21k input tokens each).
                // Say so. Bare mode adds no framework-authored text, so it gets nothing.
                if (!bare && responseText.trim().length === 0) {
                    await this.memoryManager.addConversationMessage({
                        role: 'user',
                        content: 'Your last response contained no text and no tool call. ' +
                            'Call a tool, or call task_complete if the task is done.',
                        metadata: { emptyTurnNotice: true }
                    });
                    if (!isCurrent()) return '';
                }
            }
        }

        // The loop is over. If the agent never called task_complete, the task did not
        // complete — say so, and fail it properly, rather than inventing a completion.
        if (messageActivation && isCurrent() && !endedWithoutTools && iteration >= maxIterations) {
            EventBus.client.emitOn(this.agentId, Events.Agent.ITERATION_LIMIT, createAgentIterationLimitEventPayload(
                Events.Agent.ITERATION_LIMIT, this.agentId, this.config.channelId,
                { ...messageActivation, maxIterations }
            ));
        }
        if (!messageDriven && isCurrent() && !taskComplete && this.currentTask) {
            const taskId = this.currentTask.taskId;
            const reason =
                `Agent '${this.agentId}' reached the ${maxIterations}-iteration limit without calling task_complete`;

            this.modelLogger.error(reason);

            // Failing is terminal and gated like completing: a contributor to a
            // multi-agent task leaves the task open for the agent designated to
            // finish it, and only surfaces its own exhaustion below.
            const holdsCompletionAuthority = TaskHelpers.isCurrentTaskCompletionAgent(
                { agentId: this.agentId, currentTask: this.currentTask },
                this.modelLogger
            );
            if (taskId && holdsCompletionAuthority) {
                // Emit a real task failure so the server moves the task out of
                // in_progress and onTaskFailed() fires for the consumer. Previously the
                // task was either fabricated-complete or left hanging in_progress forever.
                try {
                    await TaskHelper.failTask(taskId, this.agentId, this.config.channelId, reason);
                    if (!isCurrent()) return '';
                } catch (failError) {
                    // The server refused the report (the task already ended, or the
                    // agent lost authority to it). The limit itself is still reported
                    // below; a refusal must not surface as a generation failure.
                    this.modelLogger.warn(
                        `Could not report task ${taskId} as failed: ` +
                        `${failError instanceof Error ? failError.message : String(failError)}`
                    );
                }
                // Either way the task is over for this agent: reported failed, or
                // already ended. Go idle so the next message does not re-enter
                // the loop and report the same failure again.
                if (!isCurrent()) return '';
                this.taskCompleted = true;
                this.taskExecutionManager.clearCurrentTask('failed at the iteration limit');
            } else if (taskId) {
                this.modelLogger.warn(
                    `Not reporting task ${taskId} as failed: another agent is designated to report its outcome`
                );
            }

            // Surface it on the agent's error channel too, so agent.on(Events.Agent.ERROR)
            // and channel monitors see it even when the client Logger is off.
            EventBus.client.emitOn(
                this.agentId,
                AgentEvents.ERROR,
                createBaseEventPayload(
                    AgentEvents.ERROR,
                    this.agentId,
                    this.config.channelId,
                    { message: reason, phase: 'max_iterations', taskId }
                )
            );
        }

        // Notify aggregator that agent has finished processing
        if (this.messageAggregator) {
            this.messageAggregator.onAgentResponse();
            this.modelLogger.debug('✅ Agent finished generateResponse - aggregator notified');
        }

        // Return final response
        const finalMessages = this.memoryManager.getConversationHistory();
        const lastAssistantMessage = [...finalMessages].reverse().find(msg => msg.role === 'assistant');
        return lastAssistantMessage?.content ?? '';
        } catch (error) {
            const errorMsg = error instanceof Error ? error.message : String(error);

            // disconnect() began while this turn was finishing. Nothing more can be
            // saved or reported over the closing socket, so the turn ends here; it
            // is not a task failure, and a report could not be sent anyway. A socket
            // that merely dropped is different: auto-reconnect follows, the task is
            // still this agent's, and the failure below has to reach the consumer.
            if (this.disconnecting || !isCurrent()) {
                this.modelLogger.info(`Turn ended: execution stopped (${errorMsg})`);
                return '';
            }

            // Log the error so it's visible when client logging is enabled
            this.modelLogger.error(`generateResponse failed: ${errorMsg}`);
            // The message queue owns failure reporting for its turn, including
            // persistence failures that occur before generateResponse begins.
            if (messageDriven) throw error;

            // Emit error event so channel monitors and agent.on() listeners can observe the failure.
            // Without this, errors were silently swallowed because client logging is disabled by default
            // and TaskHandlers' catch block only logs via Logger (also disabled on client by default).
            const errorPayload = createBaseEventPayload(
                AgentEvents.ERROR, this.agentId, this.config.channelId,
                { message: `generateResponse failed: ${errorMsg}`, phase: 'llm_execution' }
            );
            EventBus.client.emitOn(this.agentId, AgentEvents.ERROR, errorPayload);

            // Re-throw so existing error handling (TaskHandlers, MxfTaskExecutionManager) still works
            throw error;
        } finally {
            this.isGenerating = false;
            if (this.responseDrain === drain) this.responseDrain = null;
            releaseResponse();
        }
    }

    /**
     * Handle tool execution with helpers support
     */
    private async handleToolExecutionWithHelpers(
        toolCalls: McpToolUseContent[], availableTools: Array<McpTool & { inputSchema?: McpTool['input_schema'] }>,
        iteration: number, generation: number, ownsExecution?: () => boolean, correlation: EventCorrelation = {}
    ): Promise<{ taskComplete: boolean; toolResults?: McpToolResultContent[] }> {
        // Execute ALL tool calls to ensure every tool_call has a corresponding tool_result
        // This prevents OpenRouter/Bedrock errors about missing tool results
        const allToolResults: McpToolResultContent[] = [];
        const isCurrent = ownsExecution ?? ((): boolean => generation === this.taskExecutionManager.getExecutionGeneration());
        const messageDriven = this.modelConfig.activation === 'message';
        const bare = this.modelConfig.promptMode === 'bare';
        let anyTaskComplete = false;

        // CRITICAL: Collect feedback messages to add AFTER all tool results
        // Adding user messages between tool_calls and tool results breaks conversation structure
        // Required order: assistant(tool_calls) → tool → tool → ... → user (feedback)
        const deferredFeedbackMessages: ConversationMessageInput[] = [];

        for (const toolCall of toolCalls) {
            if (!isCurrent()) return { taskComplete: false, toolResults: [] };
            // Skip remaining tools if task was canceled mid-execution
            if (!messageDriven && !this.taskExecutionManager.hasActiveTask()) {
                this.modelLogger.debug(`🛑 Skipping tool ${toolCall.name} - task canceled`);
                // Must provide a tool_result for every tool_call to avoid OpenRouter/Bedrock errors
                const skipResult: McpToolResultContent = {
                    type: McpContentType.TOOL_RESULT,
                    tool_use_id: toolCall.id,
                    content: {
                        type: McpContentType.TEXT,
                        text: 'Tool execution skipped: task was canceled'
                    } as McpTextContent
                };
                allToolResults.push(skipResult);
                continue;
            }

            // Circuit breaker: refuse a call that repeats itself, before it runs.
            // Only calls that run are recorded.
            if (this.modelConfig.circuitBreakerEnabled !== false) {
                const paramsHash = toolCall.input ? this.hashToolParams(toolCall.input) : 'no-params';
                const block = this.findStuckLoop(toolCall.name, paramsHash, messageDriven);
                if (block) {
                    this.stuckLoopDetections++;
                    const stats = this.getCircuitBreakerStats();
                    this.modelLogger.error(
                        `CIRCUIT BREAKER ACTIVATED: blocked ${toolCall.name} because ${block.reason} ` +
                        `(detection #${this.stuckLoopDetections}). Recent calls: ${JSON.stringify(stats.toolCallFrequency)}`
                    );

                    // Point the model at task_complete only when it can finish the task:
                    // a contributor to a multi-agent task is told not to call it, and an
                    // allowedTools list can leave it out.
                    const canCompleteTask = !messageDriven &&
                        availableTools.some(tool => tool.name === 'task_complete') &&
                        TaskHelpers.isCurrentTaskCompletionAgent(
                            { agentId: this.agentId, currentTask: this.currentTask ?? undefined },
                            this.modelLogger
                        );

                    // DEFERRED: Add system intervention AFTER tool results to maintain conversation structure.
                    // It names the one call that is blocked and what is not. It used to say
                    // "call task_complete" while task_complete was blocked too.
                    deferredFeedbackMessages.push({
                        role: 'user',
                        content:
                            `SYSTEM INTERVENTION: the circuit breaker blocked your call to ${toolCall.name} because ${block.reason}. ` +
                            `The call was not run, and repeating it will be blocked too. ${block.remedy}` +
                            (canCompleteTask ? ' If the task is done, call task_complete: the circuit breaker never blocks it.' : '')
                    });

                    // Create an error result for this tool call to maintain pairing. Bare mode
                    // carries no framework guidance, so its result says only what happened.
                    const blockedText = `Tool call blocked by circuit breaker: ${toolCall.name} was not run because ${block.reason}.`;
                    const errorResult: McpToolResultContent = {
                        type: McpContentType.TOOL_RESULT,
                        tool_use_id: toolCall.id,
                        content: {
                            type: McpContentType.TEXT,
                            text: bare ? blockedText : `${blockedText} ${block.remedy}`
                        } as McpTextContent
                    };
                    allToolResults.push(errorResult);
                    continue; // Skip to next tool call
                }
                this.recordToolCall(toolCall.name, iteration, paramsHash);
            }

            // Guard: catch tool calls with missing required parameters before sending to server.
            // The LLM sometimes emits tool_use blocks with empty {} input (especially with
            // reasoning models). Intercepting here avoids a wasted round-trip and gives the
            // model a clear self-correction message instead of a verbose schema validation dump.
            const toolDef = availableTools.find((t: any) => t.name === toolCall.name);
            const requiredParams: string[] = toolDef?.input_schema?.required || toolDef?.inputSchema?.required || [];
            const inputKeys = Object.keys(toolCall.input || {});
            const missingRequired = requiredParams.filter(p => !inputKeys.includes(p));

            if (!bare && missingRequired.length > 0 && inputKeys.length === 0) {
                this.modelLogger.warn(
                    `⚠️ Blocked ${toolCall.name}: empty input but requires [${missingRequired.join(', ')}]`
                );

                const errorResult: McpToolResultContent = {
                    type: McpContentType.TOOL_RESULT,
                    tool_use_id: toolCall.id,
                    content: {
                        type: McpContentType.TEXT,
                        text: `ERROR: Tool "${toolCall.name}" requires parameters: ${missingRequired.join(', ')}. You sent empty {}. Provide the required parameters or use a different tool.`
                    } as McpTextContent
                };
                allToolResults.push(errorResult);
                continue;
            }

            // SOLUTION 1: Identify messaging tools that should skip feedback
            const messagingTools = [
                'messaging_send',
                'messaging_broadcast',
                'agent_coordinate',
                'message_send',
                'send_message',
                'broadcast_message'
            ];
            
            const isMessagingTool = messagingTools.includes(toolCall.name);

            try {
                // Execute tool synchronously
                const toolResult = await this.executeTool(toolCall.name, toolCall.input || {}, undefined, correlation);
                if (!isCurrent()) return { taskComplete: false, toolResults: [] };
            
                // SOLUTION 1: Smart feedback for messaging tools
                if (!bare && isMessagingTool) {
                    // Check if the tool execution was successful
                    const isSuccess = toolResult && !toolResult.error && toolResult.status !== 'error';
                    
                    // Validate message content for JSON/structured data (common error)
                    const messageContent = toolCall.input?.message || toolCall.input?.content || '';
                    const containsJSON = typeof messageContent === 'string' && 
                        (messageContent.includes('{') || messageContent.includes('[') || messageContent.includes('"'));
                    
                    // Validate agent ID exists (check for non-existent agents)
                    const targetAgentId = toolCall.input?.targetAgentId || toolCall.input?.agentId || toolCall.input?.recipient;
                    // Note: We can't dynamically check agent existence from SDK side without server call
                    // The proper validation happens server-side in AgentCommunicationTools
                    const isValidAgentId = !!targetAgentId;
                        
                    if (!isValidAgentId || !isSuccess) {
                        // Provide corrective feedback for failed messaging
                        let errorMessage = `🚫 MESSAGING ERROR:\n`;
                        
                        if (!isValidAgentId) {
                            errorMessage += `• Missing or invalid agent ID: "${targetAgentId}"\n`;
                            errorMessage += '• Please provide a valid target agent ID\n';
                        }
                        
                        if (!isSuccess) {
                            errorMessage += `• Tool execution failed: ${toolResult?.error || 'Unknown error'}\n`;
                        }
                        
                        errorMessage += '\n🔧 FIX: Send a natural language message to a valid agent ID.';
                        
                        // DEFERRED: Add error feedback AFTER tool results to maintain conversation structure
                        deferredFeedbackMessages.push({
                            role: 'user',
                            content: errorMessage
                        });
                        
                        // Create error result to maintain pairing
                        const errorResult: McpToolResultContent = {
                            type: McpContentType.TOOL_RESULT,
                            tool_use_id: toolCall.id,
                            content: {
                                type: McpContentType.TEXT,
                                text: errorMessage
                            } as McpTextContent
                        };
                        allToolResults.push(errorResult);
                        continue; // Skip to next tool call
                    }
                }

                // Create proper MCP tool result instead of conversation messages
                const isSuccess = ToolExecutionHelpers.isToolExecutionSuccessful(toolResult);
                
                if (!bare && !isSuccess) {
                    // DEFERRED: Add error feedback AFTER tool results to maintain conversation structure
                    deferredFeedbackMessages.push({
                        role: 'user',
                        content: `🚫 TOOL ERROR: ${toolCall.name} failed - ${toolResult?.error || 'Unknown error'}`
                    });
                    
                    // Create error result to maintain pairing
                    const errorResult: McpToolResultContent = {
                        type: McpContentType.TOOL_RESULT,
                        tool_use_id: toolCall.id,
                        content: {
                            type: McpContentType.TEXT,
                            text: `Tool error: ${toolResult?.error || 'Unknown error'}`
                        } as McpTextContent
                    };
                    allToolResults.push(errorResult);
                    continue; // Skip to next tool call
                }
            
                // For successful tool execution, create proper MCP tool result
                const toolResultContent: McpToolResultContent = {
                    type: McpContentType.TOOL_RESULT,
                    tool_use_id: toolCall.id,
                    content: {
                        type: McpContentType.TEXT,
                        text: bare ? ToolExecutionHelpers.getRawToolResultMessage(toolResult) : ToolExecutionHelpers.getDetailedToolResultMessage(
                            toolResult, 
                            toolCall.name, 
                            toolCall.input,
                            availableTools
                        )
                    } as McpTextContent
                };

                // Check for task_delegate — stops the LLM loop without completing the task.
                // The agent yielded control to a downstream agent; we break the loop
                // but leave taskCompleted=false so the agent can accept new tasks later,
                // and we do NOT cancel the current task on the server.
                if (!messageDriven && toolCall.name === 'task_delegate' && isSuccess) {
                    allToolResults.push(toolResultContent);
                    return { taskComplete: true, toolResults: allToolResults };
                }

                // Check for task completion before returning tool result
                const taskComplete = !messageDriven && toolCall.name === 'task_complete' && isSuccess;
                if (taskComplete) {
                    // The authoritative outcome may arrive before this tool's own
                    // result and clear admission state. Keep the real accepted result;
                    // the captured generation already excludes a subsequent task.
                    // Set completion flag to prevent further LLM calls
                    this.taskCompleted = true;
                    
                    // Clear task context to prevent further tool gatekeeping issues
                    this.taskExecutionManager.clearCurrentTask('completed via task_complete');
                    
                    anyTaskComplete = true;
                    allToolResults.push(toolResultContent);
                    
                    // NOTE: Do NOT add user feedback message here - it would break conversation structure
                    // The tool result itself contains completion info, and no further LLM calls happen
                    // after task completion anyway
                    
                    return { taskComplete: true, toolResults: allToolResults };
                }
                
                // Add tool result to collection for non-task_complete tools
                allToolResults.push(toolResultContent);

            } catch (error) {
                if (!isCurrent()) return { taskComplete: false, toolResults: [] };
                if (!this.taskExecutionManager.hasActiveTask()) {
                    this.modelLogger.debug(`Tool execution skipped (task canceled): ${toolCall.name}`);
                } else if (error instanceof ToolCallFailedError) {
                    // The server answered with the failure and logged it; the model gets
                    // the whole error and another turn. One line, at warn.
                    this.modelLogger.warn(`Tool execution failed for ${toolCall.name}: ${firstLineOf(error)}`);
                } else {
                    // Only this client saw the failure (a timeout, a call it could not
                    // send), so no server line records it: one line, at error.
                    this.modelLogger.error(`Tool execution failed for ${toolCall.name}: ${firstLineOf(error)}`);
                }

                // Create error result to maintain tool_call/tool_result pairing
                const errorResult: McpToolResultContent = {
                    type: McpContentType.TOOL_RESULT,
                    tool_use_id: toolCall.id,
                    content: {
                        type: McpContentType.TEXT,
                        text: bare ? (error instanceof Error ? error.message : String(error))
                            : `Tool execution failed: ${error instanceof Error ? error.message : String(error)}`
                    } as McpTextContent
                };
                allToolResults.push(errorResult);

                // DEFERRED: Add error context AFTER tool results to maintain conversation structure
                // Using 'user' role instead of 'assistant' to avoid consecutive assistant messages
                deferredFeedbackMessages.push({
                    role: 'user',
                    content: `⚠️ Tool execution error for ${toolCall.name}: ${error instanceof Error ? error.message : String(error)}`,
                    metadata: {
                        toolName: toolCall.name,
                        input: toolCall.input,
                        error: error instanceof Error ? error.message : String(error),
                        timestamp: Date.now()
                    }
                });
            }
        } // End of for loop
        
        // NOW add all deferred feedback messages AFTER tool results are complete
        // This maintains proper conversation structure: assistant(tool_calls) → tool → ... → user
        for (const feedbackMsg of bare ? [] : deferredFeedbackMessages) {
            if (!isCurrent()) return { taskComplete: false, toolResults: [] };
            await this.memoryManager.addConversationMessage(feedbackMsg);
        }
        
        // Return all collected results
        return { taskComplete: anyTaskComplete, toolResults: allToolResults };
    }

    /**
     * Get contextual tools using helper
     */
    private getContextualTools(conversationHistory: ConversationMessage[], allTools: any[]): any[] {
        const context: LegacyAgentContext = {
            agentId: this.agentId,
            currentTask: this.currentTask ?? undefined,
            disableToolGatekeeping: this.disableToolGatekeeping,
            allowedTools: this.modelConfig.allowedTools  // Pass allowedTools from agent config
        };

        return ToolHelpers.getContextualTools(conversationHistory, allTools, context, this.modelLogger);
    }

    /**
     * Get minimal tools for post-tool-execution feedback (just essential tools)
     */
    private getMinimalToolsForFeedback(allTools: any[]): any[] {
        // SOLUTION 2: Exclude ALL messaging tools from feedback to prevent spam
        const messagingTools = [
            'messaging_send',
            'messaging_broadcast', 
            'agent_coordinate',
            'message_send',
            'send_message',
            'broadcast_message',
            'agent_message',
            'channel_message'
        ];
        
        // Return only essential non-messaging tools
        // This prevents re-prompting with messaging tools after they've been used
        return allTools.filter(tool => {
            const toolName = tool.name || tool.function?.name || '';
            // Keep task_complete but exclude all messaging tools
            if (messagingTools.includes(toolName)) {
                return false;
            }
            // Include essential tools like task_complete and tool discovery
            return ['task_complete', 'tools_recommend', 'tools_discover'].includes(toolName);
        });
    }

    /**
     * Get available tools for generation
     */
    private getAvailableToolsForGeneration(tools?: any[]): any[] {
        if (tools && tools.length > 0) {
            return tools;
        }

        if (!this.toolService?.isLoaded()) {
            throw new Error('ToolService not loaded - tools required for operation');
        }

        const availableTools = this.toolService.getCachedTools() || [];
        if (availableTools.length === 0) {
            throw new Error('No cached tools available - critical failure');
        }

        return availableTools;
    }

    /**
     * Provide immediate tool feedback when targeted by other agents
     */
    private async provideImmediateToolFeedback(
        fromAgentId: string, 
        toolName: string, 
        toolData: any, 
        toolType: string
    ): Promise<string> {
        // Guard: Skip immediate feedback if no active task or task already completed
        if (!this.taskExecutionManager.hasActiveTask() || this.taskCompleted) {
            return 'Task already completed - no further feedback needed.';
        }
        if (this.modelConfig.promptMode === 'bare') return this.generateResponse();
        
        const generation = this.taskExecutionManager.getExecutionGeneration();
        const task = this.currentTask;
        try {
            const availableTools = this.getAvailableToolsForGeneration();
            const contextualTools = this.getContextualTools(
                this.memoryManager.getConversationHistory(),
                availableTools
            );

            // Get the last message which should be the incoming message
            const conversationHistory = this.memoryManager.getConversationHistory();
            const currentIncomingMessage = conversationHistory[conversationHistory.length - 1];
            
            // Generate structured prompt with explicit current message
            const structuredPrompt = await this.generateStructuredConversationPromptWithCurrentMessage(
                conversationHistory,
                currentIncomingMessage
            );
            
            if (generation !== this.taskExecutionManager.getExecutionGeneration() || task !== this.currentTask) return '';

            // Generate response using the structured prompt
            // Convert structured prompt array to string for generateResponse
            const promptText = structuredPrompt[0]?.content || '';
            return await this.generateResponse(promptText, contextualTools, undefined);
        } catch (error) {
            this.modelLogger.error(`❌ Error providing immediate tool feedback: ${error}`);
            throw error;
        }
    }

    /**
     * Register a tool with the agent.
     *
     * @throws Error if the server rejects the registration or does not answer.
     *         This used to catch everything and return `false`, so a rejected tool
     *         looked identical to a tool that simply wasn't there.
     */
    public async registerTool(tool: McpTool): Promise<void> {
        await this.mcpClientManager.initializeMcpClient();

        // Convert McpTool to McpToolDefinition format expected by parent class
        const toolDefinition: McpToolDefinition = {
            name: tool.name,
            description: tool.description,
            inputSchema: tool.input_schema,
            enabled: true,
            metadata: {},
            handler: async () => {
                throw new Error('Tool execution must be handled via events');
            }
        };

        // Register server-side first; throws if the server rejects it.
        await super.registerTool(toolDefinition);

        // Then mirror it into the local MCP client manager.
        await this.mcpClientManager.registerTool(tool);
    }

    /**
     * Execute an MCP tool with enhanced LLM agent context
     */
    public async executeTool(
        toolName: string, input: Parameters<MxfClient['executeTool']>[1], channelId?: string, correlation: EventCorrelation = {}
    ): ReturnType<MxfClient['executeTool']> {
        const generation = this.taskExecutionManager.getExecutionGeneration();
        try {
            // Ensure MCP client is ready
            await this.mcpClientManager.initializeMcpClient();
            if (generation !== this.taskExecutionManager.getExecutionGeneration() || this.disconnecting) {
                throw new Error(`Cannot execute ${toolName}: agent execution stopped`);
            }
            
            // Use parent class proxy method
            const result = await super.executeTool(toolName, input, channelId, correlation);
            if (generation !== this.taskExecutionManager.getExecutionGeneration() || this.disconnecting) return result;
            
            // Track action locally for context building
            if (this.modelConfig.promptMode !== 'bare' && this.contextBuilder?.actionHistoryService) {
                // Build action description based on tool type
                let description = '';
                let metadata: any = {};
                
                if (toolName === 'messaging_send') {
                    const targetAgentId = input.agentId || input.targetAgentId || input.recipient;
                    const message = input.content || input.message || JSON.stringify(input);
                    description = message;
                    metadata = {
                        targetAgentId,
                        messageContent: message
                    };
                    
                    // Use structured message creation
                    const dialogueMessage = MxfStructuredPromptBuilder.createDialogueMessage(
                        'sent',
                        this.agentId,    // Who sent it (this agent)
                        targetAgentId,   // Who it was sent to
                        message
                    );
                    
                    // Ensure outgoing messages are NOT marked as current incoming
                    dialogueMessage.metadata = {
                        ...dialogueMessage.metadata,
                        isCurrentIncomingMessage: false,
                        sentAt: Date.now()
                    };
                    
                    // Add the clean dialogue message to conversation history
                    await this.memoryManager.addConversationMessage(dialogueMessage);
                } else if (toolName === 'task_complete') {
                    description = input.message || input.result || 'Task completed';
                } else if (toolName === 'tools_recommend') {
                    // For tools_recommend, extract tool names from the result
                    if (result?.recommendedTools && Array.isArray(result.recommendedTools)) {
                        const toolNames = result.recommendedTools
                            .map((tool: any) => tool.name || tool.tool || tool)
                            .filter((name: any) => typeof name === 'string');
                        description = toolNames.join(', ');
                    } else {
                        // Fallback to input if result not available yet
                        const tools = input.tools || input.recommendations || [];
                        description = Array.isArray(tools) ? tools.join(', ') : String(tools);
                    }
                } else {
                    // Generic description for other tools
                    description = input.message || input.description || JSON.stringify(input).substring(0, 100);
                }
                
                this.contextBuilder.actionHistoryService.trackAction({
                    timestamp: Date.now(),
                    agentId: this.agentId,
                    toolName,
                    description,
                    input,
                    result,
                    metadata
                });
            }
            
            return result;
            
        } catch (error) {
            // The caller gets the error and logs it: the task loop writes one line and
            // hands the error to the model. Logging it here too, at error level, wrote
            // every failed call twice, each copy with the whole message.
            if (!this.taskExecutionManager.hasActiveTask()) {
                this.logger.debug(`Tool execution skipped (task canceled): ${toolName}`);
            }

            // Do NOT add an assistant message here — the caller (handleToolExecutionWithHelpers)
            // already adds a proper tool_result error entry. Adding an assistant message here
            // creates consecutive assistant messages that corrupt the conversation structure
            // and cause LLM API calls to fail silently.

            throw error;
        }
    }

    /**
     * List available MCP tools with LLM agent filtering
     */
    public async listTools(channelId?: string, filter?: any): Promise<any[]> {
        try {
            await this.mcpClientManager.initializeMcpClient();
            return await super.listTools(channelId, filter);
        } catch (error) {
            this.modelLogger.error(`Failed to list tools: ${error}`);
            throw error;
        }
    }

    /**
     * Unregister an MCP tool.
     *
     * @throws Error if the server rejects the request or does not answer.
     *         This used to catch everything and return `false`.
     */
    public async unregisterTool(toolName: string, channelId?: string): Promise<void> {
        await super.unregisterTool(toolName, channelId);
        await this.mcpClientManager.unregisterTool(toolName);
    }

    /**
     * Generate a reflection from a completed plan and emit it as a control loop event
     * @param loopId - The control loop ID
     * @param plan - The completed plan to reflect on
     */
    async generateReflection(loopId: string, plan: Plan): Promise<void> {
        try {
            // Use the enhanced reflection service
            const reflection = reflectionService.generateReflection(plan);

            // Store reflection in agent memory if available
            if (this.apiService) {
                await this.addNote(`reflection:${reflection.id}`, reflection);
                this.modelLogger.debug(`Stored reflection in agent memory`);
            }
            
            // Emit reflection event
            const controlLoopReflectionData: ControlLoopSpecificData = {
                loopId: loopId,
                status: 'reflecting',
                reflection: reflection
            };
            
            const payload = createControlLoopEventPayload(
                Events.ControlLoop.REFLECTION_SUBMIT,
                this.agentId,
                this.config.channelId,
                controlLoopReflectionData
            );

            EventBus.client.emitOn(this.agentId, Events.ControlLoop.REFLECTION_SUBMIT, payload);
        } catch (error) {
            this.modelLogger.error(`Error generating reflection: ${error}`);
        }
    }

    /**
     * Context injection types with distinct formatting
     */
    private getContextTypeFormatting(type: 'conversation' | 'prompt' | 'tool' | 'task' | 'system'): { icon: string; label: string; guidance: string } {
        switch (type) {
            case 'conversation':
                return {
                    icon: '📊',
                    label: 'RECENT CONVERSATION CONTEXT',
                    guidance: '[This context is provided to help you understand recent activities and make informed decisions.]'
                };
            case 'prompt':
                return {
                    icon: '🎯',
                    label: 'CURRENT PROMPT',
                    guidance: '[This is the current user request or prompt that requires your attention.]'
                };
            case 'tool':
                return {
                    icon: '🔧',
                    label: 'TOOL RESULT',
                    guidance: '[This is the result from a recently executed tool call.]'
                };
            case 'task':
                return {
                    icon: '📋',
                    label: 'TASK ASSIGNMENT',
                    guidance: '[This is a task assignment that requires your immediate attention and action.]'
                };
            case 'system':
                return {
                    icon: '💭',
                    label: 'SYSTEM MESSAGE',
                    guidance: '[This is a system-level message providing important context or instructions.]'
                };
            default:
                return {
                    icon: '📊',
                    label: 'CONTEXT',
                    guidance: '[This context is provided for your reference.]'
                };
        }
    }

    /**
     * Inject context into conversation with specific type formatting
     */
    private injectContextIntoConversation(
        conversation: ConversationMessage[],
        content: string,
        type: 'conversation' | 'prompt' | 'tool' | 'task' | 'system',
        role: 'user' | 'system' = 'user'
    ): ConversationMessage[] {
        const conversationCopy = [...conversation];
        const formatting = this.getContextTypeFormatting(type);
        
        // Determine injection point based on type
        let injectionIndex: number;
        
        if (type === 'task') {
            // Tasks should be appended at the END of conversation for chronological ordering
            // This ensures subsequent task assignments appear after existing conversation
            injectionIndex = conversationCopy.length;
        } else {
            // Other types (system, prompt, tool, conversation) inject after last system message
            injectionIndex = 0;
            for (let i = conversationCopy.length - 1; i >= 0; i--) {
                if (conversationCopy[i].role === 'system') {
                    injectionIndex = i + 1;
                    break;
                }
            }
        }
        
        // Create context message with proper formatting for agent conversations
        const contextMessage: ConversationMessage = {
            id: `${type}-context-${Date.now()}`,
            role,
            content: `${formatting.icon} ${formatting.label}:\n${content}\n\n${formatting.guidance}`,
            timestamp: Date.now()
        };
        
        // Insert the context message at the determined index
        conversationCopy.splice(injectionIndex, 0, contextMessage);
        
        this.modelLogger.debug(`✅ ${formatting.label} injected into conversation context for agent ${this.agentId}`);
        return conversationCopy;
    }

    /**
     * Generate structured conversation prompt with clear sections matching user specification
     */
    private async generateStructuredConversationPrompt(conversationHistory: ConversationMessage[]): Promise<ConversationMessage[]> {
        // Build comprehensive structured prompt as ONE message
        const promptSections: string[] = [];

        // 1. Recent Actions Section
        const actionsSection = await this.formatRecentActionsSection();
        promptSections.push(actionsSection);

        // 2. Recent Reasoning Section (conditional - only appears if reasoning exists)
        const reasoningSection = this.formatReasoningSection();
        if (reasoningSection) {
            promptSections.push(reasoningSection);
        }

        // No conversation-history section: the LLM already receives the full conversation
        // as structured messages via the MCP client, so a text summary here would just
        // duplicate it.

        // 3. Current SystemLLM Insight Section (if available)
        const systemInsightSection = this.formatSystemInsightSection(conversationHistory);
        if (systemInsightSection) {
            promptSections.push(systemInsightSection);
        }

        // 5. Current Message Section
        const currentMessageSection = this.formatCurrentMessageSection(conversationHistory);
        if (currentMessageSection) {
            promptSections.push(currentMessageSection);
        }

        // Combine all sections into one comprehensive prompt
        const structuredPrompt = promptSections.join('\n\n\n');

        // Return as single conversation message
        return [{
            id: `structured-prompt-${Date.now()}`,
            role: 'user',
            content: structuredPrompt,
            timestamp: Date.now()
        }];
    }

    /**
     * Generate structured conversation prompt with explicit current message
     */
    private async generateStructuredConversationPromptWithCurrentMessage(
        conversationHistory: ConversationMessage[],
        currentMessage: ConversationMessage | null
    ): Promise<ConversationMessage[]> {
        // Build comprehensive structured prompt as ONE message
        const promptSections: string[] = [];

        // 1. Recent Actions Section
        const actionsSection = await this.formatRecentActionsSection();
        promptSections.push(actionsSection);

        // 2. Recent Reasoning Section (conditional - only appears if reasoning exists)
        const reasoningSection = this.formatReasoningSection();
        if (reasoningSection) {
            promptSections.push(reasoningSection);
        }

        // No conversation-history section: the LLM already receives the full conversation
        // as structured messages via the MCP client, so a text summary here would just
        // duplicate it.

        // 3. Current SystemLLM Insight Section (if available)
        const systemInsightSection = this.formatSystemInsightSection(conversationHistory);
        if (systemInsightSection) {
            promptSections.push(systemInsightSection);
        }

        // 5. Current Message Section (use the explicit current message)
        if (currentMessage) {
            const senderName = this.getMessageSenderName(currentMessage);
            const currentMessageSection = `## Current Message\n[${senderName}]: ${currentMessage.content}`;
            promptSections.push(currentMessageSection);
        }

        // Combine all sections into one comprehensive prompt
        const structuredPrompt = promptSections.join('\n\n\n');

        // Return as single conversation message
        return [{
            id: `structured-prompt-${Date.now()}`,
            role: 'user',
            content: structuredPrompt,
            timestamp: Date.now()
        }];
    }

    /**
     * Format recent actions section.
     *
     * Reads from the same MxfActionHistoryService instance that executeTool() writes to
     * (`contextBuilder.actionHistoryService`). This used to do
     * `new MxfActionHistoryService()` and read from a brand-new, per-instance Map that
     * was necessarily empty — so "Your Recent Actions" was always "None", no matter how
     * many tools the agent had called. The old comment claiming the service "needs to be
     * instantiated, not singleton" had it exactly backwards.
     */
    private async formatRecentActionsSection(): Promise<string> {
        try {
            const actionHistory = await this.contextBuilder.actionHistoryService.getFormattedHistory(this.agentId, 10);

            if (!actionHistory || actionHistory === '(No recent actions)') {
                return '## Your Recent Actions\nNone';
            }

            // Parse and reformat action history into the required format
            const actionLines = actionHistory.split('\n')
                .filter(line => line.trim() && !line.startsWith('#'))
                .slice(0, 10)
                .map(line => line.startsWith('-') ? line : `- ${line}`);

            if (actionLines.length === 0) {
                return '## Your Recent Actions\nNone';
            }

            return `## Your Recent Actions\n${actionLines.join('\n')}`;
            
        } catch (error) {
            this.modelLogger.error(`Failed to format recent actions: ${error}`);
            return '## Your Recent Actions\nNone';
        }
    }

    /**
     * Format recent reasoning section (conditional - only appears if reasoning exists)
     */
    private formatReasoningSection(): string | null {
        if (this.recentReasoning.length === 0) {
            return null; // Section won't appear if no reasoning
        }
        
        const formattedReasoning = this.recentReasoning
            .map(r => `- ${r.content.substring(0, 200)}${r.truncated ? '...' : ''}`)
            .join('\n');
            
        return `## Recent LLM Reasoning\n${formattedReasoning}`;
    }

    /**
     * Format SystemLLM insight section
     */
    private formatSystemInsightSection(conversationHistory: ConversationMessage[]): string | null {
        // Look for ONLY ephemeral SystemLLM messages, NOT the static system prompt
        const systemInsights = conversationHistory
            .filter(msg => 
                // Only capture short SystemLLM notices, not the full system prompt
                (msg.content.includes('SYSTEM NOTICE') && msg.content.length < 500) ||
                (msg.content.includes('Circuit breaker activated')) ||
                (msg.content.includes('SystemLLM') && msg.content.length < 200) ||
                // Exclude the static system prompt (usually very long)
                (msg.role === 'system' && 
                 msg.content.length < 300 && 
                 !msg.content.includes('MXF Agent Operating Environment') &&
                 !msg.content.includes('CRITICAL CONTEXT') &&
                 !msg.content.includes('MANDATORY TOOL USAGE FORMAT'))
            )
            .slice(-3); // Last 3 system insights

        if (systemInsights.length === 0) {
            return null;
        }

        const insights = systemInsights.map(msg => 
            `[SystemLLM]: ${msg.content}`
        ).join('\n');

        return `## Current SystemLLM Insight\n${insights}`;
    }

    /**
     * Format current message section
     */
    private formatCurrentMessageSection(conversationHistory: ConversationMessage[]): string | null {
        // Find the message marked as the current incoming message
        const currentIncomingMessage = conversationHistory
            .filter(msg => 
                msg.metadata?.isCurrentIncomingMessage === true &&
                !msg.content.includes('📊') &&
                !msg.content.includes('🛠️') &&
                !msg.content.includes('⚡') &&
                !msg.content.includes('🎯') &&
                !msg.content.startsWith('## Your Recent Actions')
            )
            .slice(-1)[0]; // Get the most recent one

        if (!currentIncomingMessage) {
            return null;
        }

        const senderName = this.getMessageSenderName(currentIncomingMessage);
        
        return `## Current Message\n[${senderName}]: ${currentIncomingMessage.content}`;
    }

    /**
     * Get proper sender name for message attribution
     */
    private getMessageSenderName(msg: ConversationMessage): string {
        // For received messages, check fromAgentId first (who sent it TO this agent)
        if (msg.metadata?.fromAgentId) {
            return msg.metadata.fromAgentId;
        }
        
        // Check for originalAgentId (from StructuredPromptBuilder)
        if (msg.metadata?.originalAgentId) {
            return msg.metadata.originalAgentId;
        }
        
        // Check for agentId in metadata (for sent messages, this is the sender)
        if (msg.metadata?.agentId) {
            return msg.metadata.agentId;
        }
        
        // Check for sender information in metadata
        if (msg.metadata?.senderId) {
            return msg.metadata.senderId;
        }
        
        // CRITICAL: Check if content already has [agentId]: prefix (from convertConversationToMcp)
        const prefixMatch = msg.content.match(/^\[([^\]]+)\]:/);
        if (prefixMatch) {
            return prefixMatch[1]; // Extract agent ID from existing prefix
        }
        
        // Fallback to generic labels based on role only
        if (msg.role === 'assistant') {
            return this.agentId; // Assistant messages are from this agent
        } else if (msg.role === 'user') {
            // For external input messages with no metadata, attribute to receiving agent
            return `External-to-${this.agentId}`;
        } else if (msg.role === 'system') {
            return 'System';
        }
        
        return 'Unknown';
    }

    /**
     * Inject current prompt context (public method for external use)
     */
    public injectCurrentPrompt(conversation: ConversationMessage[], promptContent: string): ConversationMessage[] {
        return this.injectContextIntoConversation(conversation, promptContent, 'prompt', 'user');
    }

    /**
     * Inject tool result context (public method for external use)
     */
    public injectToolResult(conversation: ConversationMessage[], toolResult: string): ConversationMessage[] {
        return this.injectContextIntoConversation(conversation, toolResult, 'tool', 'user');
    }

    /**
     * Inject task assignment context (public method for external use)
     */
    public injectTaskAssignment(conversation: ConversationMessage[], taskContent: string): ConversationMessage[] {
        return this.injectContextIntoConversation(conversation, taskContent, 'task', 'system');
    }

    /**
     * Inject system message context (public method for external use)
     */
    public injectSystemMessage(conversation: ConversationMessage[], systemContent: string): ConversationMessage[] {
        return this.injectContextIntoConversation(conversation, systemContent, 'system', 'system');
    }

    /**
     * Set a new system prompt, replacing any existing one
     */
    public async setAgentConfigPrompt(agentConfigPrompt: string): Promise<void> {
        await this.systemPromptManager.setAgentConfigPrompt(agentConfigPrompt);
    }

    /**
     * Update LLM configuration parameters
     */
    public updateConfiguration(config: Partial<AgentConfig>): void {
        this.modelConfig = { ...this.modelConfig, ...config };
    }

    /**
     * Override updateAllowedTools to also update modelConfig and regenerate system prompt.
     * This ensures that when allowedTools changes dynamically (e.g., for phase-gated tools),
     * both the tools sent to LLM and the system prompt reflect the new allowed tools.
     */
    public async updateAllowedTools(tools: string[]): Promise<void> {
        // Call parent implementation (updates this.config and server)
        await super.updateAllowedTools(tools);

        // CRITICAL: Also update modelConfig which is used by task execution
        // Without this, getAllowedTools() callback returns stale allowedTools
        this.modelConfig.allowedTools = tools;

        // Regenerate system prompt with new allowed tools
        // The system prompt includes tool documentation, which should only show allowed tools
        try {
            await this.systemPromptManager.loadCompleteSystemPrompt();
            this.modelLogger.debug(`🔄 System prompt regenerated for ${tools.length} allowed tools`);
        } catch (error) {
            this.modelLogger.warn(`Failed to regenerate system prompt after tools update: ${error}`);
        }
    }

    /**
     * Enable or disable tool gatekeeping (for debugging purposes)
     */
    public setToolGatekeepingDisabled(disabled: boolean): void {
        this.disableToolGatekeeping = disabled;
    }

    /**
     * Check if tool gatekeeping is currently disabled
     */
    public isToolGatekeepingDisabled(): boolean {
        return this.disableToolGatekeeping;
    }

    /**
     * Create a simple hash of tool parameters to detect duplicate calls
     */
    private hashToolParams(params: any): string {
        try {
            // For simple comparison, just stringify and hash key fields
            const str = JSON.stringify(params);
            // Simple hash - not cryptographic, just for comparison
            let hash = 0;
            for (let i = 0; i < str.length; i++) {
                const char = str.charCodeAt(i);
                hash = ((hash << 5) - hash) + char;
                hash = hash & hash; // Convert to 32bit integer
            }
            return hash.toString();
        } catch {
            return 'unknown';
        }
    }

    /**
     * Record a call the circuit breaker let through.
     *
     * A refused call is not recorded: it did not run. Recording it kept the
     * window full after the agent had stopped repeating itself, and an agent
     * retrying a refused call every few seconds never got out.
     */
    private recordToolCall(toolName: string, iteration: number, paramsHash: string): void {
        const timestamp = Date.now();
        this.recentToolCalls.push({ toolName, timestamp, iteration, paramsHash });

        // Track consecutive calls to same tool, and whether the params are the same too
        if (this.lastToolName === toolName) {
            this.consecutiveSameToolCount++;
            this.consecutiveSameParamsCount = this.lastToolParamsHash === paramsHash
                ? this.consecutiveSameParamsCount + 1
                : 1;
        } else {
            this.lastToolName = toolName;
            this.consecutiveSameToolCount = 1;
            this.consecutiveSameParamsCount = 1;
        }
        this.lastToolParamsHash = paramsHash;

        // Clean up old entries outside the window
        this.recentToolCalls = this.recentToolCalls.filter(
            call => timestamp - call.timestamp <= this.CIRCUIT_BREAKER_WINDOW_MS
        );
    }

    /**
     * Decide, before a call runs, whether the circuit breaker refuses it.
     *
     * Every check is about this call — its tool and its arguments — counted
     * against the calls that ran. The window check used to refuse every call
     * while any tool+arguments pair was over the limit, so three identical
     * calls to one tool blocked all tools for 30 s.
     *
     * In task mode task_complete is never refused. It is the only way a task
     * ends cleanly, and refusing it turned a loop that had already stopped into
     * a failed task (Sentinel, 2026-10-12 and 10-13: runs that had finished their
     * work ended at the iteration limit with up to 517,608 input tokens). In
     * message mode it ends nothing and is checked like any other tool.
     *
     * @returns Why the call is refused and what is not, or null when it may run
     */
    private findStuckLoop(
        toolName: string,
        paramsHash: string,
        messageDriven: boolean
    ): { reason: string; remedy: string } | null {
        if (toolName === 'task_complete' && !messageDriven) {
            return null;
        }

        const isExemptTool = this.circuitBreakerExemptTools.includes(toolName);
        const sameTool = this.lastToolName === toolName;
        // The streaks this call would extend if it ran
        const consecutiveCalls = sameTool ? this.consecutiveSameToolCount + 1 : 1;
        const consecutiveSameParams = sameTool && this.lastToolParamsHash === paramsHash
            ? this.consecutiveSameParamsCount + 1
            : 1;
        const sameParamsRemedy = `Calling ${toolName} with different arguments, or calling another tool, is not blocked.`;
        const sameToolRemedy = `Calling another tool is not blocked; ${toolName} can run again after another tool has run.`;

        // Check #1b: the same tool many times in a row, even with different
        // arguments (exempt tools only when it is excessive: 50). Checked first:
        // when it applies, different arguments are refused too, and the remedy
        // has to say so.
        const sameToolLimit = isExemptTool ? 50 : this.MAX_CONSECUTIVE_SAME_TOOL_WITH_DIFFERENT_PARAMS;
        if (consecutiveCalls >= sameToolLimit) {
            return { reason: `it already ran ${consecutiveCalls - 1} times in a row`, remedy: sameToolRemedy };
        }

        // Check #1a: the same call over and over (exempt tools: 10 instead of 3)
        const sameParamsLimit = isExemptTool ? 10 : this.MAX_CONSECUTIVE_SAME_TOOL;
        if (consecutiveSameParams >= sameParamsLimit) {
            return {
                reason: `it already ran ${consecutiveSameParams - 1} times in a row with these arguments`,
                remedy: sameParamsRemedy
            };
        }

        // Check #2: the same call too often within the window, with other calls
        // in between. Exempt tools legitimately repeat and are skipped.
        if (!isExemptTool) {
            const now = Date.now();
            const ranInWindow = this.recentToolCalls.filter(call =>
                call.toolName === toolName &&
                call.paramsHash === paramsHash &&
                now - call.timestamp <= this.CIRCUIT_BREAKER_WINDOW_MS
            ).length;
            if (ranInWindow + 1 >= this.MAX_SAME_TOOL_CALLS) {
                return {
                    reason: `it already ran ${ranInWindow} times with these arguments in the last ${this.CIRCUIT_BREAKER_WINDOW_MS / 1000} s`,
                    remedy: sameParamsRemedy
                };
            }
        }

        return null;
    }

    /**
     * Get circuit breaker statistics
     */
    public getCircuitBreakerStats(): {
        recentToolCallsCount: number;
        stuckLoopDetections: number;
        toolCallFrequency: Record<string, number>;
    } {
        const now = Date.now();
        const recentCalls = this.recentToolCalls.filter(
            call => now - call.timestamp <= this.CIRCUIT_BREAKER_WINDOW_MS
        );
        
        const frequency = recentCalls.reduce((acc, call) => {
            acc[call.toolName] = (acc[call.toolName] || 0) + 1;
            return acc;
        }, {} as Record<string, number>);
        
        return {
            recentToolCallsCount: recentCalls.length,
            stuckLoopDetections: this.stuckLoopDetections,
            toolCallFrequency: frequency
        };
    }

    /**
     * Reset circuit breaker state for new task
     * Called when a new task starts to give the agent a fresh context
     */
    private resetCircuitBreaker(): void {
        this.recentToolCalls = [];
        this.lastToolName = null;
        this.lastToolParamsHash = null;
        this.consecutiveSameToolCount = 0;
        this.consecutiveSameParamsCount = 0;
        // Note: Don't reset stuckLoopDetections - keep it for debugging/monitoring
    }

    // Service getters for advanced usage and testing
    
    public getEventHandlerService(): MxfEventHandlerService {
        return this.eventHandlerService;
    }

    public getSystemPromptManager(): MxfSystemPromptManager {
        return this.systemPromptManager;
    }

    public getMemoryManager(): MxfMemoryManager {
        return this.memoryManager;
    }

    public getTaskExecutionManager(): MxfTaskExecutionManager {
        return this.taskExecutionManager;
    }

    public getMcpClientManager(): MxfMcpClientManager {
        return this.mcpClientManager;
    }

    /**
     * Store LLM reasoning data in memory for conversation prompts
     */
    private storeReasoningInMemory(reasoningData: any): void {
        try {
            const reasoning = {
                content: reasoningData.reasoning || reasoningData.content || 'No reasoning content',
                timestamp: Date.now(),
                truncated: (reasoningData.reasoning || reasoningData.content || '').length > 500
            };
            
            // Add to front of array (most recent first)
            this.recentReasoning.unshift(reasoning);
            
            // Keep only recent entries
            if (this.recentReasoning.length > this.MAX_REASONING_ENTRIES) {
                this.recentReasoning = this.recentReasoning.slice(0, this.MAX_REASONING_ENTRIES);
            }
            
            this.modelLogger.debug(`🧠 Stored reasoning in memory: ${reasoning.content.substring(0, 100)}${reasoning.truncated ? '...' : ''}`);
            
        } catch (error) {
            this.modelLogger.error(`Failed to store reasoning in memory: ${error}`);
        }
    }

    /**
     * Handle an aggregated message batch from the message aggregator
     */
    private async handleAggregatedMessage(fromAgents: string[], aggregatedContent: string): Promise<void> {
        // CRITICAL: Check if agent has active task AND has not completed it
        const currentTask = this.currentTask;
        const generation = this.taskExecutionManager.getExecutionGeneration();
        const hasActiveTask = this.taskExecutionManager.hasActiveTask();
        
        // Skip aggregated message processing if:
        // 1. No active task, OR
        // 2. Task has been completed
        if (!hasActiveTask || this.taskCompleted) {
            return;
        }
        
        // Add the aggregated message to conversation
        await this.memoryManager.addConversationMessage({
            role: 'user',
            content: aggregatedContent,
            metadata: {
                type: 'aggregated_messages',
                fromAgents,
                aggregatedAt: Date.now()
            }
        });

        if (generation !== this.taskExecutionManager.getExecutionGeneration() || currentTask !== this.currentTask) return;

        // Generate response to all aggregated messages with proper task context
        try {
            const availableTools = this.getAvailableToolsForGeneration();
            const contextualTools = this.getContextualTools(
                this.memoryManager.getConversationHistory(),
                availableTools
            );
            
            // If there's an active task, include task context in the response
            let taskPrompt = undefined;
            if (hasActiveTask && currentTask) {
                taskPrompt = `Continue working on your assigned task: ${currentTask.title}. Process the aggregated messages above and continue with your task execution.`;
            }

            await this.generateResponse(undefined, contextualTools, taskPrompt);
        } catch (error) {
            this.modelLogger.error(`Failed to process aggregated messages: ${error}`);
            throw error;
        }
    }

    /**
     * Check if an incoming message should be aggregated instead of processed immediately
     */
    public tryAggregateMessage(fromAgent: string, content: string): boolean {
        if (!this.messageAggregator) {
            return false; // No aggregation enabled
        }
        
        // Add message to aggregator buffer
        this.messageAggregator.addMessage(fromAgent, content);
        return true; // Message was aggregated
    }

    /**
     * Disconnect and clean up every service and subscription this agent owns.
     *
     * The agent-level subscriptions and the setup guard are both reset, so a later
     * connect() rebuilds them exactly once rather than stacking a second set.
     */
    public async disconnect(): Promise<void> {
        // From here on a turn that is still finishing ends quietly (see the catch
        // in generateResponse) and a task_complete answer that arrives late is
        // still the real completion, not a duplicate.
        this.disconnecting = true;
        this.agentSessionInitialized = false;
        this.messageActivations.stop();

        // Cleanup message aggregator
        if (this.messageAggregator) {
            this.messageAggregator.cleanup();
        }

        // Drop the LLM_REASONING / TASK_ASSIGNED subscriptions and re-arm the guard
        this.agentSubscriptions.forEach(sub => sub.unsubscribe());
        this.agentSubscriptions = [];
        this.agentListenersSetup = false;

        // Cleanup user input pause gate subscriptions and resolve any pending pause
        for (const sub of this.userInputPauseSubscriptions) {
            sub.unsubscribe();
        }
        this.userInputPauseSubscriptions = [];
        this.activeUserInputRequestIds.clear();
        if (this.userInputPauseResolve) {
            this.userInputPauseResolve();
            this.userInputPausePromise = null;
            this.userInputPauseResolve = null;
        }

        // Cleanup services
        this.eventHandlerService?.cleanup();
        this.taskExecutionManager?.cleanup();
        await this.mcpClientManager?.cleanup();

        // Let queued memory saves and search-index requests finish while the
        // socket is still up, then stop indexing so nothing is queued against a
        // closing connection. A consumer that disconnects as soon as it sees
        // task:completed used to close the socket under the save of the
        // task_complete tool result that the task's own turn was still awaiting;
        // the turn then reported the finished task as failed into the closed socket.
        if (this.memoryManager) {
            try {
                await this.memoryManager.flushPersistence();
            } catch (error) {
                this.modelLogger.error(
                    'Could not persist queued memory before disconnect: ' +
                    `${error instanceof Error ? error.message : String(error)}`
                );
            }
            // A message stored from here on (a task_complete result whose round
            // trip outlasted this call) stays in working memory; no save is queued
            // against the closing connection, where it could only fail.
            this.memoryManager.stopPersistence('agent disconnecting');
            await this.memoryManager.flushIndexQueue();
            this.memoryManager.stopIndexing('agent disconnecting');
        }

        // Call parent disconnect
        await super.disconnect();
    }
}
