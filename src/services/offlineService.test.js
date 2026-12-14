import { describe, it, expect } from 'vitest';
import { chapterCountFromBook } from './offlineService';

describe('chapterCountFromBook', () => {
    it('returns the highest chapter number stored for a book', () => {
        expect(chapterCountFromBook({
            id: 19,
            chapters: { 1: [{}], 2: [{}], 150: [{}] },
        })).toBe(150);
    });

    it('returns 0 when chapters are missing', () => {
        expect(chapterCountFromBook(null)).toBe(0);
        expect(chapterCountFromBook({})).toBe(0);
    });
});
