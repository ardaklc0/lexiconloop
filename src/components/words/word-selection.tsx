import { useState } from "react";
import { BookOpenCheck, CheckSquare, FolderInput, ListChecks } from "lucide-react";
import { useAppData } from "@/context/app-data-context";
import { moveWordsToFolder } from "@/lib/supabase/data";
import { makeId } from "@/lib/ids";
import type { WordRecord } from "@/lib/types";

type QuizSet = { id: string; name: string; ids: string[] };

function loadSets(key: string): QuizSet[] {
    try {
        const sets = JSON.parse(localStorage.getItem(key) ?? "[]");
        if (Array.isArray(sets)) return sets.filter((set) => typeof set?.name === "string" && typeof set.id === "string" && Array.isArray(set.ids));
    } catch { /* Storage can be unavailable in private browsing. */ }
    return [];
}

type SelectionProps = {
    visible: WordRecord[];
    selection: Set<string> | null;
    selectedOnly: boolean;
    setSelectedOnly: (enabled: boolean) => void;
    onChange: (ids: Set<string> | null) => void;
    onQuiz: () => void;
    onReview: () => void;
    generating: boolean;
    moving: boolean;
    setMoving: (moving: boolean) => void;
};

export function WordSelection({ visible, selection, selectedOnly, setSelectedOnly, onChange, onQuiz, onReview, generating, moving, setMoving }: SelectionProps) {
    const { workspaceId, folders, cards, setCards, getCloudContext } = useAppData();
    const key = `lexicon-loop-quiz-sets:${workspaceId}`;
    const [sets, setSets] = useState(() => loadSets(key));
    const [panel, setPanel] = useState<"move" | "save" | "sets" | null>(null);
    const [name, setName] = useState("");
    const [destination, setDestination] = useState("");
    const [message, setMessage] = useState("");
    const count = selection?.size ?? 0;
    const allVisible = visible.length > 0 && visible.every((card) => selection?.has(card.id));

    function saveSets(next: QuizSet[]) {
        try {
            localStorage.setItem(key, JSON.stringify(next));
            setSets(next);
            return true;
        } catch {
            setMessage("Could not save word sets on this device.");
            return false;
        }
    }

    function openSet(set: QuizSet) {
        const saved = new Set(set.ids);
        const ids = new Set(cards.filter((card) => saved.has(card.id)).map((card) => card.id));
        setMessage(ids.size < saved.size ? "Some words in this set are no longer available." : "");
        onChange(ids);
        setSelectedOnly(ids.size > 0);
        setPanel(null);
    }

    async function move() {
        if (!selection?.size || moving || !destination) return;
        const folder = folders.find((item) => item.id === destination);
        if (!folder && destination !== "unsorted") return;
        const folderId = folder?.id ?? "";
        const cloud = getCloudContext();
        if (!cloud) return setMessage("Sign in to move words.");
        setMoving(true);
        setMessage("");
        const remaining = new Set(selection);
        try {
            // Bound the Supabase IN filter length even when all search results are selected.
            while (remaining.size) {
                const batch = Array.from(remaining).slice(0, 100);
                const moved = new Set(await moveWordsToFolder(cloud.client, cloud.userId, cloud.workspaceId, batch, folderId));
                moved.forEach((id) => remaining.delete(id));
                setCards((items) => items.map((card) => moved.has(card.id) ? { ...card, folderId } : card));
                if (moved.size !== batch.length) throw new Error("Some words could not be moved.");
            }
            setMessage(`Moved ${count} ${count === 1 ? "word" : "words"} to ${folder?.name ?? "Unsorted"}.`);
            onChange(null);
            setPanel(null);
            setDestination("");
        } catch {
            onChange(remaining);
            setMessage(`Could not move ${remaining.size} of ${count}. The remaining words are still selected.`);
        } finally {
            setMoving(false);
        }
    }

    return <div className={selection ? "word-selection selecting" : "word-selection"}>
        <div className="selection-bar">
            {selection ? <>
                <button className="text-button" aria-pressed={selectedOnly} disabled={!count || moving}
                    onClick={() => setSelectedOnly(!selectedOnly)}>{selectedOnly ? "Back to list" : `View selected (${count})`}</button>
                {selectedOnly ? <strong aria-live="polite">{count} selected</strong> : <button className="text-button" disabled={!visible.length || moving} onClick={() => {
                    const next = new Set(selection);
                    visible.forEach(({ id }) => allVisible ? next.delete(id) : next.add(id));
                    onChange(next);
                }}>{allVisible ? "Deselect" : "Select"} all ({visible.length})</button>}
                <button className="text-button" disabled={moving} onClick={() => { onChange(null); setPanel(null); setMessage(""); }}>Cancel</button>
            </> : <>
                <span>Showing {visible.length} of {cards.length} words</span>
                {sets.length > 0 && <button className="text-button" onClick={() => { setPanel(panel === "sets" ? null : "sets"); setMessage(""); }}>Word sets ({sets.length})</button>}
                <button className="text-button" disabled={!cards.length} onClick={() => { onChange(new Set()); setPanel(null); setMessage(""); }}><CheckSquare size={14} /> Select</button>
            </>}
        </div>
        {selection && <div className="selection-actions selection-tools">
            <button className="primary-button" disabled={!count || moving} onClick={onReview}><BookOpenCheck size={15} />Review</button>
            <button className="ghost-button" disabled={!count || generating || moving} onClick={onQuiz}><ListChecks size={15} />Quiz</button>
            <button className="ghost-button" disabled={!count || moving} onClick={() => setPanel(panel === "save" ? null : "save")}>Save set</button>
            <button className="ghost-button" disabled={!count || moving} onClick={() => setPanel(panel === "move" ? null : "move")}><FolderInput size={15} />Move</button>
        </div>}
        {panel === "move" && <form className="selection-actions" onSubmit={(event) => { event.preventDefault(); void move(); }}>
            <select aria-label="Destination folder" required disabled={moving} value={destination} onChange={(event) => setDestination(event.target.value)}>
                <option value="">Choose folder</option>
                {folders.map((folder) => <option key={folder.id} value={folder.id}>{folder.name}</option>)}
                <option value="unsorted">Unsorted</option>
            </select>
            <button className="ghost-button" disabled={!count || !destination || moving}>{moving ? "Moving…" : `Move ${count}`}</button>
        </form>}
        {panel === "save" && <form className="selection-actions" onSubmit={(event) => {
            event.preventDefault();
            if (!selection?.size || !name.trim()) return;
            if (sets.some((set) => set.name.toLowerCase() === name.trim().toLowerCase())) return setMessage("Choose a different set name.");
            if (!saveSets([...sets, { id: makeId(), name: name.trim(), ids: Array.from(selection) }])) return;
            setMessage("Word set saved on this device.");
            setName("");
            setPanel(null);
        }}>
            <input aria-label="Word set name" placeholder="Word set name" maxLength={60} value={name} onChange={(event) => { setName(event.target.value); setMessage(""); }} />
            <button className="ghost-button" disabled={!count || !name.trim()}>Save</button>
        </form>}
        {panel === "sets" && sets.map((set) => <div className="selection-bar" key={set.id}>
            <button className="text-button" onClick={() => openSet(set)}>{set.name} ({set.ids.length})</button>
            <button className="text-button" onClick={() => {
                if (window.confirm(`Delete word set “${set.name}”? Your words will stay in the library.`)) saveSets(sets.filter((item) => item.id !== set.id));
            }}>Delete set</button>
        </div>)}
        {message && <div role="status">{message}</div>}
    </div>;
}
