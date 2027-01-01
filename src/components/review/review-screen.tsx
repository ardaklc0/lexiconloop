import { useWordDetails } from "@/hooks/use-word-details";
import { useEffect, useState } from "react";
import dynamic from "next/dynamic";
import { ArrowLeft, ArrowRight, BookOpenCheck, Check, Clock3, Keyboard, BookOpen, ListChecks, PenLine, Settings2, Sparkles, X } from "lucide-react";
import { useQuiz } from "@/components/quiz/use-quiz";
import { DailyGoalProgress } from "@/components/review/daily-goal-progress";
import { Flashcard } from "@/components/review/flashcard";
import { SentenceCoachToggle } from "@/components/review/sentence-coach";
import { TypedCard } from "@/components/review/typed-card";
import { ReviewFilterPanel } from "@/components/review/review-filters";
import { SessionSummary } from "@/components/review/session-summary";
import { useAppData } from "@/context/app-data-context";
import { useNavigation } from "@/context/navigation-context";
import { useReview } from "@/context/review-context";
import { screenState, useScreenState } from "@/hooks/use-screen-state";
import type { WordRecord } from "@/lib/types";

const StoryScreen = dynamic(() => import("@/components/story/story-screen").then((module) => module.StoryScreen));
const QuizScreen = dynamic(() => import("@/components/quiz/quiz-screen").then((module) => module.QuizScreen));

const filtersOpenState = screenState("review.filters-open", false);

