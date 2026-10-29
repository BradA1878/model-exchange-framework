/**
 * McpSocketExecutor with a tool call whose input fails schema validation.
 *
 * Drives the real TOOL_CALL handler with the real validator
 * (validateToolInput / formatValidationError) and the real
 * AutoCorrectionService; only persistence, the registry, the event bus, and
 * pattern learning are faked.
 */
import { of } from 'rxjs';

const mockHandler = jest.fn();
const mockListTools = jest.fn();
const mockEventHandlers = new Map<string, (payload: unknown) => unknown>();
const mockEventEmit = jest.fn();

jest.mock('../../../src/server/services/ToolExecutionPersistenceService', (): object => ({
    ToolExecutionPersistenceService: {
        getInstance: (): object => ({
            recordToolCallStart: async (): Promise<void> => {},
            recordToolCallComplete: async (): Promise<void> => {},
            recordToolCallError: async (): Promise<void> => {}
        })
    }
}));

interface LogLine { level: string; context: string; message: string }
const mockLogLines: LogLine[] = [];
jest.mock('@mxf-dev/core/utils/Logger', () => ({
    Logger: class MockLogger {
        private readonly context: string;
        constructor(_level: string, context = '') {
            this.context = context;
        }
        private write(level: string, message: string): void {
            mockLogLines.push({ level, context: this.context, message });
        }
        error = (message: string): void => this.write('error', message);
        warn = (message: string): void => this.write('warn', message);
        info = (message: string): void => this.write('info', message);
        debug = (message: string): void => this.write('debug', message);
        trace = (message: string): void => this.write('trace', message);
    }
}));
jest.mock('@mxf-dev/core/events/EventBus', () => ({
    EventBus: {
        server: {
            on: jest.fn((eventName: string, handler: (payload: unknown) => unknown) => {
                mockEventHandlers.set(eventName, handler);
                return { unsubscribe: jest.fn() };
            }),
            emit: mockEventEmit
        }
    }
}));
jest.mock('@mxf-dev/core/schemas/EventPayloadSchema', () => ({
    createMcpToolErrorPayload: jest.fn(
        (type, agentId, channelId, data) => ({ type, agentId, channelId, data })
    ),
    createMcpToolResultPayload: jest.fn(
        (type, agentId, channelId, data) => ({ type, agentId, channelId, data })
    )
}));
jest.mock('@mxf-dev/core/services/ValidationPerformanceService', () => ({
    ValidationPerformanceService: { getInstance: (): object => ({}) }
}));
jest.mock('@mxf-dev/core/services/PatternLearningService', () => ({
    PatternLearningService: {
        getInstance: (): object => ({
            getEnhancedPatterns: jest.fn().mockResolvedValue({ successful: [], failed: [] }),
            getPatternRecommendations: jest.fn().mockResolvedValue([]),
            storeSuccessfulPattern: jest.fn().mockResolvedValue(undefined)
        })
    }
}));
jest.mock('../../../src/server/socket/services/McpService', (): object => ({
    McpService: { getInstance: (): object => ({ getChannelAllowedTools: (): string[] => [] }) }
}));
jest.mock('../../../src/server/api/services/McpToolRegistry', () => ({
    McpToolRegistry: {
        getInstance: (): object => ({ listTools: mockListTools, listToolsForChannel: mockListTools })
    }
}));
jest.mock('../../../src/server/mcp/services/HybridMcpRegistryAccess', (): object => ({
    getHybridMcpToolRegistry: (): null => null
}));

import { Events } from '@mxf-dev/core/events/EventNames';
import { AutoCorrectionService } from '@mxf-dev/core/services/AutoCorrectionService';
import { McpSocketExecutor } from '../../../src/server/socket/services/McpSocketExecutor';

const AGENT = 'feed-watcher';
const CHANNEL = 'channel-1';

const noteTool = {
    name: 'sentinel_write_note',
    description: 'Write a note',
    inputSchema: {
        type: 'object',
        properties: { agent: { type: 'string' }, content: { type: 'string' } },
        required: ['agent', 'content']
    },
    enabled: true,
    handler: mockHandler
};

interface EmittedEvent {
    type: string;
    data: { toolName: string; callId: string; result?: unknown; error?: string };
}

const emitted = (): EmittedEvent[] => mockEventEmit.mock.calls.map(call => call[1] as EmittedEvent);

let callNumber = 0;
const callTool = async (toolName: string, args: Record<string, unknown>): Promise<EmittedEvent> => {
    const handler = mockEventHandlers.get(Events.Mcp.TOOL_CALL) as ((payload: unknown) => Promise<void>) | undefined;
    expect(handler).toBeDefined();
    mockEventEmit.mockClear();
    await handler!({
        agentId: AGENT,
        channelId: CHANNEL,
        authorization: { keyId: 'key-1', allowedTools: [toolName] },
        data: { toolName, callId: `call-${++callNumber}`, arguments: args }
    });
    expect(emitted()).toHaveLength(1);
    return emitted()[0];
};

