import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type Dispatch, type ReactNode, type SetStateAction } from "react";
import { useAppData } from "@/context/app-data-context";
import { useLatestPassedDueTime, useToday } from "@/hooks/use-clock";
import { requestClozeSentences, requestWordForms } from "@/lib/api-client";
import { hasGrammarForms } from "@/lib/grammar-languages";
import { makeId } from "@/lib/ids";
import { calculateNextReview } from "@/lib/spaced-repetition";
import { insertGrammarAttempt, saveClozeSentences, saveReview, saveWordForms } from "@/lib/supabase/data";
import type { ReviewRating, WordRecord } from "@/lib/types";
import { countWordsStartedOn, isDue, limitNewCards } from "@/lib/spaced-repetition";
import { buildCloze, pickRecallPrompt, type RecallPrompt, type TypedAttempt } from "@/lib/typed-answer";
import { buildReviewQueue, defaultReviewFilters, filterReviewCards, type ReviewFilters } from "@/lib/word-filters";

type ReviewSessionEntry = { logId: string; wordId: string; rating: ReviewRating };
export type ReviewSession = { startedAt: number; entries: ReviewSessionEntry[] };

export type ReviewMode = "flip" | "typed";
const reviewModeStorageKey = "lexicon-loop-review-mode";

type Review = {
    filters: ReviewFilters;
    updateFilter: <K extends keyof ReviewFilters>(key: K, value: ReviewFilters[K]) => void;
    clearFilters: () => void;
    isFlipped: boolean;
    setIsFlipped: Dispatch<SetStateAction<boolean>>;
    reviewSession: ReviewSession | null;
    setReviewSession: Dispatch<SetStateAction<ReviewSession | null>>;
    showReviewSummary: boolean;
    setShowReviewSummary: Dispatch<SetStateAction<boolean>>;
    reviewMode: ReviewMode;
    setReviewMode: (mode: ReviewMode) => void;
    recallPrompt: RecallPrompt | null;
    typedAttempt: TypedAttempt | null;
    submitTypedAttempt: (attempt: TypedAttempt) => void;
    // Due new words held back by the daily limit, and a way to let a few more start today.
    newWaiting: number;
    learnMoreNew: (count?: number) => void;
    reviewCards: WordRecord[];
    queue: WordRecord[];
    currentCard: WordRecord | undefined;
    handleReview: (rating: ReviewRating) => void;
};

const ReviewContext = createContext<Review | null>(null);

export function useReview() {
    const value = useContext(ReviewContext);
    if (!value) throw new Error("useReview must be used inside ReviewProvider.");
    return value;
}

