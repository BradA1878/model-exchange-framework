/**
 * MxfAgent's circuit breaker after the loop it stopped has stopped.
 *
 * Sentinel, 2026-10-12 and 10-13: the feed-watcher and classifier called
 * `sentinel_write_note` three times with the same arguments (the provider had
 * dropped `content`, so the server rejected each). The breaker was right to
 * stop that, but then it blocked every call the agent made, task_complete
 * included, until the three entries were 30 s old:
 *
 *   - a refused call was recorded like an executed one, so refusals kept the
 *     window full;
 *   - the window check blocked any call while any tool:arguments pair was over
 *     the limit, not just the call being checked;
 *   - task_complete was neither exempt nor special, and an agent retrying it
 *     every few seconds produced a task_complete pair that tripped on its own.
 *
 * Runs that had finished their work ended at the iteration limit instead
 * (cycles 2244, 2260, 2262, 2274, 2277; up to 517,608 input tokens each).
 *
 * The socket is faked at MxfService.socketEmit and answered through the
 * EventBus mock, so the real tool call path runs; Date.now is controlled so
 * the 30 s window can be crossed.
 */
import { Subscription } from 'rxjs';

const mockLoggerError = jest.fn();

jest.mock('@mxf-dev/core/utils/Logger', () => ({
    Logger: class {
        info = jest.fn(); warn = jest.fn(); error = mockLoggerError; debug = jest.fn();
    }
}));

type Handler = (payload: unknown) => void;

jest.mock('@mxf-dev/core/events/EventBus', () => {
    const handlers: Map<string, Handler[]> = new Map();
    const client = {
        on: jest.fn((event: string, handler: Handler) => {
            if (!handlers.has(event)) handlers.set(event, []);
            handlers.get(event)!.push(handler);
            return {
                unsubscribe: jest.fn(() => {
                    const list = handlers.get(event);
                    if (list) {
                        const index = list.indexOf(handler);
                        if (index > -1) list.splice(index, 1);
                    }
                })
            } as unknown as Subscription;
        }),
        off: jest.fn(),
        emit: jest.fn(),
        emitOn: jest.fn(),
        emitLocal: jest.fn(),
        registerSocket: jest.fn(),
        unregisterSocket: jest.fn(),
        setClientSocket: jest.fn(),
        isRegisteredSocketConnected: jest.fn(() => true),
        /** Deliver a server answer to whoever is listening, the way the socket would. */
        _dispatch: (event: string, payload: unknown): void => {
            [...(handlers.get(event) ?? [])].forEach(handler => handler(payload));
        },
        _reset: (): void => handlers.clear()
    };
    return { EventBus: { client } };
});

const mockSocketEmit = jest.fn();
jest.mock('@mxf-dev/sdk/services/MxfService', () => ({
    MxfService: jest.fn().mockImplementation(() => ({
        connect: jest.fn(),
        disconnect: jest.fn(),
        setAgentId: jest.fn(),
        isConnected: jest.fn(() => true),
        socketEmit: mockSocketEmit,
        getChannelConfig: jest.fn(() => ({})),
        getActiveAgents: jest.fn(() => []),
        onTaskCompleted: jest.fn(),
        onTaskFailed: jest.fn(),
        onTaskCancelled: jest.fn(),
        onTaskAssigned: jest.fn(),
        onTaskStarted: jest.fn(),
        onTaskProgressUpdated: jest.fn(),
        clearTaskEventCallbacks: jest.fn()
    }))
}));
jest.mock('@mxf-dev/sdk/handlers/MessageHandlers', () => ({
    MessageHandlers: jest.fn().mockImplementation(() => ({
        subscribeToChannel: jest.fn().mockResolvedValue(true),
        unsubscribeFromChannel: jest.fn().mockResolvedValue(true),
        sendChannelMessage: jest.fn().mockResolvedValue(true),
        sendDirectMessage: jest.fn(),
        updateMxpConfig: jest.fn(),
        cleanup: jest.fn()
    }))
}));

const tool = (name: string): object => ({
    name, description: name, inputSchema: { type: 'object', properties: {} }, enabled: true, providerId: 'internal', channelId: 'test-channel'
});
const cachedTools = [tool('task_complete'), tool('sentinel_write_note'), tool('sentinel_graph_add_entities')];
jest.mock('@mxf-dev/sdk/services/MxfToolService', () => ({
    MxfToolService: jest.fn().mockImplementation(() => ({
        loadTools: jest.fn().mockResolvedValue(cachedTools),
        reloadTools: jest.fn().mockResolvedValue(cachedTools),
        getCachedTools: jest.fn(() => cachedTools),
        cleanup: jest.fn()
    }))
}));

