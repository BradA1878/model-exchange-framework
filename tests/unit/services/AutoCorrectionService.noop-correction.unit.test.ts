/**
 * AutoCorrectionService: a correction that leaves the input as it was is not a
 * correction.
 *
 * Sentinel, 2026-10-28: the classifier sent `edges` as a string of malformed
 * JSON (from the second edge on, the nested objects were never closed).
 * validateToolInput could not parse it, wrapped it as a one-element array, and
 * reported `/edges/0 must be object`. The type_mismatch strategy then
 * "converted" the string to an array with convertType, which had no array case
 * and returned the value unchanged; the strategy counted that as a correction
 * and reported it at confidence 0.9. The executor re-validated the same input
 * and logged a failed correction for a correction that changed nothing.
 *
 * The same thing happened in the pattern strategies: a learned pattern that
 * adds no key, or rebuilds the input under the same names, came back as a
 * correction of the unchanged input.
 */

jest.mock('@mxf-dev/core/utils/Logger', () => ({
    Logger: jest.fn().mockImplementation(() => ({
        info: jest.fn(),
        warn: jest.fn(),
        error: jest.fn(),
        debug: jest.fn()
    }))
}));

jest.mock('@mxf-dev/core/events/EventBus', () => ({
    EventBus: {
        server: { emit: jest.fn(), on: jest.fn() },
        client: { emit: jest.fn(), on: jest.fn() }
    }
}));

jest.mock('@mxf-dev/core/services/ValidationPerformanceService', () => ({
    ValidationPerformanceService: { getInstance: jest.fn().mockReturnValue({}) }
}));

const mockGetEnhancedPatterns = jest.fn();
jest.mock('@mxf-dev/core/services/PatternLearningService', () => ({
    PatternLearningService: {
        getInstance: jest.fn().mockReturnValue({
            getEnhancedPatterns: (...args: unknown[]) => mockGetEnhancedPatterns(...args),
            getPatternRecommendations: jest.fn().mockResolvedValue([]),
            storeSuccessfulPattern: jest.fn().mockResolvedValue(undefined)
        })
    }
}));

import { AutoCorrectionService } from '@mxf-dev/core/services/AutoCorrectionService';
import { formatValidationError, validateToolInput } from '@mxf-dev/core/protocols/mcp/McpToolSchema';

const edgesSchema = {
    type: 'object',
    properties: {
        edges: {
            type: 'array',
            items: {
                type: 'object',
                properties: {
                    source: { type: 'string' },
                    target: { type: 'string' },
                    type: { type: 'string' },
                    properties: { type: 'object' }
                },
                required: ['source', 'target', 'type']
            }
        }
    },
    required: ['edges']
};

const noteSchema = {
    type: 'object',
    properties: {
        agent: { type: 'string' },
        content: { type: 'string' }
    },
    required: ['agent', 'content']
};

/** The text the executor hands to attemptCorrection for this input. */
const rejectionFor = (toolName: string, schema: Record<string, unknown>, input: Record<string, unknown>): string => {
    const result = validateToolInput(schema, input);
    expect(result.valid).toBe(false);
    return formatValidationError(result, toolName, schema, input);
};

// Five edges, 10 opening braces and 6 closing ones: from the second edge on,
// each edge's own object is never closed.
const MALFORMED_EDGES =
    '[{"source":"a","target":"b","type":"supports","properties":{"weight":0.8}},' +
    '{"source":"b","target":"c","type":"supports","properties":{"weight":0.5},' +
    '{"source":"c","target":"d","type":"refutes","properties":{"weight":0.3},' +
    '{"source":"d","target":"e","type":"supports","properties":{"weight":0.9},' +
    '{"source":"e","target":"f","type":"supports","properties":{"weight":0.4}]';