export function ReviewScreen({ onCloseSet }: { onCloseSet?: () => void }) {
    const { cards, isInitialDataLoading, initialDataError } = useAppData();
    const { navigate, openAddWord } = useNavigation();
    const { isFlipped, setIsFlipped, reviewMode, setReviewMode, recallPrompt, typedAttempt, newWaiting, learnMoreNew, reviewSession, showReviewSummary, setShowReviewSummary, reviewCards, queue, currentCard, handleReview } = useReview();
    const quiz = useQuiz(onCloseSet ? "set-practice" : "review");
    // Refill the buffer in batches rather than requesting one more row on every rating.
    const needsPractice = queue.slice(0, 3).some((card) => card.practicePending);
    const details = useWordDetails(needsPractice ? queue.slice(0, 12) : [], "practice");
    const waitingForCard = currentCard?.practicePending && reviewMode === "typed" && currentCard.reps > 0;
    const setComplete = Boolean(onCloseSet && !queue.length && reviewSession?.entries.length);
    const [reviewFiltersOpen, setReviewFiltersOpen] = useScreenState(filtersOpenState);
    // Not kept between visits: leaving the review screen closes the quiz.
    const [showQuiz, setShowQuiz] = useState(false);
    const [showStory, setShowStory] = useState(false);
    const [sessionPracticeQuiz, setSessionPracticeQuiz] = useState(false);

    useEffect(() => {
        if (!onCloseSet && !showQuiz && !showReviewSummary && !isInitialDataLoading && !initialDataError && reviewSession?.entries.length && queue.length === 0) {
            setShowReviewSummary(true);
        }
    }, [onCloseSet, initialDataError, isInitialDataLoading, queue.length, reviewSession?.entries.length, setShowReviewSummary, showQuiz, showReviewSummary]);

    // After rating, the next card should start at the top, not at the scroll position of the previous result.
    const currentCardKey = currentCard ? `${currentCard.id}-${currentCard.reps}` : "";
    useEffect(() => {
        if (!currentCardKey && !setComplete) return;
        // On phones the page scrolls inside .page-wrap, on desktop the window scrolls.
        const scroller = document.querySelector(".page-wrap");
        if (scroller && scroller.scrollTop > 0) scroller.scrollTo({ top: 0 });
        if (window.scrollY > 0) window.scrollTo({ top: 0 });
    }, [currentCardKey, setComplete]);

    useEffect(() => {
        if (showQuiz || showStory || showReviewSummary || waitingForCard || !currentCard) return;
        const handleKey = (event: KeyboardEvent) => {
            const target = event.target as HTMLElement | null;
            if (event.repeat || event.defaultPrevented || target?.closest("input, textarea, select")) return;
            if ((event.key === " " || event.key === "Enter") && target?.closest("button, [role='button']")) return;
            if (recallPrompt) {
                // Typed card: the answer is submitted from the form, never un-revealed again.
                if (!isFlipped) return;
                if (event.key === " " || event.key === "Enter") {
                    event.preventDefault();
                    if (typedAttempt) handleReview(typedAttempt.suggested);
                    return;
                }
            } else if (event.key === " " || event.key === "Enter") {
                event.preventDefault();
                if (currentCard) setIsFlipped((value) => !value);
            }
            if (!isFlipped) return;
            if (event.key === "1" || event.key === "ArrowLeft") handleReview("forgot");
            if (event.key === "2") handleReview("hard");
            if (event.key === "3" || event.key === "ArrowRight") handleReview("good");
            if (event.key === "4") handleReview("easy");
        };
        window.addEventListener("keydown", handleKey);
        return () => window.removeEventListener("keydown", handleKey);
    }, [waitingForCard, currentCard, handleReview, isFlipped, recallPrompt, setIsFlipped, typedAttempt, showQuiz, showStory, showReviewSummary]);

    async function startSessionPractice(focusCards: WordRecord[]) {
        const uniqueFocusCards = Array.from(new Map(focusCards.map((card) => [card.id, card])).values()).slice(0, 5);
        if (!uniqueFocusCards.length) return;
        const focusIds = new Set(uniqueFocusCards.map((card) => card.id));
        const pool = onCloseSet ? reviewCards : cards;
        const quizPool = [...uniqueFocusCards, ...pool.filter((card) => !focusIds.has(card.id))].slice(0, 100);
        setSessionPracticeQuiz(true);
        setShowReviewSummary(false);
        setShowQuiz(true);
        await quiz.generateQuiz({
            cards: quizPool,
            questionCount: uniqueFocusCards.length,
            focusWords: uniqueFocusCards.map((card) => card.word),
        });
    }

    function closeQuiz() {
        setShowQuiz(false);
        if (sessionPracticeQuiz) {
            setSessionPracticeQuiz(false);
            if (!onCloseSet) setShowReviewSummary(true);
        }
    }

    if (showStory) return <StoryScreen onClose={() => setShowStory(false)} />;
    if (showQuiz) return <QuizScreen quiz={quiz} practice={sessionPracticeQuiz} onClose={closeQuiz} />;
    return (
        <div className="dashboard-grid">
            <section className="review-stage" aria-label="Review session">
                <div className="stage-head">
                    {onCloseSet ? <div className="stage-progress" aria-live="polite">
                        <strong>Set review</strong>
                        <span>{reviewCards.length - queue.length} / {reviewCards.length} reviewed</span>
                    </div> : <>
                        <div className="stage-progress"><strong>{isInitialDataLoading ? "Loading vocabulary..." : initialDataError ? "Could not load vocabulary" : `${queue.length} cards due`}</strong>{!isInitialDataLoading && !initialDataError && <span>{reviewCards.length} in your library{newWaiting > 0 ? ` · ${newWaiting} new waiting` : ""}</span>}</div>
                        {!isInitialDataLoading && !initialDataError && !showReviewSummary && <DailyGoalProgress />}
                        <button className="ghost-button quiz-launch-button" onClick={() => setShowQuiz(true)} disabled={!cards.length}><ListChecks size={14} /> Quiz</button>
                        <button className="ghost-button quiz-launch-button" onClick={() => setShowStory(true)} disabled={!cards.length}><BookOpen size={14} /> Story</button>
                    </>}
                    {!setComplete && <div className="review-controls">
                        {onCloseSet ? <button className="ghost-button filter-toggle" onClick={onCloseSet}><ArrowLeft size={14} /> Back to words</button>
                            : reviewSession?.entries.length ? <button type="button" className="ghost-button filter-toggle" onClick={() => setShowReviewSummary(true)}><Check size={14} /> Finish</button> : null}
                        <button type="button" className={`ghost-button filter-toggle ${reviewMode === "typed" ? "active" : ""}`} aria-pressed={reviewMode === "typed"} title="Type answers instead of flipping cards" onClick={() => setReviewMode(reviewMode === "typed" ? "flip" : "typed")}><PenLine size={14} /> Typing</button>
                        {!onCloseSet && <button className={`ghost-button filter-toggle ${reviewFiltersOpen ? "active" : ""}`} onClick={() => setReviewFiltersOpen((value) => !value)}><Settings2 size={14} /> Filters</button>}
                    </div>}
                </div>
                {onCloseSet && !setComplete && <div className="stage-footnote">Ratings update your review schedule and daily progress.</div>}
                {!onCloseSet && reviewFiltersOpen && <ReviewFilterPanel />}
                {isInitialDataLoading ? <div className="empty-stage" role="status"><div><h2>Loading your vocabulary...</h2><p>Your review queue is on its way.</p></div></div> : initialDataError ? <div className="empty-stage" role="alert"><div><X size={30} /><h2>Could not load your vocabulary.</h2><p>{initialDataError}</p><button className="primary-button" style={{ marginTop: 22 }} onClick={() => window.location.reload()}>Try again</button></div></div> : (showReviewSummary || setComplete) && reviewSession ? <SessionSummary onCloseSet={onCloseSet} quizGenerating={quiz.quizGenerating} onStartPractice={(focusCards) => void startSessionPractice(focusCards)} /> : cards.length === 0 ? <div className="empty-stage"><div><BookOpenCheck size={30} /><h2>Your vocabulary starts here.</h2><p>Add your first word to start a review queue.</p><button className="primary-button" style={{ marginTop: 22 }} onClick={openAddWord}>Add your first word <ArrowRight size={14} /></button></div></div> : waitingForCard ? <div className="empty-stage" role="status">{details.failed ? <button className="ghost-button" onClick={details.retry}>Retry loading card</button> : "Loading card…"}</div> : currentCard ? <>
                    {recallPrompt ? <TypedCard key={`typed-${currentCard.id}-${currentCard.reps}`} card={currentCard} prompt={recallPrompt} /> : <Flashcard card={currentCard} />}
                    {isFlipped && currentCard.reps >= 3 && <SentenceCoachToggle key={`coach-${currentCard.id}-${currentCard.reps}`} card={currentCard} />}
                    <div className="stage-actions review-rating-actions"><button className={`review-action forgot${typedAttempt?.suggested === "forgot" ? " suggested" : ""}`} disabled={!isFlipped} onClick={() => handleReview("forgot")}><ArrowLeft size={15} /> Forgot</button><button className={`review-action hard${typedAttempt?.suggested === "hard" ? " suggested" : ""}`} disabled={!isFlipped} onClick={() => handleReview("hard")}><Clock3 size={15} /> Hard</button><button className={`review-action good${typedAttempt?.suggested === "good" ? " suggested" : ""}`} disabled={!isFlipped} onClick={() => handleReview("good")}><Check size={15} /> Good</button><button className={`review-action easy${typedAttempt?.suggested === "easy" ? " suggested" : ""}`} disabled={!isFlipped} onClick={() => handleReview("easy")}><Sparkles size={15} /> Easy</button></div>
                    <div className="stage-footnote"><Keyboard size={12} style={{ verticalAlign: "-2px", marginRight: 4 }} /> {recallPrompt ? (isFlipped ? "Enter to accept the suggested rating · 1 Forgot · 2 Hard · 3 Good · 4 Easy" : "Enter to check your answer") : "Space to reveal · 1 Forgot · 2 Hard · 3 Good · 4 Easy"}</div>
                </> : <div className="empty-stage"><div><Check size={34} /><h2>All clear for now.</h2>{newWaiting > 0
                    ? <><p>Today&apos;s reviews and new words are done. {newWaiting} more new {newWaiting === 1 ? "word is" : "words are"} waiting for the next days.</p><button className="primary-button" style={{ marginTop: 22 }} onClick={() => learnMoreNew(5)}>Learn {Math.min(5, newWaiting)} more today <ArrowRight size={14} /></button></>
                    : <><p>Your next cards will appear here when they are due. A quiet win.</p><button className="primary-button" style={{ marginTop: 22 }} onClick={() => navigate("words")}>Browse words <ArrowRight size={14} /></button></>}</div></div>}
            </section>
        </div>
    );
}
