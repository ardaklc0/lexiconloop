import { loadDetails, mergeDetails } from "@/lib/supabase/word-details";
import { useMemo } from "react";
import { useAppData } from "@/context/app-data-context";
import { screenState, useScreenState } from "@/hooks/use-screen-state";
import { requestQuiz, type QuizQuestion } from "@/lib/api-client";
import { judgeQuizAnswer, type QuizVerdict } from "@/lib/quiz-answers";
import { pickQuizCards, quizWordKey, rememberQuiz, shuffle, type QuizSource } from "@/lib/quiz-selection";
import { buildLocalQuestions } from "@/lib/quiz-local";
import { loadErroredSentences, pullWordsForward } from "@/lib/supabase/data";
import type { WordRecord } from "@/lib/types";
import { defaultQuizFilters, filterQuizCards, type QuizFilters } from "@/lib/word-filters";

type QuizGenerationOptions = {
    cards?: WordRecord[];
    questionCount?: number;
    focusWords?: string[];
};

export type { QuizSource };
export type QuizResult = { word: string; verdict: QuizVerdict };

// Share of a quiz that is built from stored grammar data and earlier sentence corrections instead of the AI.
const LOCAL_SHARE = 0.4;

function sessionState(key: string) {
    return {
        questions: screenState<QuizQuestion[]>(key + ".questions", []),
        index: screenState(key + ".index", 0),
        answer: screenState(key + ".answer", ""),
        submitted: screenState(key + ".submitted", false),
        generating: screenState(key + ".generating", false),
        status: screenState(key + ".status", ""),
        results: screenState<QuizResult[]>(key + ".results", []),
    };
}

const countState = screenState("quiz.count", 5);
const sourceState = screenState<QuizSource>("quiz.source", "random");
const filtersState = screenState<QuizFilters>("quiz.filters", defaultQuizFilters);