describe('McpSocketExecutor and the correction retry limit', () => {
    McpSocketExecutor.getInstance();
    const correction = AutoCorrectionService.getInstance();

    beforeEach(() => {
        jest.clearAllMocks();
        correction.clearCorrectionHistory();
        mockListTools.mockReturnValue(of([noteTool]));
        mockHandler.mockResolvedValue({ content: { type: 'text', data: 'noted' } });
    });

    it('corrects an agent\'s calls to a tool again once one of its calls to it has valid input', async () => {
        const missingContent = { agent: AGENT };
        const attempts = (): number => correction.getCorrectionStats().totalAttempts;

        // Three rejected calls use up the limit: each one gets a correction attempt.
        for (let index = 1; index <= 3; index++) {
            expect((await callTool('sentinel_write_note', missingContent)).type).toBe(Events.Mcp.TOOL_ERROR);
            expect(attempts()).toBe(index);
        }
        // The fourth gets none.
        expect((await callTool('sentinel_write_note', missingContent)).type).toBe(Events.Mcp.TOOL_ERROR);
        expect(attempts()).toBe(3);

        // A call with valid input runs the tool and ends the run of failures.
        expect((await callTool('sentinel_write_note', { agent: AGENT, content: 'Rates held.' })).type)
            .toBe(Events.Mcp.TOOL_RESULT);
        expect(mockHandler).toHaveBeenCalledTimes(1);

        // So the next rejected call gets a correction attempt again.
        expect((await callTool('sentinel_write_note', missingContent)).type).toBe(Events.Mcp.TOOL_ERROR);
        expect(attempts()).toBe(4);
    });

    it('does not start the count again for a call with valid input whose tool then fails', async () => {
        const missingContent = { agent: AGENT };
        const attempts = (): number => correction.getCorrectionStats().totalAttempts;
        for (let index = 1; index <= 4; index++) {
            await callTool('sentinel_write_note', missingContent);
        }
        expect(attempts()).toBe(3);

        // Valid input, but the tool reports a failure: the run of failed calls goes on.
        mockHandler.mockResolvedValueOnce({ content: { type: 'error', data: 'Notes store is read-only' }, metadata: { error: true } });
        expect((await callTool('sentinel_write_note', { agent: AGENT, content: 'Rates held.' })).type)
            .toBe(Events.Mcp.TOOL_ERROR);
        await callTool('sentinel_write_note', missingContent);
        expect(attempts()).toBe(3);

        // A call that succeeds ends it.
        expect((await callTool('sentinel_write_note', { agent: AGENT, content: 'Rates held.' })).type)
            .toBe(Events.Mcp.TOOL_RESULT);
        await callTool('sentinel_write_note', missingContent);
        expect(attempts()).toBe(4);
    });
});

/**
 * One rejected call wrote the tool's whole schema and the received input to
 * the error log four times on the server: "Tool validation failed",
 * "Auto-corrected parameters still invalid", "Auto-correction error", and
 * "Tool execution error for <tool>". For Sentinel's knowledge-graph tools that
 * was 250 to 410 lines per rejection; on 2026-09-23 one rejection hit
 * Railway's 500 lines/s limit and ordinary run output was dropped. The model
 * still needs the full text, so it still gets it.
 */
