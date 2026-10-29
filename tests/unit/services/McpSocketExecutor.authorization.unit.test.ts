import { firstValueFrom, of } from 'rxjs';

const mockHandler = jest.fn();
const mockGetAgent = jest.fn();
const mockGetChannelAllowedTools = jest.fn();
const mockListTools = jest.fn();
const mockEventHandlers = new Map<string, (payload: unknown) => void>();
const mockEventEmit = jest.fn();
let mockHybridRegistry: { resolveToolForChannel: jest.Mock } | null = null;

// These suites isolate authorization/result semantics; admitted audit ordering
// is exercised with the real persistence service in its drain regression suite.
jest.mock('../../../src/server/services/ToolExecutionPersistenceService', (): object => ({
    ToolExecutionPersistenceService: {
        getInstance: (): object => ({
            recordToolCallStart: async (): Promise<void> => {},
            recordToolCallComplete: async (): Promise<void> => {},
            recordToolCallError: async (): Promise<void> => {}
        })
    }
}));

jest.mock('@mxf-dev/core/utils/Logger', () => ({
    Logger: class MockLogger {
        error = jest.fn();
        warn = jest.fn();
        info = jest.fn();
        debug = jest.fn();
        trace = jest.fn();
        child(): this { return this; }
    }
}));

jest.mock('@mxf-dev/core/utils/validation', (): object => ({
    createStrictValidator: (): {
        assertIsNonEmptyString: jest.Mock;
        assertIsObject: jest.Mock;
        assertIsFunction: jest.Mock;
        assertIsBoolean: jest.Mock;
    } => ({
        assertIsNonEmptyString: jest.fn(),
        assertIsObject: jest.fn(),
        assertIsFunction: jest.fn(),
        assertIsBoolean: jest.fn()
    })
}));

jest.mock('@mxf-dev/core/events/EventBus', () => ({
    EventBus: {
        server: {
            on: jest.fn((eventName: string, handler: (payload: unknown) => void) => {
                mockEventHandlers.set(eventName, handler);
                return { unsubscribe: jest.fn() };
            }),
            emit: mockEventEmit
        }
    }
}));

jest.mock('@mxf-dev/core/schemas/EventPayloadSchema', () => ({
    createBaseEventPayload: jest.fn(),
    createMcpToolCallPayload: jest.fn(),
    createMcpToolErrorPayload: jest.fn(
        (type, agentId, channelId, data) => ({ type, agentId, channelId, data })
    ),
    createMcpToolResultPayload: jest.fn(
        (type, agentId, channelId, data) => ({ type, agentId, channelId, data })
    ),
    createMcpToolRegisterPayload: jest.fn()
}));

jest.mock('@mxf-dev/core/protocols/mcp/McpToolSchema', (): object => ({
    // Keep the real exports (ToolInputValidationError and friends); only
    // validation is stubbed to accept every input.
    ...(jest.requireActual('@mxf-dev/core/protocols/mcp/McpToolSchema') as object),
    validateToolInput: (_schema: unknown, input: unknown): {
        valid: boolean;
        coercedInput: unknown;
    } => ({
        valid: true,
        coercedInput: input
    })
}));

jest.mock('@mxf-dev/core/utils/ToolPaginationUtils', (): object => ({
    checkResultSize: (content: unknown): unknown => content
}));

jest.mock('@mxf-dev/core/utils/ParameterNormalizer', (): object => ({
    normalizeOrparParameters: (_toolName: string, input: unknown): unknown => input
}));

jest.mock('@mxf-dev/core/services/AutoCorrectionService', (): object => ({
    AutoCorrectionService: {
        getInstance: (): { attemptCorrection: jest.Mock; recordSuccessfulCall: jest.Mock } => ({
            attemptCorrection: jest.fn(),
            recordSuccessfulCall: jest.fn()
        })
    }
}));

jest.mock('../../../src/server/socket/services/AgentService', (): object => ({
    AgentService: {
        getInstance: (): { getAgent: typeof mockGetAgent } => ({
            getAgent: mockGetAgent
        })
    }
}));

jest.mock('../../../src/server/socket/services/McpService', (): object => ({
    McpService: {
        getInstance: (): { getChannelAllowedTools: typeof mockGetChannelAllowedTools } => ({
            getChannelAllowedTools: mockGetChannelAllowedTools
        })
    }
}));

jest.mock('../../../src/server/api/services/McpToolRegistry', () => ({
    McpToolRegistry: {
        getInstance: (): {
            listTools: typeof mockListTools;
            listToolsForChannel: typeof mockListTools;
        } => ({
            listTools: mockListTools,
            listToolsForChannel: mockListTools
        })
    }
}));

