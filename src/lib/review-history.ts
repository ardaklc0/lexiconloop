import type { ReviewLog } from "@/lib/types";

type WordCounts = { wordId: string; total: number; forgotten: number };
export type ReviewArchive = { before?: string; days: string[]; words: WordCounts[] };
export const emptyArchive: ReviewArchive = { days: [], words: [] };

// Merge the immutable archive with recent logs, including optimistic reviews and rollbacks.
export function reviewTotals(logs: ReviewLog[], archive: ReviewArchive) {
    const byWord = new Map<string, WordCounts>();
    const forgottenCounts = new Map<string, number>();
    let total = 0;
    let forgotten = 0;
    function add(counts: WordCounts) {
        const { wordId } = counts;
        const previous = byWord.get(wordId);
        const combined = {
            wordId,
            total: (previous?.total ?? 0) + counts.total,
            forgotten: (previous?.forgotten ?? 0) + counts.forgotten,
        };
        byWord.set(wordId, combined);
        if (combined.forgotten) forgottenCounts.set(wordId, combined.forgotten);
        total += counts.total;
        forgotten += counts.forgotten;
    }
    for (const log of logs) add({ wordId: log.wordId, total: 1, forgotten: Number(log.rating === "forgot") });
    archive.words.forEach(add);
    return { byWord, forgottenCounts, total, forgotten };
}