const mockSendWithContextStreaming = jest.fn();
jest.mock('@mxf-dev/sdk/managers/MxfMcpClientManager', () => ({
    MxfMcpClientManager: jest.fn().mockImplementation(() => ({
        initializeMcpClient: jest.fn().mockResolvedValue(undefined),
        sendWithContextStreaming: mockSendWithContextStreaming,
        registerTool: jest.fn(),
        unregisterTool: jest.fn(),
        cleanup: jest.fn().mockResolvedValue(undefined)
    }))
}));

const mockAddConversationMessage = jest.fn();
jest.mock('@mxf-dev/sdk/managers/MxfMemoryManager', () => ({
    MxfMemoryManager: jest.fn().mockImplementation(() => ({
        initialize: jest.fn().mockResolvedValue(undefined),
        addConversationMessage: mockAddConversationMessage,
        getConversationHistory: jest.fn(() => []),
        flushPersistence: jest.fn().mockResolvedValue(undefined),
        stopPersistence: jest.fn(),
        flushIndexQueue: jest.fn().mockResolvedValue(undefined),
        stopIndexing: jest.fn(),
        pendingIndexCount: jest.fn(() => 0)
    }))
}));
jest.mock('@mxf-dev/sdk/managers/MxfSystemPromptManager', () => ({
    MxfSystemPromptManager: jest.fn().mockImplementation(() => ({
        generateMinimalPrompt: jest.fn(() => 'system prompt'),
        updatePromptForTask: jest.fn().mockResolvedValue(undefined),
        loadCompleteSystemPrompt: jest.fn().mockResolvedValue(undefined),
        setAgentConfigPrompt: jest.fn().mockResolvedValue(undefined)
    }))
}));
jest.mock('@mxf-dev/sdk/services/MxfContextBuilder', () => ({
    MxfContextBuilder: jest.fn().mockImplementation(() => ({
        buildContext: jest.fn(async () => ({ systemPrompt: 'system prompt', messages: [], tools: [] })),
        actionHistoryService: undefined
    }))
}));
jest.mock('@mxf-dev/sdk/services/MxfEventHandlerService', () => ({
    MxfEventHandlerService: jest.fn().mockImplementation(() => ({
        initializeEventHandlers: jest.fn(),
        cleanup: jest.fn()
    }))
}));

import { EventBus } from '@mxf-dev/core/events/EventBus';
import { Events } from '@mxf-dev/core/events/EventNames';
import type { AgentConfig } from '@mxf-dev/core/interfaces/AgentInterfaces';
import { createMcpToolErrorPayload, type McpToolCallEventPayload } from '@mxf-dev/core/schemas/EventPayloadSchema';
import { MxfAgent } from '@mxf-dev/sdk/MxfAgent';
import { TaskHelper } from '@mxf-dev/sdk/services/internal/TaskHelper';

const CONFIG: AgentConfig = {
    agentId: 'feed-watcher',
    name: 'Feed Watcher',
    channelId: 'test-channel',
    keyId: 'key-1',
    secretKey: 'secret-1',
    host: 'localhost',
    port: 3001,
    secure: false,
    apiUrl: 'http://localhost:3001/api',
    apiKey: '',
    agentConfigPrompt: '',
    llmProvider: 'openrouter',
    model: 'test-model',
    maxIterations: 12
} as AgentConfig;

const dispatch = (EventBus.client as unknown as { _dispatch: (event: string, payload: unknown) => void })._dispatch;

interface Call { name: string; input: Record<string, unknown> }
/** One model turn: the call it makes and, optionally, the time (ms) it is made at. */
interface Step { call: Call; at?: number }

const NOTE_WITHOUT_CONTENT: Call = { name: 'sentinel_write_note', input: { agent: 'feed-watcher' } };
const ADD_ENTITIES: Call = { name: 'sentinel_graph_add_entities', input: { entities: ['BTC'] } };
const note = (content: string): Call => ({ name: 'sentinel_write_note', input: { agent: 'feed-watcher', content } });
const COMPLETE: Call = { name: 'task_complete', input: { summary: 'Wrote 3 signals and 2 graph entities' } };

let now = 0;

/** Play the steps as the model's turns; the last step repeats if the loop asks again. */
const playTurns = (steps: Step[]): void => {
    let turn = 0;
    mockSendWithContextStreaming.mockImplementation(async () => {
        const step = steps[Math.min(turn, steps.length - 1)];
        turn++;
        if (step.at !== undefined) now = step.at;
        return {
            content: [{ type: 'tool_use', id: `call-${turn}`, name: step.call.name, input: step.call.input }],
            model: 'test-model'
        };
    });
};

