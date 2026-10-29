/**
 * AutoCorrectionService's retry limit counts one run of failed calls, not the
 * server's lifetime.
 *
 * The limit (maxRetryAttempts, default 3) is keyed by agent:channel:tool. It
 * read the number of attempts ever recorded for the key, and nothing removed
 * an attempt except trimming the list to the last 10. The executor and the
 * service are singletons and agent ids are fixed names (Sentinel's
 * `classifier`, `strategist`), so after an agent's third correction attempt on
 * a tool, its calls to that tool were never corrected again until the server
 * restarted — whether or not the corrections had worked.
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

jest.mock('@mxf-dev/core/services/PatternLearningService', () => ({
    PatternLearningService: {
        getInstance: jest.fn().mockReturnValue({
            getEnhancedPatterns: jest.fn().mockResolvedValue({ successful: [], failed: [] }),
            getPatternRecommendations: jest.fn().mockResolvedValue([]),
            storeSuccessfulPattern: jest.fn().mockResolvedValue(undefined)
        })
    }
}));

import { AutoCorrectionService } from '@mxf-dev/core/services/AutoCorrectionService';

const CHANNEL = 'channel-1';
const TOOL = 'sentinel_write_note';
const noteSchema = { type: 'object', properties: { note: { type: 'string' } } };
// An object sent for a string field: type_mismatch corrects it every time.
const TYPE_ERROR = '/note must be string. Expected: "string". Actual: "object"';

describe('AutoCorrectionService retry limit', () => {
    let service: AutoCorrectionService;

    const attempt = (agentId = 'strategist', toolName = TOOL): ReturnType<AutoCorrectionService['attemptCorrection']> =>
        service.attemptCorrection(agentId, CHANNEL, toolName, { note: { phase: 'reflect' } }, TYPE_ERROR, noteSchema);

    /** Use up the limit for one key; returns the last attempt's id. */
    const exhaust = async (agentId = 'strategist', toolName = TOOL): Promise<string> => {
        let lastAttemptId = '';
        for (let index = 0; index < service.getConfig().maxRetryAttempts; index++) {
            const result = await attempt(agentId, toolName);
            expect(result.corrected).toBe(true);
            lastAttemptId = result.attemptId!;
        }
        return lastAttemptId;
    };

    beforeEach(() => {
        service = AutoCorrectionService.getInstance();
        service.clearCorrectionHistory();
    });

    it('stops correcting a run of failed calls at maxRetryAttempts', async () => {
        expect(service.getConfig().maxRetryAttempts).toBe(3);
        await exhaust();

        const refused = await attempt();

        expect(refused).toEqual({ corrected: false, shouldRetry: false });
        expect(service.getCorrectionStats().totalAttempts).toBe(3);
    });

    it('corrects again after a successful call to the tool by that agent', async () => {
        await exhaust();

        service.recordSuccessfulCall('strategist', CHANNEL, TOOL);

        expect((await attempt()).corrected).toBe(true);
    });

    it('corrects again after a correction is reported as successful', async () => {
        const lastAttemptId = await exhaust();

        await service.reportCorrectionResult(lastAttemptId, true);

        expect((await attempt()).corrected).toBe(true);
    });

    it('keeps refusing after a correction is reported as failed', async () => {
        const lastAttemptId = await exhaust();

        await service.reportCorrectionResult(lastAttemptId, false, 'still invalid');

        expect((await attempt()).corrected).toBe(false);
    });

    it('counts one agent\'s calls to one tool: other agents, other tools, and their successes are separate', async () => {
        await exhaust('strategist', TOOL);

        expect((await attempt('classifier', TOOL)).corrected).toBe(true);
        expect((await attempt('strategist', 'sentinel_write_alerts')).corrected).toBe(true);

        service.recordSuccessfulCall('strategist', CHANNEL, 'sentinel_write_alerts');
        service.recordSuccessfulCall('classifier', CHANNEL, TOOL);
        expect((await attempt('strategist', TOOL)).corrected).toBe(false);
    });

    it('keeps the attempt history for statistics when the count starts again', async () => {
        await exhaust();
        service.recordSuccessfulCall('strategist', CHANNEL, TOOL);
        await attempt();

        expect(service.getCorrectionStats().totalAttempts).toBe(4);
    });
});