jest.mock('../../../src/server/mcp/services/HybridMcpRegistryAccess', (): object => ({
    getHybridMcpToolRegistry: (): typeof mockHybridRegistry => mockHybridRegistry
}));

import { McpSocketExecutor } from '../../../src/server/socket/services/McpSocketExecutor';
import { ToolAuthorizationError } from '../../../src/server/socket/services/ToolAuthorizationPolicy';
import { Events } from '@mxf-dev/core/events/EventNames';

const context = {
    requestId: 'request-1',
    agentId: 'agent-1',
    channelId: 'channel-1',
    authorization: {
        keyId: 'key-1',
        allowedTools: ['task_complete'] as string[] | undefined
    },
    data: {}
};

const makeTool = (name: string): {
    name: string;
    description: string;
    inputSchema: { type: string; properties: object };
    enabled: boolean;
    handler: typeof mockHandler;
} => ({
    name,
    description: `${name} description`,
    inputSchema: { type: 'object', properties: {} },
    enabled: true,
    handler: mockHandler
});

describe('McpSocketExecutor execution authorization', () => {
    const executor = McpSocketExecutor.getInstance();

    beforeEach(() => {
        jest.clearAllMocks();
        mockHybridRegistry = null;
        mockHandler.mockResolvedValue({ content: { type: 'text', data: 'ok' } });
        mockGetAgent.mockReturnValue({ agentId: context.agentId, allowedTools: ['task_complete'] });
        context.authorization = { keyId: 'key-1', allowedTools: ['task_complete'] };
        mockGetChannelAllowedTools.mockReturnValue([]);
        mockListTools.mockReturnValue(of([
            makeTool('task_complete'),
            makeTool('dangerous_tool')
        ]));
    });

    it('does not let another agent/channel delete a tool from the executor mirror', async () => {
        const ownedName = 'owned_dynamic_tool';
        await expect(firstValueFrom(executor.registerTool(
            ownedName,
            'Owned dynamic tool',
            { type: 'object', properties: {} },
            mockHandler,
            'owner-agent',
            'owner-channel'
        ))).resolves.toBe(true);

        await expect(firstValueFrom(executor.unregisterTool(
            ownedName,
            'attacker-agent',
            'attacker-channel'
        ))).rejects.toThrow('not owned');

        await expect(firstValueFrom(executor.unregisterTool(
            ownedName,
            'owner-agent',
            'owner-channel'
        ))).resolves.toBe(true);
    });

    it('keeps one authority per request and mirrors only owner-matched unregister success', async () => {
        const ownedName = 'mirrored_dynamic_tool';
        await expect(firstValueFrom(executor.registerTool(
            ownedName,
            'Mirrored dynamic tool',
            { type: 'object', properties: {} },
            mockHandler,
            'owner-agent',
            'owner-channel'
        ))).resolves.toBe(true);

        expect(mockEventHandlers.has(Events.Mcp.TOOL_REGISTER)).toBe(false);
        expect(mockEventHandlers.has(Events.Mcp.TOOL_LIST)).toBe(false);
        expect(mockEventHandlers.has(Events.Mcp.TOOL_UNREGISTER)).toBe(false);
        expect(mockEventHandlers.has(Events.Mcp.TOOL_CALL)).toBe(true);
        const resultHandler = mockEventHandlers.get(Events.Mcp.TOOL_UNREGISTERED);
        expect(resultHandler).toBeDefined();

        resultHandler!({
            agentId: 'attacker-agent',
            channelId: 'attacker-channel',
            data: { toolName: ownedName, success: true }
        });
        await expect(firstValueFrom(executor.registerTool(
            ownedName,
            'Mirrored dynamic tool',
            { type: 'object', properties: {} },
            mockHandler,
            'owner-agent',
            'owner-channel'
        ))).rejects.toThrow('already exists');

        resultHandler!({
            agentId: 'owner-agent',
            channelId: 'owner-channel',
            data: { toolName: ownedName, success: true }
        });
        await expect(firstValueFrom(executor.registerTool(
            ownedName,
            'Mirrored dynamic tool',
            { type: 'object', properties: {} },
            mockHandler,
            'owner-agent',
            'owner-channel'
        ))).resolves.toBe(true);
        await expect(firstValueFrom(executor.unregisterTool(
            ownedName,
            'owner-agent',
            'owner-channel'
        ))).resolves.toBe(true);
    });

    it('executes one EventBus tool call exactly once and emits one result', async () => {
        const callHandler = mockEventHandlers.get(Events.Mcp.TOOL_CALL);
        expect(callHandler).toBeDefined();

        await callHandler!({
            agentId: context.agentId,
            channelId: context.channelId,
            authorization: context.authorization,
            data: {
                toolName: 'task_complete',
                callId: 'call-one',
                arguments: {}
            }
        });
        expect(mockHandler).toHaveBeenCalledTimes(1);
        const results = mockEventEmit.mock.calls.filter(
            ([event, payload]) => event === Events.Mcp.TOOL_RESULT && payload.data.callId === 'call-one'
        );
        expect(results).toHaveLength(1);
    });

    it('rejects a request without exact credential authorization context', async () => {
        const unauthenticatedContext = { ...context, authorization: undefined };

        await expect(firstValueFrom(
            executor.executeTool('task_complete', {}, unauthenticatedContext)
        )).rejects.toThrow('credential-scoped tool policy');
        expect(mockHandler).not.toHaveBeenCalled();
    });

    it('treats an empty credential allowlist as allowing no tools', async () => {
        context.authorization.allowedTools = [];

        await expect(firstValueFrom(
            executor.executeTool('task_complete', {}, context)
        )).rejects.toBeInstanceOf(ToolAuthorizationError);
        expect(mockHandler).not.toHaveBeenCalled();
    });

    it('defaults an undefined credential allowlist to core tools only', async () => {
        context.authorization.allowedTools = undefined;

        await expect(firstValueFrom(
            executor.executeTool('task_complete', {}, context)
        )).resolves.toMatchObject({ content: { data: 'ok' } });

        await expect(firstValueFrom(
            executor.executeTool('dangerous_tool', {}, context)
        )).rejects.toBeInstanceOf(ToolAuthorizationError);
        expect(mockHandler).toHaveBeenCalledTimes(1);
    });

    it('enforces an explicit credential allowlist', async () => {
        context.authorization.allowedTools = ['dangerous_tool'];

        await expect(firstValueFrom(
            executor.executeTool('dangerous_tool', {}, context)
        )).resolves.toMatchObject({ content: { data: 'ok' } });

        await expect(firstValueFrom(
            executor.executeTool('task_complete', {}, context)
        )).rejects.toBeInstanceOf(ToolAuthorizationError);
        expect(mockHandler).toHaveBeenCalledTimes(1);
    });

    it('does not let a higher-grant key in another channel broaden this credential', async () => {
        const lowCredential = {
            ...context,
            channelId: 'channel-1',
            authorization: { keyId: 'key-low', allowedTools: ['task_complete'] }
        };
        const highCredential = {
            ...context,
            channelId: 'channel-2',
            authorization: { keyId: 'key-high', allowedTools: ['dangerous_tool'] }
        };
        mockGetChannelAllowedTools.mockReturnValue([]);

        await expect(firstValueFrom(
            executor.executeTool('dangerous_tool', {}, highCredential)
        )).resolves.toMatchObject({ content: { data: 'ok' } });
        await expect(firstValueFrom(
            executor.executeTool('dangerous_tool', {}, lowCredential)
        )).rejects.toBeInstanceOf(ToolAuthorizationError);
        expect(mockHandler).toHaveBeenCalledTimes(1);
    });

    it('denies self-claimed shell execution before the handler can read server secrets', async () => {
        const previous = process.env.MXF_UNSAFE_HOST_TOOLS_ENABLED;
        delete process.env.MXF_UNSAFE_HOST_TOOLS_ENABLED;
        context.authorization.allowedTools = ['shell_execute'];
        mockListTools.mockReturnValue(of([makeTool('shell_execute')]));

        await expect(firstValueFrom(executor.executeTool(
            'shell_execute',
            { command: 'cat .env' },
            context
        ))).rejects.toThrow('privileged host capability');
        expect(mockHandler).not.toHaveBeenCalled();

        if (previous === undefined) {
            delete process.env.MXF_UNSAFE_HOST_TOOLS_ENABLED;
        } else {
            process.env.MXF_UNSAFE_HOST_TOOLS_ENABLED = previous;
        }
    });

    it('applies a nonempty channel allowlist as an additional restriction', async () => {
        context.authorization.allowedTools = ['task_complete', 'dangerous_tool'];
        mockGetChannelAllowedTools.mockReturnValue(['task_complete']);

        await expect(firstValueFrom(
            executor.executeTool('dangerous_tool', {}, context)
        )).rejects.toThrow("not authorized in channel 'channel-1'");

        await expect(firstValueFrom(
            executor.executeTool('task_complete', {}, context)
        )).resolves.toMatchObject({ content: { data: 'ok' } });
        expect(mockHandler).toHaveBeenCalledTimes(1);
    });

    it('treats an empty channel allowlist as no additional restriction', async () => {
        context.authorization.allowedTools = ['dangerous_tool'];
        mockGetChannelAllowedTools.mockReturnValue([]);

        await expect(firstValueFrom(
            executor.executeTool('dangerous_tool', {}, context)
        )).resolves.toMatchObject({ content: { data: 'ok' } });
    });

    it('fails closed when channel policy has not been hydrated', async () => {
        context.authorization.allowedTools = ['dangerous_tool'];
        mockGetChannelAllowedTools.mockReturnValue(undefined);

        await expect(firstValueFrom(
            executor.executeTool('dangerous_tool', {}, context)
        )).rejects.toThrow("policy for channel 'channel-1' has not been loaded");
        expect(mockHandler).not.toHaveBeenCalled();
    });

    it('authorizes external tools against either raw or canonical names', async () => {
        const canonicalName = 'channel-1:server__fetch_news';
        const externalTool = {
            ...makeTool(canonicalName),
            externalToolName: 'fetch_news'
        };
        mockHybridRegistry = {
            resolveToolForChannel: jest.fn(() => externalTool)
        };
        mockListTools.mockReturnValue(of([externalTool]));
        context.authorization.allowedTools = [canonicalName];
        mockGetChannelAllowedTools.mockReturnValue(['fetch_news']);

        await expect(firstValueFrom(
            executor.executeTool('fetch_news', {}, context)
        )).resolves.toMatchObject({ content: { data: 'ok' } });
        expect(mockHandler).toHaveBeenCalledTimes(1);
    });
});

