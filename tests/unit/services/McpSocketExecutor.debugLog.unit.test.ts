/**
 * McpSocketExecutor writes the full text of a rejected tool input only when the
 * server logs at debug.
 *
 * Runs with the real Logger: the executor's logger is created at 'debug', so
 * LOG_LEVEL decides. At 'info' (the default) a rejection is the one error line;
 * at 'debug' the full text (the tool's schema and the input as received) is
 * written once as well. A logger capped at 'info' would never write it.
 */
import { of } from 'rxjs';

const mockListTools = jest.fn();
const mockEventHandlers = new Map<string, (payload: unknown) => unknown>();

jest.mock('../../../src/server/services/ToolExecutionPersistenceService', (): object => ({
    ToolExecutionPersistenceService: {
        getInstance: (): object => ({
            recordToolCallStart: async (): Promise<void> => {},
            recordToolCallComplete: async (): Promise<void> => {},
            recordToolCallError: async (): Promise<void> => {}
        })
    }
}));
jest.mock('@mxf-dev/core/events/EventBus', () => ({
    EventBus: {
        server: {
            on: jest.fn((eventName: string, handler: (payload: unknown) => unknown) => {
                mockEventHandlers.set(eventName, handler);
                return { unsubscribe: jest.fn() };
            }),
            emit: jest.fn()
        }
    }
}));
jest.mock('@mxf-dev/core/schemas/EventPayloadSchema', () => ({
    createMcpToolErrorPayload: jest.fn((type, agentId, channelId, data) => ({ type, agentId, channelId, data })),
    createMcpToolResultPayload: jest.fn((type, agentId, channelId, data) => ({ type, agentId, channelId, data }))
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
import { configureLogging, enableServerLogging } from '@mxf-dev/core/utils/Logger';
import { McpSocketExecutor } from '../../../src/server/socket/services/McpSocketExecutor';

const noteTool = {
    name: 'sentinel_write_note',
    description: 'Write a note',
    inputSchema: {
        type: 'object',
        properties: {
            agent: { type: 'string', description: 'Agent writing the note' },
            content: { type: 'string', description: 'Note text' }
        },
        required: ['agent', 'content']
    },
    enabled: true,
    handler: jest.fn()
};

const rejectOneCall = async (): Promise<void> => {
    const handler = mockEventHandlers.get(Events.Mcp.TOOL_CALL) as (payload: unknown) => Promise<void>;
    await handler({
        agentId: 'feed-watcher',
        channelId: 'channel-1',
        authorization: { keyId: 'key-1', allowedTools: ['sentinel_write_note'] },
        data: { toolName: 'sentinel_write_note', callId: 'call-1', arguments: { agent: 'feed-watcher' } }
    });
};

const written = (spy: jest.SpyInstance): string[] => spy.mock.calls.map(call => call.map(String).join(' '));

describe('McpSocketExecutor rejected-input log at each server log level', () => {
    McpSocketExecutor.getInstance();
    let consoleLog: jest.SpyInstance;
    let consoleError: jest.SpyInstance;

    beforeEach(() => {
        mockListTools.mockReturnValue(of([noteTool]));
        consoleLog = jest.spyOn(console, 'log').mockImplementation(() => undefined);
        consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined);
        jest.spyOn(console, 'info').mockImplementation(() => undefined);
        jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    });
    afterEach(() => {
        jest.restoreAllMocks();
        // The defaults from Logger.ts: non-error server output off.
        configureLogging({ server: { enabled: false, level: 'debug' } });
    });

    it('writes the full text once at LOG_LEVEL=debug', async () => {
        enableServerLogging('debug');

        await rejectOneCall();

        const fullText = written(consoleLog).filter(line => line.includes('Expected schema:'));
        expect(fullText).toHaveLength(1);
        expect(fullText[0]).toContain('Rejected input for sentinel_write_note (agent feed-watcher)');
        expect(fullText[0]).toContain('Received input:');
        expect(written(consoleError).filter(line => line.includes('Tool input rejected'))).toHaveLength(1);
    });

    it('writes only the one error line at LOG_LEVEL=info', async () => {
        enableServerLogging('info');

        await rejectOneCall();

        expect(written(consoleLog).filter(line => line.includes('Expected schema:'))).toEqual([]);
        const errors = written(consoleError);
        expect(errors).toHaveLength(1);
        expect(errors[0]).toContain(
            'Tool input rejected: sentinel_write_note (agent feed-watcher, channel channel-1): Missing required parameter: content'
        );
        expect(errors[0]).not.toContain('Expected schema');
    });
});
