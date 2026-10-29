/**
 * AutoCorrectionService.reportCorrectionResult with auditing on (the default).
 *
 * The audit step emitted 'correction:attempt' on EventBus.server: a string
 * literal no event definition declares, with a payload that is not a
 * BaseEventPayload. The bus rejects such a payload and throws, so every call
 * to reportCorrectionResult rejected after recording the outcome. Nothing
 * listened for the event; correctionEvents already publishes each attempt.
 * This runs against the real EventBus, which is what rejected the emit.
 */
jest.mock('@mxf-dev/core/services/ValidationPerformanceService', (): object => ({
    ValidationPerformanceService: { getInstance: (): object => ({}) }
}));
const mockStoreSuccessfulPattern = jest.fn();
jest.mock('@mxf-dev/core/services/PatternLearningService', (): object => ({
    PatternLearningService: {
        getInstance: (): object => ({
            getEnhancedPatterns: jest.fn().mockResolvedValue({ successful: [], failed: [] }),
            getPatternRecommendations: jest.fn().mockResolvedValue([]),
            storeSuccessfulPattern: mockStoreSuccessfulPattern
        })
    }
}));

import { EventBus } from '@mxf-dev/core/events/EventBus';
import { AutoCorrectionService, type CorrectionAttempt } from '@mxf-dev/core/services/AutoCorrectionService';

const noteSchema = { type: 'object', properties: { note: { type: 'string' } } };
const TYPE_ERROR = '/note must be string. Expected: "string". Actual: "object"';

describe('AutoCorrectionService.reportCorrectionResult with auditing on', () => {
    let service: AutoCorrectionService | undefined;

    beforeEach(() => {
        EventBus.reset();
        mockStoreSuccessfulPattern.mockReset().mockResolvedValue(undefined);
    });
    afterEach(() => {
        service?.shutdown();
        service = undefined;
        EventBus.reset();
    });

    it.each([true, false])('records the outcome (successful=%s) and resolves', async (successful) => {
        service = AutoCorrectionService.getInstance();
        expect(service.getConfig().auditAllAttempts).toBe(true);
        const published: CorrectionAttempt[] = [];
        const subscription = service.correctionEvents.subscribe(attempt => published.push(attempt));

        const result = await service.attemptCorrection(
            'strategist', 'channel-1', 'sentinel_write_note', { note: { phase: 'reflect' } }, TYPE_ERROR, noteSchema
        );
        expect(result.corrected).toBe(true);

        await expect(service.reportCorrectionResult(result.attemptId!, successful, successful ? undefined : 'still invalid'))
            .resolves.toBeUndefined();

        subscription.unsubscribe();
        expect(published).toHaveLength(1);
        expect(published[0]).toMatchObject({ attemptId: result.attemptId, successful });
        expect(service.getCorrectionStats().successfulCorrections).toBe(successful ? 1 : 0);
        expect(mockStoreSuccessfulPattern).toHaveBeenCalledTimes(successful ? 1 : 0);
    });
});