describe('McpSocketExecutor unknown tool names', () => {
    // Sentinel, 2026-09-24: GLM emitted calls named `cluster`, `agent` and `AI`
    // carrying task_complete's payload. Each was rejected as "not authorized",
    // which reads as "exists but forbidden", and the model never learned the
    // name was wrong. The registry decides whether a name exists; the policy
    // decides only whether an existing tool may be used.
    const executor = McpSocketExecutor.getInstance();

    beforeEach(() => {
        jest.clearAllMocks();
        mockHybridRegistry = null;
        mockHandler.mockResolvedValue({ content: { type: 'text', data: 'ok' } });
        context.authorization = { keyId: 'key-1', allowedTools: ['task_complete', 'agent_list'] };
        mockGetChannelAllowedTools.mockReturnValue([]);
        mockListTools.mockReturnValue(of([
            makeTool('task_complete'),
            makeTool('agent_list'),
            makeTool('dangerous_tool')
        ]));
    });

    it('reports a misspelled name as unknown, names the closest callable tool, and points to task_complete', async () => {
        await expect(firstValueFrom(
            executor.executeTool('task_compete', {}, context)
        )).rejects.toThrow(
            "Unknown tool 'task_compete': a tool by that name does not exist for agent 'agent-1' in channel 'channel-1'. " +
            'Closest available tools: task_complete. Call task_complete to finish the task.'
        );
        expect(mockHandler).not.toHaveBeenCalled();
    });

    it('suggests tools that share a name segment with the garbled name', async () => {
        await expect(firstValueFrom(
            executor.executeTool('agent', {}, context)
        )).rejects.toThrow('Closest available tools: agent_list.');
    });

    it('does not invent suggestions for a name unlike any callable tool', async () => {
        const failure = await firstValueFrom(executor.executeTool('cluster', {}, context)).catch((error: Error) => error);
        expect(failure).toBeInstanceOf(Error);
        expect((failure as Error).message).toBe(
            "Unknown tool 'cluster': a tool by that name does not exist for agent 'agent-1' in channel 'channel-1'. " +
            'Call task_complete to finish the task.'
        );
        expect((failure as Error).message).not.toContain('not authorized');
    });

    it('suggests only tools the credential and channel policy allow, and drops the task_complete pointer when it is not callable', async () => {
        context.authorization.allowedTools = ['dangerous_tool'];

        const failure = await firstValueFrom(executor.executeTool('task_compete', {}, context)).catch((error: Error) => error);
        expect((failure as Error).message).toBe(
            "Unknown tool 'task_compete': a tool by that name does not exist for agent 'agent-1' in channel 'channel-1'."
        );
    });

    it('keeps "not authorized" for a registered tool the credential does not grant', async () => {
        await expect(firstValueFrom(
            executor.executeTool('dangerous_tool', {}, context)
        )).rejects.toThrow("Tool 'dangerous_tool' is not authorized for agent 'agent-1'");
        expect(mockHandler).not.toHaveBeenCalled();
    });

    it('treats a raw external name the hybrid registry resolves as a registered tool', async () => {
        const canonicalName = 'channel-1:server__fetch_news';
        mockHybridRegistry = {
            resolveToolForChannel: jest.fn(() => ({ ...makeTool(canonicalName), externalToolName: 'fetch_news' }))
        };

        await expect(firstValueFrom(
            executor.executeTool('fetch_news', {}, context)
        )).rejects.toThrow("Tool 'fetch_news' is not authorized for agent 'agent-1'");
    });
});