describe('McpSocketExecutor logs a rejected tool call once', () => {
    McpSocketExecutor.getInstance();
    const correction = AutoCorrectionService.getInstance();

    const edgeProperties = {
        source: { type: 'string', description: 'Entity the edge starts at' },
        target: { type: 'string', description: 'Entity the edge ends at' },
        type: { type: 'string', enum: ['supports', 'refutes', 'mentions'] },
        properties: { type: 'object', description: 'Edge attributes' }
    };
    const edgesTool = {
        name: 'sentinel_graph_add_edges',
        description: 'Add edges to the knowledge graph',
        inputSchema: {
            type: 'object',
            properties: {
                edges: {
                    type: 'array',
                    items: { type: 'object', properties: edgeProperties, required: ['source', 'target', 'type'] }
                }
            },
            required: ['edges']
        },
        enabled: true,
        handler: mockHandler
    };
    const summaryTool = {
        name: 'sentinel_write_summary',
        description: 'Write a summary',
        inputSchema: {
            type: 'object',
            properties: { summary: { type: 'string', maxLength: 20 } },
            required: ['summary']
        },
        enabled: true,
        handler: mockHandler
    };
    // From the second edge on, the edge objects are never closed (2026-10-28).
    const MALFORMED_EDGES =
        '[{"source":"a","target":"b","type":"supports","properties":{"weight":0.8}},' +
        '{"source":"b","target":"c","type":"supports","properties":{"weight":0.5},' +
        '{"source":"c","target":"d","type":"refutes","properties":{"weight":0.3}]';

    const lines = (level: string): LogLine[] => mockLogLines.filter(line => line.level === level);
    const mentioningSchema = (): LogLine[] => mockLogLines.filter(line => line.message.includes('Expected schema'));

    beforeEach(() => {
        jest.clearAllMocks();
        mockLogLines.length = 0;
        correction.clearCorrectionHistory();
        mockListTools.mockReturnValue(of([noteTool, edgesTool, summaryTool]));
        mockHandler.mockResolvedValue({ content: { type: 'text', data: 'stored' } });
    });

    it('writes one error line naming the tool, the agent, and the error, and the full text once at debug', async () => {
        const answer = await callTool('sentinel_graph_add_edges', { edges: MALFORMED_EDGES });

        // The model still gets everything: the errors, the schema, and its input.
        expect(answer.type).toBe(Events.Mcp.TOOL_ERROR);
        expect(answer.data.error).toMatch(/^❌ Invalid input for tool "sentinel_graph_add_edges": \/edges\/0 must be object\n/);
        expect(answer.data.error).toContain('Expected schema:');
        expect(answer.data.error).toContain('Received input:');
        expect(answer.data.error).toContain('Entity the edge starts at');

        expect(lines('error')).toEqual([{
            level: 'error',
            context: 'McpSocketExecutor',
            message: `Tool input rejected: sentinel_graph_add_edges (agent ${AGENT}, channel ${CHANNEL}): /edges/0 must be object`
        }]);
        expect(mentioningSchema()).toEqual([expect.objectContaining({ level: 'debug', context: 'McpSocketExecutor' })]);
        expect(mentioningSchema()[0].message).toContain(answer.data.error);
    });

    it('names the first three errors and counts the rest', async () => {
        await callTool('sentinel_graph_add_edges', { edges: ['a', 'b', 'c', 'd', 'e'] });

        expect(lines('error').map(line => line.message)).toEqual([
            `Tool input rejected: sentinel_graph_add_edges (agent ${AGENT}, channel ${CHANNEL}): ` +
            '/edges/0 must be object; /edges/1 must be object; /edges/2 must be object (+2 more)'
        ]);
    });

    it('runs a call that auto-correction fixes and writes one info line, no error', async () => {
        // An object sent for a string field: type_mismatch stringifies it.
        const answer = await callTool('sentinel_write_note', { agent: AGENT, content: { rates: 'held' } });

        expect(answer.type).toBe(Events.Mcp.TOOL_RESULT);
        expect(mockHandler).toHaveBeenCalledWith({ agent: AGENT, content: '{"rates":"held"}' }, expect.anything());
        expect(lines('error')).toEqual([]);
        expect(lines('info').filter(line => line.message.startsWith('Auto-corrected'))).toEqual([{
            level: 'info',
            context: 'McpSocketExecutor',
            message: `Auto-corrected input for sentinel_write_note (agent ${AGENT}, strategy type_mismatch): /content must be string`
        }]);
        expect(mentioningSchema().map(line => line.level)).toEqual(['debug']);
    });

    it('writes one error line when the corrected input is still invalid', async () => {
        // type_mismatch stringifies the object, and the string is still too long.
        const answer = await callTool('sentinel_write_summary', { summary: { verdict: 'hold', reason: 'rates unchanged' } });

        expect(answer.type).toBe(Events.Mcp.TOOL_ERROR);
        // The model gets the rejection of what it sent, not of the correction.
        expect(answer.data.error).toMatch(/^❌ Invalid input for tool "sentinel_write_summary": \/summary must be string\n/);
        expect(mockHandler).not.toHaveBeenCalled();
        expect(lines('error').map(line => line.message)).toEqual([
            `Tool input rejected: sentinel_write_summary (agent ${AGENT}, channel ${CHANNEL}): /summary must be string`
        ]);
        expect(lines('debug').filter(line => line.message.startsWith('Auto-correction'))).toEqual([{
            level: 'debug',
            context: 'McpSocketExecutor',
            message: 'Auto-correction for sentinel_write_summary (strategy type_mismatch) left the input invalid: ' +
                '/summary must NOT have more than 20 characters'
        }]);
        expect(mentioningSchema().map(line => line.level)).toEqual(['debug']);
    });

    it('writes one error line when auto-correction is off', async () => {
        correction.updateConfig({ enabled: false });
        try {
            const answer = await callTool('sentinel_write_note', { agent: AGENT });

            expect(answer.type).toBe(Events.Mcp.TOOL_ERROR);
            expect(answer.data.error).toContain('Expected schema:');
            expect(lines('error').map(line => line.message)).toEqual([
                `Tool input rejected: sentinel_write_note (agent ${AGENT}, channel ${CHANNEL}): Missing required parameter: content`
            ]);
            expect(mentioningSchema().map(line => line.level)).toEqual(['debug']);
        } finally {
            correction.updateConfig({ enabled: true });
        }
    });
});
