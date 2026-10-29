/**
 * auto_correction_test runs the correction service against a simulated error.
 * It never runs the corrected call, so it has no outcome to report.
 *
 * It reported one anyway: reportCorrectionResult(attemptId, corrected), where
 * `corrected` only means a suggestion was produced. A "successful" report stores
 * the untried suggestion as a learned pattern under the caller's agent, channel,
 * and the named tool, and ends that agent's run of failed calls to the tool for
 * the correction retry limit.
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

jest.mock('../../../src/server/socket/services/TaskService', () => ({
    TaskService: { getInstance: jest.fn() }
}));
jest.mock('../../../src/server/socket/services/SystemLlmServiceManager', () => ({
    SystemLlmServiceManager: { getInstance: jest.fn() }
}));
jest.mock('../../../src/server/socket/services/McpService', () => ({
    McpService: { getInstance: jest.fn() }
}));
jest.mock('../../../src/server/api/services/McpToolRegistry', () => ({
    McpToolRegistry: { getInstance: jest.fn() }
}));
jest.mock('../../../src/server/mcp/services/HybridMcpRegistryAccess', () => ({
    getHybridMcpToolRegistry: jest.fn().mockReturnValue(null)
}));
jest.mock('@mxf-dev/core/services/ValidationPerformanceService', () => ({
    ValidationPerformanceService: { getInstance: jest.fn().mockReturnValue({}) }
}));

const mockStoreSuccessfulPattern = jest.fn();
jest.mock('@mxf-dev/core/services/PatternLearningService', () => ({
    PatternLearningService: {
        getInstance: jest.fn().mockReturnValue({
            // A learned pattern that supplies the simulated missing parameter, so a
            // correction is produced.
            getEnhancedPatterns: jest.fn().mockResolvedValue({
                successful: [{ parameters: { id: 'note-7' }, confidenceScore: 0.9, frequency: 5 }],
                failed: []
            }),
            getPatternRecommendations: jest.fn().mockResolvedValue([]),
            storeSuccessfulPattern: (...args: unknown[]) => mockStoreSuccessfulPattern(...args)
        })
    }
}));

import { auto_correction_test } from '../../../src/server/mcp/tools/MetaTools';
import { AutoCorrectionService } from '@mxf-dev/core/services/AutoCorrectionService';

const context = { agentId: 'strategist', channelId: 'channel-1', requestId: 'request-1' };

describe('auto_correction_test', () => {
    beforeEach(() => {
        mockStoreSuccessfulPattern.mockReset().mockResolvedValue(undefined);
        AutoCorrectionService.getInstance().clearCorrectionHistory();
    });

    it('reports the correction it got without recording an outcome nothing produced', async () => {
        const result = await auto_correction_test.handler(
            { toolName: 'sentinel_write_note', errorType: 'missing_required', parameters: { agent: 'strategist' } },
            context
        );

        expect(result.testResults).toMatchObject({
            correctionAttempted: true,
            correctionSuccessful: true,
            strategy: 'missing_required',
            correctedParameters: { agent: 'strategist', id: 'note-7' }
        });
        // Nothing ran the corrected call: no learned pattern, no successful correction.
        expect(mockStoreSuccessfulPattern).not.toHaveBeenCalled();
        expect(AutoCorrectionService.getInstance().getCorrectionStats().successfulCorrections).toBe(0);
    });
});