/**
 * Answer tool calls the way Sentinel's server did: a note without content and
 * a task_complete without a summary are rejected, everything else succeeds.
 */
const answerToolCalls = (): void => {
    mockSocketEmit.mockImplementation((eventName: string, payload: McpToolCallEventPayload) => {
        if (eventName !== Events.Mcp.TOOL_CALL) return;
        const { toolName, callId, arguments: args } = payload.data;
        const input = args as Record<string, unknown>;
        const rejection =
            toolName === 'sentinel_write_note' && typeof input.content !== 'string' ? 'content is required'
                : toolName === 'task_complete' && typeof input.summary !== 'string' ? 'summary is required'
                    : null;
        if (rejection) {
            dispatch(Events.Mcp.TOOL_ERROR, createMcpToolErrorPayload(
                Events.Mcp.TOOL_ERROR, CONFIG.agentId, CONFIG.channelId, { toolName, callId, error: rejection }
            ));
            return;
        }
        const data = toolName === 'task_complete'
            ? JSON.stringify({ status: 'task_completed', message: 'Task completed successfully', taskId: 'task-1' })
            : 'stored';
        dispatch(Events.Mcp.TOOL_RESULT, {
            type: Events.Mcp.TOOL_RESULT,
            agentId: CONFIG.agentId,
            channelId: CONFIG.channelId,
            timestamp: Date.now(),
            data: { toolName, callId, result: { type: 'text', data } }
        });
    });
};

/** The calls that reached the server, in order. */
const sentCalls = (): Call[] => mockSocketEmit.mock.calls
    .filter(call => call[0] === Events.Mcp.TOOL_CALL)
    .map(call => {
        const data = (call[1] as McpToolCallEventPayload).data;
        return { name: data.toolName, input: data.arguments as Record<string, unknown> };
    });

const stored = (role: string): string[] => mockAddConversationMessage.mock.calls
    .map(call => call[0] as { role: string; content: unknown })
    .filter(message => message.role === role && typeof message.content === 'string')
    .map(message => message.content as string);

const runTask = (agent: MxfAgent, extra: Record<string, unknown> = {}): Promise<unknown> => (agent as unknown as {
    taskExecutionManager: { executeTask: (request: unknown) => Promise<unknown> };
}).taskExecutionManager.executeTask({
    taskId: 'task-1',
    fromAgentId: 'scheduler',
    toAgentId: 'feed-watcher',
    title: 'Watch feeds',
    description: 'Write a note for each new signal',
    content: 'Write a note for each new signal',
    ...extra
});

const newAgent = (extra: Partial<AgentConfig> = {}): MxfAgent => {
    const agent = new MxfAgent({ ...CONFIG, ...extra });
    // The harness never connects; the socket is faked above.
    (agent as unknown as { isFullyConnected: boolean }).isFullyConnected = true;
    return agent;
};