export function ReviewProvider({ children, selectedIds }: { children: ReactNode; selectedIds?: string[] }) {
    const { cards, logs, newCardsPerDay, setCards, setLogs, setSyncStatus, getCloudContext, workspaceId } = useAppData();
    const [filters, setFilters] = useState<ReviewFilters>(defaultReviewFilters);
    const [isFlipped, setIsFlipped] = useState(false);
    const [reviewSession, setReviewSession] = useState<ReviewSession | null>(null);
    const [showReviewSummary, setShowReviewSummary] = useState(false);
    const [reviewMode, setReviewModeState] = useState<ReviewMode>(selectedIds ? "flip" : "typed");
    const [typedAttempt, setTypedAttempt] = useState<TypedAttempt | null>(null);
    const [enrichmentTick, setEnrichmentTick] = useState(0);

    // Changes only when another card becomes due, not every second.
    const latestPassedDueTime = useLatestPassedDueTime(cards);
    const reviewCards = useMemo(() => {
        if (!selectedIds) return filterReviewCards(cards, filters);
        const byId = new Map(cards.map((card) => [card.id, card]));
        return selectedIds.map((id) => byId.get(id)).filter((card): card is WordRecord => Boolean(card));
    }, [cards, filters, selectedIds]);
    // The new-word limit counts words whose first review was today (local day) plus any extra allowed today.
    const today = useToday();
    const todayKey = new Date(today).toDateString();
    const startedToday = useMemo(() => countWordsStartedOn(logs, (iso) => new Date(iso).toDateString(), todayKey), [logs, todayKey]);
    const extraKey = `lexicon-loop-extra-new:${todayKey}`;
    const [extraNew, setExtraNew] = useState(0);
    useEffect(() => {
        setExtraNew(Number(window.localStorage.getItem(extraKey)) || 0);
    }, [extraKey]);
    const allowedNew = newCardsPerDay === null ? Infinity : Math.max(0, newCardsPerDay + extraNew - startedToday);
    const learnMoreNew = useCallback((count = 5) => {
        setExtraNew((value) => {
            const next = value + count;
            window.localStorage.setItem(extraKey, String(next));
            return next;
        });
    }, [extraKey]);
    const newWaiting = useMemo(
        () => !selectedIds && filters.dueMode === "due" ? limitNewCards(reviewCards.filter((card) => isDue(card, new Date(latestPassedDueTime))), allowedNew).waiting : 0,
        [allowedNew, filters.dueMode, latestPassedDueTime, reviewCards, selectedIds],
    );
    // A set is a single pass, independent of due dates. Failed saves remove the entry and restore the card.
    const reviewedEntries = selectedIds ? reviewSession?.entries : undefined;
    // Loading details must not reshuffle the current card in a random review.
    const cardIds = filters.sort === "random" ? cards.map((card) => card.id).join(",") : "";
    const randomOrder = useMemo(() => {
        if (filters.sort !== "random") return null;
        const lastId = reviewSession?.entries.at(-1)?.wordId;
        return new Map(cardIds.split(",").map((id) => [id, id === lastId ? 1 : Math.random()]));
    }, [cardIds, filters.sort, reviewSession]);
    const queue = useMemo(() => {
        if (!selectedIds) {
            const ordered = buildReviewQueue(reviewCards, filters.dueMode, randomOrder ? "oldest-due" : filters.sort, new Date(latestPassedDueTime), allowedNew);
            return randomOrder ? ordered.sort((a, b) => randomOrder.get(a.id)! - randomOrder.get(b.id)!) : ordered;
        }
        const reviewed = new Set(reviewedEntries?.map((entry) => entry.wordId));
        return reviewCards.filter((card) => !reviewed.has(card.id));
    }, [allowedNew, filters.dueMode, filters.sort, latestPassedDueTime, randomOrder, reviewCards, reviewedEntries, selectedIds]);
    const currentCard = queue[0];

    // Cards never seen before (or without a meaning) are always shown the classic way.
    const recallPrompt = useMemo(
        () => reviewMode === "typed" && currentCard ? pickRecallPrompt(currentCard) : null,
        [currentCard, reviewMode],
    );

    useEffect(() => {
        setIsFlipped(false);
        setTypedAttempt(null);
    }, [workspaceId, currentCard?.id, currentCard?.reps]);

    // Grammar forms are filled in lazily: the next few cards in the queue are enriched one at a time,
    // each word at most once per page load, so a failing request never loops.
    const enrichmentTried = useRef(new Set<string>());
    const enrichmentRunning = useRef(false);
    const upcomingMissingForms = queue.slice(0, 3).find((card) => !card.practicePending && (!card.forms || card.forms.typeOnly)
        && hasGrammarForms(card.sourceLanguage) && !enrichmentTried.current.has(card.id));
    useEffect(() => {
        const target = upcomingMissingForms;
        if (!target || enrichmentRunning.current) return;
        enrichmentRunning.current = true;
        enrichmentTried.current.add(target.id);
        void requestWordForms({ word: target.word, meaning: target.meaning, sourceLanguage: target.sourceLanguage })
            .then(async (grammar) => {
                const forms = { ...grammar, partOfSpeech: target.forms?.partOfSpeech ?? grammar.partOfSpeech };
                const cloud = getCloudContext();
                if (cloud && !await saveWordForms(cloud.client, cloud.userId, cloud.workspaceId, target, forms)) return;
                setCards((previous) => previous.map((card) => card.id === target.id && card.word === target.word
                    && card.meaning === target.meaning && card.sourceLanguage === target.sourceLanguage ? { ...card, forms } : card));
            })
            .catch(() => undefined)
            .finally(() => {
                enrichmentRunning.current = false;
                setEnrichmentTick((value) => value + 1);
            });
    }, [enrichmentTick, getCloudContext, setCards, upcomingMissingForms]);

    // Words whose example sentence does not contain them get AI practice sentences for the fill-the-gap mode.
    // Waits for the grammar forms first (they list the inflected spellings), runs one word at a time, once per page load.
    const clozeTried = useRef(new Set<string>());
    const clozeRunning = useRef(false);
    const upcomingNeedingCloze = queue.slice(0, 3).find((card) => !card.practicePending && card.reps > 0 && card.meaning.trim() && !card.clozeSentences
        && ((card.forms && !card.forms.typeOnly) || !hasGrammarForms(card.sourceLanguage)) && !clozeTried.current.has(card.id) && !buildCloze(card));
    useEffect(() => {
        const target = upcomingNeedingCloze;
        if (!target || clozeRunning.current) return;
        clozeRunning.current = true;
        clozeTried.current.add(target.id);
        void requestClozeSentences({ word: target.word, meaning: target.meaning, sourceLanguage: target.sourceLanguage, cefrLevel: target.cefrLevel, inflected: target.forms?.inflected })
            .then(async (sentences) => {
                setCards((previous) => previous.map((card) => card.id === target.id ? { ...card, clozeSentences: sentences } : card));
                const cloud = getCloudContext();
                if (cloud) await saveClozeSentences(cloud.client, cloud.userId, cloud.workspaceId, target.id, sentences);
            })
            .catch(() => undefined)
            .finally(() => {
                clozeRunning.current = false;
                setEnrichmentTick((value) => value + 1);
            });
    }, [enrichmentTick, getCloudContext, setCards, upcomingNeedingCloze]);

    useEffect(() => {
        if (!selectedIds && window.localStorage.getItem(reviewModeStorageKey) === "flip") setReviewModeState("flip");
    }, [selectedIds]);

    const setReviewMode = useCallback((mode: ReviewMode) => {
        setReviewModeState(mode);
        setIsFlipped(false);
        setTypedAttempt(null);
        if (!selectedIds) window.localStorage.setItem(reviewModeStorageKey, mode);
    }, [selectedIds]);

    const submitTypedAttempt = useCallback((attempt: TypedAttempt) => {
        setTypedAttempt(attempt);
        setIsFlipped(true);
        // Logged for the weekly summary; the review itself never waits for or fails because of it.
        const cloud = getCloudContext();
        if (cloud && currentCard && attempt.mode) {
            void insertGrammarAttempt(cloud.client, cloud.userId, cloud.workspaceId, {
                wordId: currentCard.id, mode: attempt.mode, formKind: attempt.formKind, grade: attempt.grade, skipped: attempt.skipped,
            }).catch(() => undefined);
        }
    }, [currentCard, getCloudContext]);

    const updateFilter = useCallback(<K extends keyof ReviewFilters>(key: K, value: ReviewFilters[K]) => {
        setFilters((previous) => ({ ...previous, [key]: value }));
    }, []);

    const clearFilters = useCallback(() => {
        setFilters(defaultReviewFilters);
        setIsFlipped(false);
        setTypedAttempt(null);
    }, []);

    const handleReview = useCallback((rating: ReviewRating) => {
        if (!currentCard || !isFlipped) return;
        const reviewedAt = new Date();
        const next = calculateNextReview(currentCard, rating, reviewedAt);
        const reviewLog = { id: makeId(), wordId: currentCard.id, rating, reviewedAt: reviewedAt.toISOString(), previousState: currentCard.state };
        setCards((previous) => previous.map((card) => card.id === currentCard.id ? { ...card, ...next } : card));
        setLogs((previous) => [...previous, reviewLog]);
        setReviewSession((session) => ({
            startedAt: session?.startedAt ?? reviewedAt.getTime(),
            entries: [...(session?.entries ?? []), { logId: reviewLog.id, wordId: currentCard.id, rating }],
        }));
        setIsFlipped(false);
        setTypedAttempt(null);

        const cloud = getCloudContext();
        if (!cloud) return;
        setSyncStatus("Saving review...");
        void saveReview(cloud.client, cloud.workspaceId, currentCard, rating, next)
            .then(() => setSyncStatus("Synced"))
            .catch((error: unknown) => {
                setCards((previous) => previous.map((card) => card.id === currentCard.id ? currentCard : card));
                setLogs((previous) => previous.filter((log) => log.id !== reviewLog.id));
                setReviewSession((session) => {
                    if (!session) return null;
                    const entries = session.entries.filter((entry) => entry.logId !== reviewLog.id);
                    return entries.length ? { ...session, entries } : null;
                });
                setSyncStatus(error instanceof Error ? error.message : "Review could not be saved.");
            });
    }, [currentCard, getCloudContext, isFlipped, setCards, setLogs, setSyncStatus]);

    const value = useMemo<Review>(() => ({
        filters, updateFilter, clearFilters, isFlipped, setIsFlipped, reviewSession, setReviewSession, showReviewSummary, setShowReviewSummary,
        reviewMode, setReviewMode, recallPrompt, typedAttempt, submitTypedAttempt, newWaiting, learnMoreNew,
        reviewCards, queue, currentCard, handleReview,
    }), [clearFilters, currentCard, learnMoreNew, newWaiting, filters, handleReview, isFlipped, queue, recallPrompt, reviewCards, reviewMode, reviewSession, setReviewMode, showReviewSummary, submitTypedAttempt, typedAttempt, updateFilter]);

    return <ReviewContext.Provider value={value}>{children}</ReviewContext.Provider>;
}
