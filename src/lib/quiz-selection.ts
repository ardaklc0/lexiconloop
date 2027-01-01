import type { WordRecord } from "@/lib/types";

export type QuizSource = "recent" | "random" | "weak";
export const quizWordKey = (word: string) => word.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ");

export function shuffle<T>(items: T[]) {
    const result = [...items];
    for (let i = result.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [result[i], result[j]] = [result[j], result[i]];
    }
    return result;
}

const weaknessScore = (card: WordRecord) => card.lapses * 3 + card.difficulty + (card.state === "learning" ? 2 : 0) - Math.min(card.stability, 10) * 0.3;
const historyKey = (workspaceId: string) => `lexicon-loop-quiz-history:${workspaceId}`;
const memory = new Map<string, string[][]>();

// Store rounds of card IDs so equally recent words still respect the chosen ordering.
function readRounds(workspaceId: string): string[][] {
    const pending = memory.get(workspaceId);
    if (pending) return pending;
    try {
        const saved = JSON.parse(localStorage.getItem(historyKey(workspaceId)) ?? "[]");
        if (Array.isArray(saved) && saved.every(Array.isArray)) return saved;
    } catch { /* Storage may be disabled. */ }
    return [];
}

export function rememberQuiz(workspaceId: string, cards: WordRecord[], askedIds: string[]) {
    if (!askedIds.length) return;
    const keep = new Set(cards.map((card) => card.id));
    askedIds.forEach((id) => keep.delete(id));
    const rounds = readRounds(workspaceId).map((round) => round.filter((id) => keep.has(id))).filter((round) => round.length);
    rounds.push(askedIds);
    try {
        localStorage.setItem(historyKey(workspaceId), JSON.stringify(rounds));
        memory.delete(workspaceId);
    } catch {
        memory.set(workspaceId, rounds);
    }
}

export function pickQuizCards(workspaceId: string, candidates: WordRecord[], source: QuizSource, count: number) {
    const lastRound = new Map<string, number>();
    readRounds(workspaceId).forEach((round, index) => round.forEach((id) => lastRound.set(id, index)));
    const ordered = source === "random" ? shuffle(candidates) : [...candidates];
    if (source === "weak") ordered.sort((a, b) => weaknessScore(b) - weaknessScore(a));
    // The quiz API identifies targets by spelling. Duplicate cards must not yield duplicate questions.
    const byWord = new Map<string, WordRecord>();
    const lastSeen = new Map<string, number>();
    for (const card of ordered) {
        const key = quizWordKey(card.word);
        if (!key) continue;
        if (!byWord.has(key)) byWord.set(key, card);
        lastSeen.set(key, Math.max(lastSeen.get(key) ?? -1, lastRound.get(card.id) ?? -1));
    }
    return Array.from(byWord.keys())
        .sort((a, b) => lastSeen.get(a)! - lastSeen.get(b)!)
        .slice(0, count)
        .map((key) => byWord.get(key)!);
}