describe('AutoCorrectionService does not count an unchanged input as a correction', () => {
    let service: AutoCorrectionService;

    beforeEach(() => {
        mockGetEnhancedPatterns.mockReset().mockResolvedValue({ successful: [], failed: [] });
        service = AutoCorrectionService.getInstance();
        service.clearCorrectionHistory();
    });

    it('the malformed edges string from 2026-10-28 has the brace counts the log showed', () => {
        expect(MALFORMED_EDGES.split('{').length - 1).toBe(10);
        expect(MALFORMED_EDGES.split('}').length - 1).toBe(6);
        expect(() => JSON.parse(MALFORMED_EDGES)).toThrow();
    });

    it.each([
        ['malformed JSON', MALFORMED_EDGES],
        // Valid JSON is parsed by validateToolInput before correction runs, so a
        // string-to-array conversion here could only repeat that parse.
        ['valid JSON whose items are invalid', '[{"source":"a"}]']
    ])('does not correct a string sent for an array (%s)', async (_label, edges) => {
        const input = { edges };

        const result = await service.attemptCorrection(
            'classifier',
            'channel-1',
            'sentinel_graph_add_edges',
            input,
            rejectionFor('sentinel_graph_add_edges', edgesSchema, input),
            edgesSchema
        );

        expect(result.corrected).toBe(false);
        expect(result.correctedParameters).toBeUndefined();
    });

    it('does not correct by repeating the parse validation already did', async () => {
        // validateToolInput parses this array string, then rejects the item's
        // `properties`. json_string_conversion parsed the same string again and
        // reported it as a correction at 0.95.
        const input = { edges: '[{"source":"a","target":"b","type":"supports","properties":"none"}]' };

        const result = await service.attemptCorrection(
            'classifier',
            'channel-1',
            'sentinel_graph_add_edges',
            input,
            rejectionFor('sentinel_graph_add_edges', edgesSchema, input),
            edgesSchema
        );

        expect(result.corrected).toBe(false);
    });

    it('does not correct by repeating the number conversion validation already did', async () => {
        // "10" is converted to 10 before validation checks it; type_mismatch did
        // the same conversion and reported it at 0.9 while the edges stayed broken.
        const schema = {
            ...edgesSchema,
            properties: { ...edgesSchema.properties, limit: { type: 'number' } }
        };
        const input = { edges: MALFORMED_EDGES, limit: '10' };

        const result = await service.attemptCorrection(
            'classifier',
            'channel-1',
            'sentinel_graph_add_edges',
            input,
            rejectionFor('sentinel_graph_add_edges', schema, input),
            schema
        );

        expect(result.corrected).toBe(false);
    });

    it('does not wrap a string sent for an array as an object to match a learned array', async () => {
        // typeof calls the learned array an "object", and converting toward
        // "object" wrapped the string as { value } at confidence 0.7.
        mockGetEnhancedPatterns.mockResolvedValue({
            successful: [{
                parameters: { edges: [{ source: 'x', target: 'y', type: 'supports' }] },
                confidenceScore: 0.9,
                frequency: 3
            }],
            failed: []
        });
        const input = { edges: MALFORMED_EDGES };

        const result = await service.attemptCorrection(
            'classifier',
            'channel-1',
            'sentinel_graph_add_edges',
            input,
            rejectionFor('sentinel_graph_add_edges', edgesSchema, input),
            edgesSchema
        );

        expect(result.corrected).toBe(false);
    });

    it('does not correct with a learned pattern that adds nothing to the input', async () => {
        // The pattern's only key is one the input already has: missing_required
        // merges nothing, and wrong_parameter_names rebuilds the same object.
        mockGetEnhancedPatterns.mockResolvedValue({
            successful: [{ parameters: { agent: 'strategist' }, confidenceScore: 0.9, frequency: 4 }],
            failed: []
        });
        const input = { agent: 'feed-watcher' };

        const result = await service.attemptCorrection(
            'feed-watcher',
            'channel-1',
            'sentinel_write_note',
            input,
            rejectionFor('sentinel_write_note', noteSchema, input),
            noteSchema
        );

        expect(result.corrected).toBe(false);
        expect(result.correctedParameters).toBeUndefined();
    });

    it('still corrects with a learned pattern that supplies the missing parameter', async () => {
        mockGetEnhancedPatterns.mockResolvedValue({
            successful: [{ parameters: { agent: 'strategist', content: 'Rates held.' }, confidenceScore: 0.9, frequency: 4 }],
            failed: []
        });
        const input = { agent: 'feed-watcher' };

        const result = await service.attemptCorrection(
            'feed-watcher',
            'channel-1',
            'sentinel_write_note',
            input,
            rejectionFor('sentinel_write_note', noteSchema, input),
            noteSchema
        );

        expect(result.corrected).toBe(true);
        expect(result.strategy).toBe('missing_required');
        expect(result.correctedParameters).toEqual({ agent: 'feed-watcher', content: 'Rates held.' });
    });
});
