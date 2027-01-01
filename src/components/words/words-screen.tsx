import { useWordDetails } from "@/hooks/use-word-details";
import { useMemo, useState } from "react";
import dynamic from "next/dynamic";
import { useQuiz } from "@/components/quiz/use-quiz";
import { ReviewScreen } from "@/components/review/review-screen";
import { ReviewProvider } from "@/context/review-context";
import { WordSelection } from "@/components/words/word-selection";
import { useWordTypes } from "@/components/words/use-word-types";
import { quizWordKey, shuffle } from "@/lib/quiz-selection";
import { Search, Settings2 } from "lucide-react";
import { DueIn } from "@/components/ui/due-in";
import { WordDetail } from "@/components/words/word-detail";
import { WordFiltersPanel } from "@/components/words/word-filters-panel";
import { WordRowActions } from "@/components/words/word-row-actions";
import { useAppData } from "@/context/app-data-context";
import { selectedWordIdState, useNavigation } from "@/context/navigation-context";
import { useToday } from "@/hooks/use-clock";
import { screenState, useScreenState } from "@/hooks/use-screen-state";
import { defaultWordFilters, filterWords, type WordSort } from "@/lib/word-filters";

const QuizScreen = dynamic(() => import("@/components/quiz/quiz-screen").then((module) => module.QuizScreen));

const filtersState = screenState("words.filters", defaultWordFilters);
const filtersOpenState = screenState("words.filters-open", false);

export function WordsScreen() {
    const [selectedWordId] = useScreenState(selectedWordIdState);
    const { workspaceId, cards } = useAppData();
    const notes = useWordDetails(selectedWordId ? [] : cards, "notes");
    if (selectedWordId) return <WordDetail />;
    if (notes.failed) return <button className="ghost-button" onClick={notes.retry}>Retry loading notes</button>;
    if (notes.loading) return <p role="status">Loading vocabulary…</p>;
    return <WordList key={workspaceId} />;
}

function WordList() {
    const { cards, folders } = useAppData();
    const [selection, setSelection] = useState<Set<string> | null>(null);
    const [selectedOnly, setSelectedOnly] = useState(false);
    const [moving, setMoving] = useState(false);
    const [showQuiz, setShowQuiz] = useState(false);
    const [reviewIds, setReviewIds] = useState<string[] | null>(null);
    const quiz = useQuiz("selection");
    const { openWordDetail } = useNavigation();
    const [filters, setFilters] = useScreenState(filtersState);
    const [filtersOpen, setFiltersOpen] = useScreenState(filtersOpenState);
    // The "overdue / today / upcoming" filter only depends on the day, so the list re-filters at midnight, not every second.
    const today = useToday();
    const selected = useMemo(() => selection ? cards.filter((card) => selection.has(card.id)) : [], [cards, selection]);
    const matches = useMemo(() => filterWords(cards, folders, filters, today), [cards, filters, folders, today]);
    const visibleCards = selectedOnly ? selected : matches;
    const wordFilterCount = filters.states.length + [filters.sourceLanguage, filters.targetLanguage, filters.folderId, filters.cefrLevel, filters.reviewStatus].filter((value) => value !== "all").length + (filters.searchFields.length < 4 ? 1 : 0);

    const types = useWordTypes(visibleCards, !showQuiz && !reviewIds, Boolean(selection));

    function startQuiz() {
        if (!selected.length || quiz.quizGenerating) return;
        setShowQuiz(true);
        document.querySelector(".page-wrap")?.scrollTo({ top: 0 });
        window.scrollTo({ top: 0 });
        void quiz.generateQuiz({ cards: selected, questionCount: selected.length });
    }

    if (reviewIds) return <ReviewProvider selectedIds={reviewIds}>
        <ReviewScreen onCloseSet={() => setReviewIds(null)} />
    </ReviewProvider>;

    if (showQuiz) return <QuizScreen quiz={quiz} practice={false} onClose={() => setShowQuiz(false)}
        selection={{ size: new Set(selected.map((card) => quizWordKey(card.word))).size, start: startQuiz }} />;

    return <>
        {!selectedOnly && <>
            <div className="view-toolbar">
                <div className="search-box">
                    <Search size={15} />
                    <input value={filters.search} onChange={(event) => {
                        const search = event.target.value;
                        setFilters((previous) => ({ ...previous, search }));
                    }} placeholder="Search vocabulary..." />
                </div>
                <label className="word-sort-control">Sort
                    <select aria-label="Sort words" value={filters.sort} onChange={(event) => {
                        const sort = event.target.value as WordSort;
                        setFilters((previous) => ({ ...previous, sort }));
                    }}>
                        <option value="added-newest">Recently added</option>
                        <option value="added-oldest">Oldest added</option>
                        <option value="due-soonest">Due soonest</option>
                        <option value="due-latest">Due latest</option>
                        <option value="status">Card status</option>
                        <option value="folder">Folder A–Z</option>
                        <option value="language">Source language A–Z</option>
                    </select>
                </label>
                <button className={`ghost-button filter-toggle ${filtersOpen ? "active" : ""}`} onClick={() => setFiltersOpen((value) => !value)}>
                    <Settings2 size={14} /> Filters{wordFilterCount ? ` (${wordFilterCount})` : ""}
                </button>
            </div>
            {filtersOpen && <WordFiltersPanel filters={filters} onChange={setFilters} />}
        </>}
        <WordSelection visible={visibleCards} selection={selection} onChange={(ids) => {
            setSelection(ids);
            if (!ids?.size) setSelectedOnly(false);
        }} onQuiz={startQuiz} onReview={() => setReviewIds(shuffle(selected.map((card) => card.id)))}
            selectedOnly={selectedOnly} setSelectedOnly={setSelectedOnly}
            generating={quiz.quizGenerating} moving={moving} setMoving={setMoving} />
        <div className="word-list" ref={types.listRef}>
            {visibleCards.length ? visibleCards.map((card, index) => {
                const checked = selection?.has(card.id);
                const type = types.typeFor(card);
                const title = <><strong>{card.word}</strong>
                    <small className="word-type" title={type === "—" ? "Word type temporarily unavailable" : undefined}>{type}</small>
                </>;
                const content = <div className="word-main">
                    {selection ? <div className="word-title">{title}</div>
                        : <button type="button" className="word-title word-title-button" onClick={() => openWordDetail(card)}>{title}</button>}
                    <span>{card.meaning || "Meaning to be added"}</span>
                </div>;
                const details = <>
                    <div className="word-folder">{folders.find((folder) => folder.id === card.folderId)?.name ?? "Unsorted"}</div>
                    <div><span className={`state-tag state-${card.state}`}>{card.state}</span></div>
                    <div className="word-due"><DueIn dueAt={card.dueAt} /></div>
                </>;
                if (selection) return <label className={`word-row selectable-word ${checked ? "selected" : ""}`} key={card.id} data-index={index}>
                    <input type="checkbox" aria-label={`Select ${card.word}`} checked={checked} disabled={moving} onChange={() => {
                        const next = new Set(selection);
                        if (checked) next.delete(card.id);
                        else next.add(card.id);
                        if (!next.size) setSelectedOnly(false);
                        setSelection(next);
                    }} />
                    {content}{details}
                </label>;
                return <div className="word-row" key={card.id} data-index={index}>
                    {content}{details}<WordRowActions card={card} />
                </div>;
            }) : <div className="no-results">No words match these filters.</div>}
        </div>
    </>;
}
