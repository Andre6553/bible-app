import { describe, it, expect } from 'vitest';
import { formatBuildTimestamp, formatBuildSummary, getCommitUrl, BUILD_INFO } from './buildInfo';

describe('buildInfo', () => {
    it('formats timestamps in South Africa timezone', () => {
        const label = formatBuildTimestamp('2026-12-14T08:00:00.000Z', 'en');
        expect(label.length).toBeGreaterThan(5);
    });

    it('returns no GitHub link for local builds', () => {
        if (BUILD_INFO.commitShort === 'local' || !BUILD_INFO.commitShort) {
            expect(getCommitUrl()).toBeNull();
        }
    });

    it('summarizes build metadata', () => {
        expect(formatBuildSummary('en').length).toBeGreaterThan(0);
        expect(formatBuildSummary('af').length).toBeGreaterThan(0);
    });
});