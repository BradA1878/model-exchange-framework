/**
 * The text of a rejected tool input, and its one-line summary for logs.
 *
 * formatValidationError's text is what the model gets back: every error, the
 * tool's schema, and the input as received. The server logs the summary
 * instead — the full text is hundreds of lines for a large schema.
 */
import {
    formatValidationError,
    summarizeValidationErrors,
    ToolInputValidationError,
    validateToolInput,
    type ValidationResult
} from '@mxf-dev/core/protocols/mcp/McpToolSchema';

const failed = (errors: string[]): ValidationResult => ({ valid: false, errors });

const edgesSchema = {
    type: 'object',
    properties: {
        edges: { type: 'array', items: { type: 'object', description: 'One edge between two entities' } }
    },
    required: ['edges']
};

describe('summarizeValidationErrors', () => {
    it('names up to three errors and counts the rest', () => {
        expect(summarizeValidationErrors(failed(['/a must be object', '/b must be object', '/c must be object', '/d must be object', '/e must be object'])))
            .toBe('/a must be object; /b must be object; /c must be object (+2 more)');
        expect(summarizeValidationErrors(failed(['/a must be object', '/b must be object', '/c must be object'])))
            .toBe('/a must be object; /b must be object; /c must be object');
        expect(summarizeValidationErrors(failed(['Missing required parameter: phase'])))
            .toBe('Missing required parameter: phase');
    });

    it('takes a different limit', () => {
        expect(summarizeValidationErrors(failed(['/a must be object', '/b must be object']), 1))
            .toBe('/a must be object (+1 more)');
    });

    it('says so when the result carries no errors', () => {
        expect(summarizeValidationErrors({ valid: false })).toBe('input did not match the tool schema');
        expect(summarizeValidationErrors(failed([]))).toBe('input did not match the tool schema');
    });

    it.each([0, -1, 1.5, Number.NaN])('rejects a limit of %p', (limit) => {
        expect(() => summarizeValidationErrors(failed(['/a must be object']), limit)).toThrow('positive integer');
    });
});

describe('formatValidationError', () => {
    it('puts the tool and the error summary on the first line and keeps the full detail after it', () => {
        const input = { edges: ['a', 'b'] };
        const text = formatValidationError(validateToolInput(edgesSchema, input), 'sentinel_graph_add_edges', edgesSchema, input);
        const lines = text.split('\n');

        expect(lines[0]).toBe('❌ Invalid input for tool "sentinel_graph_add_edges": /edges/0 must be object; /edges/1 must be object');
        expect(text).toContain('Errors:\n  1. /edges/0 must be object\n  2. /edges/1 must be object');
        expect(text).toContain('Expected schema:');
        expect(text).toContain('One edge between two entities');
        expect(text).toContain('Received input:');
        expect(text).toContain('"a"');
    });

    it('returns nothing for a valid result', () => {
        expect(formatValidationError({ valid: true }, 'tool', edgesSchema, {})).toBe('');
    });
});

describe('ToolInputValidationError', () => {
    it('carries the full text as its message and the error summary for logs', () => {
        const input = { edges: 'not an array of edges' };
        const result = validateToolInput(edgesSchema, input);

        const rejection = new ToolInputValidationError(result, 'sentinel_graph_add_edges', edgesSchema, input);

        expect(rejection).toBeInstanceOf(Error);
        expect(rejection.name).toBe('ToolInputValidationError');
        expect(rejection.toolName).toBe('sentinel_graph_add_edges');
        expect(rejection.message).toBe(formatValidationError(result, 'sentinel_graph_add_edges', edgesSchema, input));
        expect(rejection.summary).toBe('/edges/0 must be object');
        expect(rejection.summary).not.toContain('\n');
    });

    it('refuses a validation result that passed', () => {
        expect(() => new ToolInputValidationError({ valid: true }, 'sentinel_graph_add_edges', edgesSchema, {}))
            .toThrow('needs a failed validation result');
    });
});
