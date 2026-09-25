import { suggestToolNames } from '../../../src/server/socket/services/ToolNameSuggestions';

describe('suggestToolNames', () => {
    const callable = ['task_complete', 'agent_list', 'agent_status', 'messaging_send', 'memory_write'];

    it('finds a misspelling within two edits', () => {
        expect(suggestToolNames('task_compete', callable)).toEqual(['task_complete']);
        expect(suggestToolNames('taskcomplete', callable)).toEqual(['task_complete']);
    });

    it('finds tools whose name contains the requested name as a segment', () => {
        expect(suggestToolNames('agent', callable)).toEqual(['agent_list', 'agent_status']);
        expect(suggestToolNames('memory_write_all', callable)).toEqual(['memory_write']);
    });

    it('returns nothing for a name unlike any candidate instead of the nearest arbitrary tool', () => {
        expect(suggestToolNames('cluster', callable)).toEqual([]);
        expect(suggestToolNames('AI', callable)).toEqual([]);
    });

    it('ignores case and orders by distance, then name, up to the limit', () => {
        expect(suggestToolNames('Task_Complete', callable)).toEqual(['task_complete']);
        const many = ['task_a', 'task_b', 'task_c', 'task_d'];
        expect(suggestToolNames('task', many)).toEqual(['task_a', 'task_b', 'task_c']);
        expect(suggestToolNames('task', many, 2)).toEqual(['task_a', 'task_b']);
    });
});
