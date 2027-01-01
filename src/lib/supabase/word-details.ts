import type { CloudContext } from "@/context/app-data-context";
import type { WordRecord } from "@/lib/types";
import { fetchAllRows } from "@/lib/supabase/data";

export type DetailKind = "practice" | "detail" | "notes";

export function needsDetails(card: WordRecord, kind: DetailKind) {
    if (kind === "notes") return card.notesPending;
    return card.practicePending || (kind === "detail" && (card.familyPending || card.notesPending));
}

type Details = Partial<WordRecord> & { id: string };
type DetailRow = Pick<WordRecord, "id" | "word" | "meaning"> & {
    source_language: string;
    notes?: string | null;
    forms?: WordRecord["forms"] | null;
    cloze_sentences?: string[] | null;
    word_family?: WordRecord["wordFamily"] | null;
};

// Only apply fields that are still missing on the same version of the word.
export function mergeDetails(card: WordRecord, loaded: Details | undefined) {
    if (!loaded || card.id !== loaded.id) return card;
    const next = { ...card };
    if (card.notesPending && loaded.notesPending === false) {
        next.notes = loaded.notes;
        next.notesPending = false;
    }
    if (card.word === loaded.word && card.meaning === loaded.meaning && card.sourceLanguage === loaded.sourceLanguage) {
        if (card.practicePending && loaded.practicePending === false) {
            next.forms = loaded.forms ?? card.forms;
            next.clozeSentences = loaded.clozeSentences;
            next.practicePending = false;
        }
        if (card.familyPending && loaded.familyPending === false) {
            next.wordFamily = loaded.wordFamily;
            next.familyPending = false;
        }
    }
    return next;
}

export async function loadDetails(cloud: CloudContext, cards: WordRecord[], kind: DetailKind) {
    const pending = cards.filter((card) => needsDetails(card, kind));
    const loaded = new Map<string, Details>();
    if (!pending.length) return loaded;
    const words = () => cloud.client.from("words");
    if (kind === "notes" && pending.length > 100) {
        // Search and backups need the full notes index, including cards beyond PostgREST's page limit.
        const rows = await fetchAllRows<{ id: string; notes: string }>((from, to) =>
            words().select("id,notes").eq("user_id", cloud.userId).eq("workspace_id", cloud.workspaceId)
                .not("notes", "is", null).order("id").range(from, to));
        const notes = new Map(rows.map((row) => [row.id, row.notes]));
        for (const { id } of pending) loaded.set(id, { id, notes: notes.get(id), notesPending: false });
        return loaded;
    }
    const columns = kind === "notes" ? "id,notes" : "id,word,meaning,source_language,forms,cloze_sentences"
        + (kind === "detail" ? ",word_family,notes" : "");
    const { data, error } = await words().select(columns).eq("user_id", cloud.userId)
        .eq("workspace_id", cloud.workspaceId).in("id", pending.map((card) => card.id)).returns<DetailRow[]>();
    if (error) throw new Error(error.message);
    for (const row of data ?? []) {
        const item: Details = { id: row.id };
        if (kind !== "notes") Object.assign(item, {
            word: row.word, meaning: row.meaning, sourceLanguage: row.source_language,
            forms: row.forms ?? undefined, clozeSentences: row.cloze_sentences ?? undefined, practicePending: false,
        });
        if (kind !== "practice") Object.assign(item, { notes: row.notes ?? undefined, notesPending: false });
        if (kind === "detail") Object.assign(item, { wordFamily: row.word_family ?? undefined, familyPending: false });
        loaded.set(row.id, item);
    }
    if (pending.some((card) => !loaded.has(card.id))) throw new Error("Word details are unavailable. Refresh the vocabulary.");
    return loaded;
}