describe('MxfAgent circuit breaker', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        (EventBus.client as unknown as { _reset: () => void })._reset();
        mockAddConversationMessage.mockResolvedValue(undefined);
        now = 1_000_000;
        jest.spyOn(Date, 'now').mockImplementation(() => now);
        // A run that hits the iteration limit reports the task failed and waits for
        // the server's answer; answer it, so a blocked task_complete fails the test
        // rather than hanging it.
        jest.spyOn(TaskHelper, 'failTask').mockResolvedValue(undefined as never);
        answerToolCalls();
    });
    afterEach(() => {
        jest.restoreAllMocks();
    });

    it('blocks the third identical call and then runs task_complete', async () => {
        playTurns([{ call: NOTE_WITHOUT_CONTENT }, { call: NOTE_WITHOUT_CONTENT }, { call: NOTE_WITHOUT_CONTENT }, { call: COMPLETE }]);

        await runTask(newAgent());

        expect(sentCalls()).toEqual([NOTE_WITHOUT_CONTENT, NOTE_WITHOUT_CONTENT, COMPLETE]);
        expect(mockSendWithContextStreaming).toHaveBeenCalledTimes(4);
        expect(TaskHelper.failTask).not.toHaveBeenCalled();
    });

    it('blocks the third identical call and then runs another tool with its own arguments', async () => {
        playTurns([
            { call: NOTE_WITHOUT_CONTENT }, { call: NOTE_WITHOUT_CONTENT }, { call: NOTE_WITHOUT_CONTENT },
            { call: ADD_ENTITIES }, { call: COMPLETE }
        ]);

        await runTask(newAgent());

        expect(sentCalls()).toEqual([NOTE_WITHOUT_CONTENT, NOTE_WITHOUT_CONTENT, ADD_ENTITIES, COMPLETE]);
    });

    it('does not count blocked retries, and allows the call again once its own entries are 30 s old', async () => {
        const start = 1_000_000;
        playTurns([
            { call: ADD_ENTITIES, at: start },
            { call: note('first'), at: start + 1_000 },
            { call: ADD_ENTITIES, at: start + 2_000 },
            { call: note('second'), at: start + 3_000 },
            // Third identical call inside 30 s: blocked, twice. The blocked calls
            // are not recorded, so they do not keep the window full.
            { call: ADD_ENTITIES, at: start + 4_000 },
            { call: note('third'), at: start + 5_000 },
            { call: ADD_ENTITIES, at: start + 6_000 },
            { call: note('fourth'), at: start + 31_000 },
            // Both calls that ran are now more than 30 s old.
            { call: ADD_ENTITIES, at: start + 32_500 },
            { call: COMPLETE, at: start + 33_000 }
        ]);

        await runTask(newAgent());

        expect(sentCalls()).toEqual([
            ADD_ENTITIES, note('first'), ADD_ENTITIES, note('second'),
            note('third'), note('fourth'), ADD_ENTITIES, COMPLETE
        ]);
    });

    it('never blocks task_complete, even repeated with the same arguments', async () => {
        const incomplete: Call = { name: 'task_complete', input: { details: { signals: 3 } } };
        playTurns([
            { call: incomplete }, { call: incomplete }, { call: incomplete }, { call: incomplete }, { call: COMPLETE }
        ]);

        await runTask(newAgent());

        expect(sentCalls()).toEqual([incomplete, incomplete, incomplete, incomplete, COMPLETE]);
    });

    it('tells the model what was blocked, why, what is not blocked, and that task_complete is not', async () => {
        playTurns([{ call: NOTE_WITHOUT_CONTENT }, { call: NOTE_WITHOUT_CONTENT }, { call: NOTE_WITHOUT_CONTENT }, { call: COMPLETE }]);

        await runTask(newAgent());

        const blocked = stored('tool').filter(content => content.includes('blocked by circuit breaker'));
        expect(blocked).toEqual([
            'Tool call blocked by circuit breaker: sentinel_write_note was not run because it already ran 2 times in a row ' +
            'with these arguments. Calling sentinel_write_note with different arguments, or calling another tool, is not blocked.'
        ]);
        const interventions = stored('user').filter(content => content.startsWith('SYSTEM INTERVENTION'));
        expect(interventions).toHaveLength(1);
        expect(interventions[0]).toContain('blocked your call to sentinel_write_note because it already ran 2 times in a row with these arguments');
        expect(interventions[0]).toContain('If the task is done, call task_complete: the circuit breaker never blocks it.');
        expect(interventions[0]).not.toContain('wait patiently');
        expect(mockLoggerError).toHaveBeenCalledWith(expect.stringMatching(
            /^CIRCUIT BREAKER ACTIVATED: blocked sentinel_write_note because it already ran 2 times in a row with these arguments \(detection #1\)\. Recent calls: /
        ));
    });

    it('does not point a contributor at task_complete when another agent completes the task', async () => {
        playTurns([{ call: NOTE_WITHOUT_CONTENT }, { call: NOTE_WITHOUT_CONTENT }, { call: NOTE_WITHOUT_CONTENT }, { call: COMPLETE }]);

        await runTask(newAgent(), { completionAgentId: 'lead-agent' });

        const interventions = stored('user').filter(content => content.startsWith('SYSTEM INTERVENTION'));
        expect(interventions).toHaveLength(1);
        expect(interventions[0]).toContain('blocked your call to sentinel_write_note');
        expect(interventions[0]).not.toContain('task_complete');
    });

    it('says another tool is needed when the same tool already ran 14 times in a row', async () => {
        // Thirteen calls with different arguments, then the thirteenth repeated
        // twice: the fifteenth call in a row is refused whatever its arguments,
        // so "use different arguments" would be wrong.
        const entities = (name: string): Call => ({ name: 'sentinel_graph_add_entities', input: { entities: [name] } });
        const steps: Step[] = [];
        for (let index = 1; index <= 13; index++) steps.push({ call: entities(`E${index}`) });
        steps.push({ call: entities('E13') }, { call: entities('E13') }, { call: COMPLETE });
        playTurns(steps);

        await runTask(newAgent({ maxIterations: 20 }));

        expect(sentCalls()).toHaveLength(15);
        expect(stored('tool').filter(content => content.includes('blocked by circuit breaker'))).toEqual([
            'Tool call blocked by circuit breaker: sentinel_graph_add_entities was not run because it already ran 14 times in a row. ' +
            'Calling another tool is not blocked; sentinel_graph_add_entities can run again after another tool has run.'
        ]);
    });
});