export function useQuiz(mode: "review" | "selection" | "set-practice" = "review") {
    const { cards, setCards, getCloudContext, workspaceId } = useAppData();
    const session = useMemo(() => sessionState(`quiz.${workspaceId}.${mode}`), [workspaceId, mode]);
    const [quizQuestions, setQuizQuestions] = useScreenState(session.questions);
    const [quizIndex, setQuizIndex] = useScreenState(session.index);
    const [quizAnswer, setQuizAnswer] = useScreenState(session.answer);
    const [quizSubmitted, setQuizSubmitted] = useScreenState(session.submitted);
    const [quizGenerating, setQuizGenerating] = useScreenState(session.generating);
    const [quizStatus, setQuizStatus] = useScreenState(session.status);
    const [quizCount, setQuizCount] = useScreenState(countState);
    const [quizSource, setQuizSource] = useScreenState(sourceState);
    const [filters, setFilters] = useScreenState(filtersState);
    const [quizResults, setQuizResults] = useScreenState(session.results);
    const quizCards = useMemo(() => mode === "review" ? filterQuizCards(cards, filters) : [], [cards, filters, mode]);
    const currentQuizQuestion = quizQuestions[quizIndex];

    const updateFilter = <K extends keyof QuizFilters>(key: K, value: QuizFilters[K]) =>
        setFilters((previous) => ({ ...previous, [key]: value }));
    const clearFilters = () => setFilters(defaultQuizFilters);

    async function generateQuiz(options: QuizGenerationOptions = {}) {
        if (quizGenerating) return;
        const sourceCards = options.cards ?? quizCards;
        if (!sourceCards.length) {
            setQuizStatus("Add a few words before starting a quiz.");
            return;
        }
        setQuizGenerating(true);
        setQuizStatus("");
        setQuizQuestions([]);
        setQuizIndex(0);
        setQuizAnswer("");
        setQuizSubmitted(false);
        setQuizResults([]);
        try {
            const focusCount = options.focusWords?.length ?? 0;
            const limit = Math.min(50, Math.floor(options.questionCount ?? quizCount));
            const pool = focusCount ? sourceCards.slice(0, 100)
                : pickQuizCards(workspaceId, sourceCards, options.cards ? "random" : quizSource, limit);
            const cloud = getCloudContext();
            const details = cloud ? await loadDetails(cloud, pool, "practice") : null;
            const quizPool = pool.map((card) => mergeDetails(card, details?.get(card.id)));
            if (details?.size) setCards((previous) => previous.map((card) => mergeDetails(card, details.get(card.id))));
            const questionCount = focusCount ? Math.min(limit, focusCount) : quizPool.length;

            // Part of the quiz needs no AI: grammar questions from stored forms and earlier corrected sentences.
            let localQuestions: QuizQuestion[] = [];
            if (!focusCount) {
                const errored = cloud ? await loadErroredSentences(cloud.client, cloud.userId, cloud.workspaceId).catch(() => []) : [];
                localQuestions = buildLocalQuestions(quizPool, errored, Math.round(questionCount * LOCAL_SHARE));
            }
            const localWords = new Set(localQuestions.map((question) => question.word));
            const aiCount = questionCount - localQuestions.length;
            const aiWords = quizPool.filter((card) => !localWords.has(card.word)).map((card) => card.word);

            let aiQuestions: QuizQuestion[] = [];
            if (aiCount > 0) {
                try {
                    aiQuestions = await requestQuiz({
                        questionCount: aiCount,
                        focusWords: focusCount ? options.focusWords : aiWords,
                        variation: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
                        cards: quizPool.map((card) => ({
                            word: card.word,
                            meaning: card.meaning,
                            exampleSentence: card.exampleSentence,
                            clozeSentences: card.clozeSentences,
                            inflected: card.forms?.inflected,
                            partOfSpeech: card.forms?.partOfSpeech,
                            sourceLanguage: card.sourceLanguage,
                            targetLanguage: card.targetLanguage,
                            cefrLevel: card.cefrLevel,
                        })),
                    });
                } catch (error) {
                    if (!localQuestions.length) throw error;
                }
            }
            const questions = [...localQuestions, ...aiQuestions].map((question) => ({
                ...question,
                wordId: quizPool.find((card) => quizWordKey(card.word) === quizWordKey(question.word))?.id,
            }));
            if (questions.length < questionCount) setQuizStatus("Some questions could not be generated, so this quiz is shorter.");
            rememberQuiz(workspaceId, cards, questions.flatMap((question) => question.wordId ? [question.wordId] : []));
            setQuizQuestions(focusCount ? questions : shuffle(questions));
        } catch (error) {
            setQuizStatus(error instanceof Error ? error.message : "Could not generate a quiz.");
        } finally {
            setQuizGenerating(false);
        }
    }

    // A missed word is brought back into today's review (its due time moves earlier, never later).
    function bringBack(wordId?: string) {
        const card = cards.find((item) => item.id === wordId);
        if (!card) return;
        const now = new Date().toISOString();
        if (new Date(card.dueAt).getTime() <= Date.now()) return;
        setCards((previous) => previous.map((item) => item.id === card.id ? { ...item, dueAt: now } : item));
        const cloud = getCloudContext();
        if (cloud) void pullWordsForward(cloud.client, cloud.userId, cloud.workspaceId, [card.id], now).catch(() => undefined);
    }

    function submitQuizAnswer(options: { reschedule?: boolean } = {}) {
        if (!currentQuizQuestion) return;
        const verdict = judgeQuizAnswer(currentQuizQuestion, quizAnswer);
        setQuizResults((previous) => [...previous, { word: currentQuizQuestion.word, verdict }]);
        setQuizSubmitted(true);
        if (verdict !== "correct" && options.reschedule) bringBack(currentQuizQuestion.wordId);
    }

    function nextQuizQuestion() {
        setQuizIndex((index) => index + 1);
        setQuizAnswer("");
        setQuizSubmitted(false);
    }

    return {
        quizCards, quizQuestions, quizIndex, currentQuizQuestion, quizAnswer, setQuizAnswer, quizSubmitted, quizGenerating, quizStatus,
        quizCount, setQuizCount, quizSource, setQuizSource, filters, updateFilter, clearFilters, quizResults,
        generateQuiz, submitQuizAnswer, nextQuizQuestion,
    };
}

export type Quiz = ReturnType<typeof useQuiz>;
