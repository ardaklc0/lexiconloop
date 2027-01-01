import { emptyArchive, type ReviewArchive } from "@/lib/review-history";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { CefrLevel, Folder, ReviewLog, ReviewRating, SentenceFeedback, WordFamily, WordForms, WordRecord, WordType, Workspace } from "@/lib/types";

type WorkspaceRow = Workspace;

type FolderRow = {
    id: string;
    name: string;
    description: string;
    color: string;
};

type WordRow = {
    id: string;
    folder_id: string | null;
    word: string;
    meaning: string;
    example_sentence: string | null;
    source_language: string;
    target_language: string;
    cefr_level: CefrLevel | null;
    part_of_speech: WordType | null;
    article: string | null;
    notes: string | null;
    created_at: string;
};

type ProgressRow = {
    word_id: string;
    state: WordRecord["state"];
    stability: number;
    difficulty: number;
    due_at: string;
    last_review_at: string | null;
    reps: number;
    lapses: number;
};

type ReviewLogRow = {
    id: string;
    word_id: string;
    rating: ReviewRating;
    reviewed_at: string;
    previous_state: WordRecord["state"] | null;
};

export async function loadWorkspaces(client: SupabaseClient, userId: string) {
    const { data, error } = await client.from("workspaces").select("id, name").eq("owner_id", userId).order("created_at");
    if (error) throw new Error(error.message);
    return (data ?? []) as WorkspaceRow[];
}

export async function insertWorkspace(client: SupabaseClient, userId: string, name: string) {
    const { data, error } = await client.from("workspaces").insert({ owner_id: userId, name }).select("id, name").single();
    if (error || !data) throw new Error(error?.message ?? "Workspace could not be created.");
    const { error: memberError } = await client.from("workspace_members").insert({ workspace_id: data.id, user_id: userId, role: "owner" });
    if (memberError) throw new Error(memberError.message);
    return data as WorkspaceRow;
}

export async function deleteWorkspace(client: SupabaseClient, userId: string, workspaceId: string) {
    const { error } = await client.from("workspaces").delete().eq("id", workspaceId).eq("owner_id", userId);
    if (error) throw new Error(error.message);
}

// The API returns at most 1000 rows per request (a Supabase default), so long tables are read page by page.
// Every query needs a stable order, otherwise pages can overlap or skip rows.
const PAGE_SIZE = 1000;
type PageResponse = { data: unknown[] | null; error: { message: string } | null };

export async function fetchAllRows<T>(readPage: (from: number, to: number) => PromiseLike<PageResponse>, options: { pageSize?: number; key?: (row: T) => string } = {}): Promise<T[]> {
    const pageSize = options.pageSize ?? PAGE_SIZE;
    const rows: T[] = [];
    for (let from = 0; ; from += pageSize) {
        const { data, error } = await readPage(from, from + pageSize - 1);
        if (error) throw new Error(error.message);
        rows.push(...((data ?? []) as T[]));
        if ((data?.length ?? 0) < pageSize) break;
    }
    // A row added while the pages were being read can shift the next page; it must not be counted twice.
    return options.key ? Array.from(new Map(rows.map((row) => [options.key!(row), row])).values()) : rows;
}

export async function loadReviewLogs(client: SupabaseClient, userId: string, workspaceId: string,
    filter: { since?: string; before?: string; wordId?: string }) {
    const rows = await fetchAllRows<ReviewLogRow>((from, to) => {
        const query = client.from("review_logs").select("id, word_id, rating, reviewed_at, previous_state")
            .eq("user_id", userId).eq("workspace_id", workspaceId);
        if (filter.wordId) query.eq("word_id", filter.wordId);
        if (filter.since) query.gte("reviewed_at", filter.since);
        if (filter.before) query.lt("reviewed_at", filter.before);
        return query.order("reviewed_at", { ascending: false }).order("id").range(from, to);
    }, { key: (row) => row.id });
    return rows.map((log): ReviewLog => ({
        id: log.id, wordId: log.word_id, rating: log.rating, reviewedAt: log.reviewed_at,
        previousState: log.previous_state ?? undefined,
    }));
}

type HistoryOptions = { timeZone?: string; wordId?: string; skip?: boolean };

async function loadHistory(client: SupabaseClient, userId: string, workspaceId: string, options: HistoryOptions) {
    if (options.skip) return { logs: [], archive: emptyArchive };
    if (options.wordId) return { logs: await loadReviewLogs(client, userId, workspaceId, { wordId: options.wordId }), archive: emptyArchive };

    const cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - 29);
    cutoff.setHours(0, 0, 0, 0);
    const before = cutoff.toISOString();
    const [logs, { data, error }] = await Promise.all([
        loadReviewLogs(client, userId, workspaceId, { since: before }),
        client.rpc("review_history_summary", {
            p_workspace_id: workspaceId, p_before: before,
            p_timezone: options.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
        }),
    ]);
    // During a rolling deployment, never present a 30-day slice as lifetime stats.
    if (error || !Array.isArray(data?.words) || !Array.isArray(data?.days)) {
        const older = await loadReviewLogs(client, userId, workspaceId, { before });
        return { logs: logs.concat(older), archive: emptyArchive };
    }
    const archive: ReviewArchive = { before, days: data.days, words: data.words };
    return { logs, archive };
}

export async function loadUserData(client: SupabaseClient, userId: string, workspaceId: string, options: HistoryOptions & { includeNotes?: boolean } = {}) {
    const includeNotes = options.includeNotes || Boolean(options.wordId);
    const wordColumns = "id,folder_id,word,meaning,example_sentence,source_language,target_language,cefr_level,created_at,"
        + "part_of_speech:forms->>partOfSpeech,article:forms->>article" + (includeNotes ? ",notes" : "");
    const [folderRows, wordRows, progressRows, history] = await Promise.all([
        fetchAllRows<FolderRow>((from, to) => client.from("folders").select("id, name, description, color").eq("user_id", userId).eq("workspace_id", workspaceId).order("created_at").order("id").range(from, to)),
        fetchAllRows<WordRow>((from, to) => client.from("words").select(wordColumns).eq("user_id", userId).eq("workspace_id", workspaceId).order("created_at", { ascending: false }).order("id").range(from, to), { key: (row) => row.id }),
        fetchAllRows<ProgressRow>((from, to) => client.from("word_progress").select("word_id, state, stability, difficulty, due_at, last_review_at, reps, lapses").eq("user_id", userId).eq("workspace_id", workspaceId).order("word_id").range(from, to), { key: (row) => row.word_id }),
        loadHistory(client, userId, workspaceId, options),
    ]);
    const progressByWord = new Map(progressRows.map((progress) => [progress.word_id, progress]));

    const folders: Folder[] = folderRows.map((folder) => ({
        id: folder.id,
        name: folder.name,
        description: folder.description,
        color: folder.color,
    }));

    const cards: WordRecord[] = wordRows.map((word) => {
        const progress = progressByWord.get(word.id);
        return {
            id: word.id,
            word: word.word,
            meaning: word.meaning,
            exampleSentence: word.example_sentence ?? undefined,
            folderId: word.folder_id ?? "",
            sourceLanguage: word.source_language,
            targetLanguage: word.target_language,
            cefrLevel: word.cefr_level ?? undefined,
            notes: word.notes ?? undefined,
            notesPending: !includeNotes,
            practicePending: true,
            familyPending: true,
            forms: word.part_of_speech ? { partOfSpeech: word.part_of_speech, article: word.article ?? undefined } : undefined,
            createdAt: word.created_at,
            state: progress?.state ?? "new",
            stability: progress?.stability ?? 0.25,
            difficulty: progress?.difficulty ?? 5,
            dueAt: progress?.due_at ?? new Date().toISOString(),
            lastReviewedAt: progress?.last_review_at ?? undefined,
            reps: progress?.reps ?? 0,
            lapses: progress?.lapses ?? 0,
        };
    });

    return { folders, cards, ...history };
}

export async function insertWord(
    client: SupabaseClient,
    userId: string,
    workspaceId: string,
    input: Pick<WordRecord, "word" | "meaning" | "exampleSentence" | "folderId" | "sourceLanguage" | "targetLanguage" | "cefrLevel" | "notes">,
) {
    const fields = {
        folder_id: input.folderId || null, word: input.word, meaning: input.meaning,
        example_sentence: input.exampleSentence ?? null, source_language: input.sourceLanguage,
        target_language: input.targetLanguage, cefr_level: input.cefrLevel ?? null, notes: input.notes ?? null,
    };
    const result = await client.rpc("create_vocabulary_word", { p_workspace_id: workspaceId, p_word: fields }).single<{ id: string; created_at: string }>();
    if (result.data) return { id: result.data.id, createdAt: result.data.created_at };
    // Only a missing function is safe to retry via the pre-015 path. Never replay a timed-out insert.
    if (result.error?.code !== "PGRST202") throw new Error(result.error?.message ?? "Word could not be created.");

    const { data: wordData, error: wordError } = await client
        .from("words")
        .insert({
            user_id: userId,
            workspace_id: workspaceId,
            ...fields,
        })
        .select("id, created_at")
        .single();

    if (wordError || !wordData) throw new Error(wordError?.message ?? "Word could not be created.");

    const { error: progressError } = await client.from("word_progress").insert({
        user_id: userId,
        workspace_id: workspaceId,
        word_id: wordData.id,
        state: "new",
        stability: 0.25,
        difficulty: 5,
        due_at: new Date().toISOString(),
        reps: 0,
        lapses: 0,
    });

    if (progressError) {
        await client.from("words").delete().eq("id", wordData.id).eq("user_id", userId);
        throw new Error(progressError.message);
    }

    return { id: wordData.id, createdAt: wordData.created_at };
}

export async function saveReview(
    client: SupabaseClient,
    workspaceId: string,
    card: WordRecord,
    rating: ReviewRating,
    next: Pick<WordRecord, "state" | "stability" | "difficulty" | "dueAt" | "lastReviewedAt" | "reps" | "lapses">,
) {
    const { error } = await client.rpc("save_review", {
        p_workspace_id: workspaceId,
        p_word_id: card.id,
        p_rating: rating,
        p_new_state: next.state,
        p_stability: next.stability,
        p_difficulty: next.difficulty,
        p_due_at: next.dueAt,
        p_reviewed_at: next.lastReviewedAt,
        p_reps: next.reps,
        p_lapses: next.lapses,
        p_previous_state: card.state,
        p_previous_due_at: card.dueAt,
    });

    if (error) throw new Error(error.message);
}

export async function insertFolder(client: SupabaseClient, userId: string, workspaceId: string, input: Pick<Folder, "name" | "description" | "color">) {
    const { data, error } = await client
        .from("folders")
        .insert({ user_id: userId, workspace_id: workspaceId, name: input.name, description: input.description, color: input.color })
        .select("id, name, description, color")
        .single();

    if (error || !data) throw new Error(error?.message ?? "Folder could not be created.");
    return data as FolderRow;
}

export async function updateWord(client: SupabaseClient, userId: string, workspaceId: string, wordId: string, input: Pick<WordRecord, "word" | "meaning" | "exampleSentence" | "folderId" | "sourceLanguage" | "targetLanguage" | "cefrLevel" | "notes"> & { resetForms?: boolean }) {
    const { error } = await client.from("words").update({
        // Derived data belongs to the old spelling, meaning or source language.
        ...(input.resetForms ? { forms: null, word_family: null, cloze_sentences: null } : {}),
        word: input.word,
        meaning: input.meaning,
        example_sentence: input.exampleSentence ?? null,
        folder_id: input.folderId || null,
        source_language: input.sourceLanguage,
        target_language: input.targetLanguage,
        cefr_level: input.cefrLevel ?? null,
        notes: input.notes ?? null,
        updated_at: new Date().toISOString(),
    }).eq("id", wordId).eq("user_id", userId).eq("workspace_id", workspaceId);

    if (error) throw new Error(error.message);
}

export async function moveWordsToFolder(client: SupabaseClient, userId: string, workspaceId: string, wordIds: string[], folderId: string) {
    if (!wordIds.length) return [];
    const { data, error } = await client.from("words")
        .update({ folder_id: folderId || null, updated_at: new Date().toISOString() })
        .eq("user_id", userId).eq("workspace_id", workspaceId)
        .in("id", wordIds).select("id");
    if (error) throw new Error(error.message);
    return (data ?? []).map((row) => String(row.id));
}

export async function deleteWord(client: SupabaseClient, userId: string, workspaceId: string, wordId: string) {
    const { error } = await client.from("words").delete().eq("id", wordId).eq("user_id", userId).eq("workspace_id", workspaceId);
    if (error) throw new Error(error.message);
}

export async function updateFolder(client: SupabaseClient, userId: string, workspaceId: string, folderId: string, input: Pick<Folder, "name" | "description" | "color">) {
    const { error } = await client.from("folders").update({
        name: input.name,
        description: input.description,
        color: input.color,
        updated_at: new Date().toISOString(),
    }).eq("id", folderId).eq("user_id", userId).eq("workspace_id", workspaceId);

    if (error) throw new Error(error.message);
}

export async function deleteFolder(client: SupabaseClient, userId: string, workspaceId: string, folderId: string) {
    const { error } = await client.from("folders").delete().eq("id", folderId).eq("user_id", userId).eq("workspace_id", workspaceId);
    if (error) throw new Error(error.message);
}

export async function saveWordTypes(client: SupabaseClient, userId: string, workspaceId: string,
    entries: { card: WordRecord; label: WordType }[]) {
    const { data, error } = await client.rpc("save_word_types", {
        p_workspace_id: workspaceId,
        p_entries: entries.map(({ card, label }) => ({
            id: card.id, word: card.word, meaning: card.meaning, source_language: card.sourceLanguage, label,
        })),
    });
    if (error?.code === "PGRST202") {
        const writes = await Promise.allSettled(entries.map(({ card, label }) =>
            saveWordForms(client, userId, workspaceId, card, { partOfSpeech: label, typeOnly: true })));
        return new Set(entries.filter((_, i) => {
            const write = writes[i];
            return write.status === "fulfilled" && write.value;
        }).map(({ card }) => card.id));
    }
    if (error) throw new Error(error.message);
    return new Set((data as { id: string }[]).map((row) => row.id));
}

export async function saveWordForms(client: SupabaseClient, userId: string, workspaceId: string, card: WordRecord, forms: WordForms) {
    // A late classification must never replace an edited word or richer grammar from Review.
    const query = client.from("words").update({ forms })
        .eq("id", card.id).eq("user_id", userId).eq("workspace_id", workspaceId)
        .eq("word", card.word).eq("meaning", card.meaning).eq("source_language", card.sourceLanguage);
    if (forms.typeOnly) query.is("forms", null);
    const { data, error } = await query.select("id");
    if (error) throw new Error(error.message);
    return Boolean(data?.length);
}

export async function insertSentenceAttempt(client: SupabaseClient, userId: string, workspaceId: string, wordId: string, sentence: string, feedback: SentenceFeedback) {
    const { error } = await client.from("sentence_attempts").insert({
        user_id: userId,
        workspace_id: workspaceId,
        word_id: wordId,
        sentence,
        corrected: feedback.corrected,
        is_natural: feedback.isNatural,
        cefr_estimate: feedback.cefrLevel ?? null,
        errors: feedback.errors,
    });
    if (error) throw new Error(error.message);
}

export async function saveWordFamily(client: SupabaseClient, userId: string, workspaceId: string, wordId: string, family: WordFamily) {
    const { error } = await client.from("words").update({ word_family: family }).eq("id", wordId).eq("user_id", userId).eq("workspace_id", workspaceId);
    if (error) throw new Error(error.message);
}

export async function saveClozeSentences(client: SupabaseClient, userId: string, workspaceId: string, wordId: string, sentences: string[]) {
    const { error } = await client.from("words").update({ cloze_sentences: sentences }).eq("id", wordId).eq("user_id", userId).eq("workspace_id", workspaceId);
    if (error) throw new Error(error.message);
}

export type GrammarAttemptInput = {
    wordId: string;
    mode: "reverse" | "cloze" | "form";
    formKind?: "article" | "plural" | "perfect" | "pastSimple" | "prefix";
    grade: "exact" | "accent" | "close" | "wrong";
    skipped: boolean;
};

export async function insertGrammarAttempt(client: SupabaseClient, userId: string, workspaceId: string, input: GrammarAttemptInput) {
    const { error } = await client.from("grammar_attempts").insert({
        user_id: userId,
        workspace_id: workspaceId,
        word_id: input.wordId,
        mode: input.mode,
        form_kind: input.formKind ?? null,
        grade: input.grade,
        skipped: input.skipped,
    });
    if (error) throw new Error(error.message);
}

export type RecentGrammarAttempt = Omit<GrammarAttemptInput, "wordId"> & { wordId: string; createdAt: string };
export type RecentSentenceAttempt = { wordId: string; isNatural: boolean | null; cefrEstimate: string | null; errors: Array<{ type: string; explanation: string }>; createdAt: string };

export async function loadRecentAttempts(client: SupabaseClient, userId: string, workspaceId: string, sinceIso: string) {
    type GrammarRow = { word_id: string; mode: GrammarAttemptInput["mode"]; form_kind: GrammarAttemptInput["formKind"] | null; grade: GrammarAttemptInput["grade"]; skipped: boolean; created_at: string; id: string };
    type SentenceRow = { word_id: string; is_natural: boolean | null; cefr_estimate: string | null; errors: unknown; created_at: string; id: string };
    const [grammar, sentences] = await Promise.all([
        fetchAllRows<GrammarRow>((from, to) => client.from("grammar_attempts").select("id, word_id, mode, form_kind, grade, skipped, created_at").eq("user_id", userId).eq("workspace_id", workspaceId).gte("created_at", sinceIso).order("created_at").order("id").range(from, to), { key: (row) => row.id }),
        fetchAllRows<SentenceRow>((from, to) => client.from("sentence_attempts").select("id, word_id, is_natural, cefr_estimate, errors, created_at").eq("user_id", userId).eq("workspace_id", workspaceId).gte("created_at", sinceIso).order("created_at").order("id").range(from, to), { key: (row) => row.id }),
    ]);
    return {
        grammar: grammar.map((row): RecentGrammarAttempt => ({ wordId: row.word_id, mode: row.mode, formKind: row.form_kind ?? undefined, grade: row.grade, skipped: row.skipped, createdAt: row.created_at })),
        sentences: sentences.map((row): RecentSentenceAttempt => ({ wordId: row.word_id, isNatural: row.is_natural, cefrEstimate: row.cefr_estimate, errors: Array.isArray(row.errors) ? row.errors as RecentSentenceAttempt["errors"] : [], createdAt: row.created_at })),
    };
}

export async function loadWeeklySummary<T>(client: SupabaseClient, userId: string, workspaceId: string, weekStart: string) {
    const { data, error } = await client.from("weekly_summaries").select("summary").eq("user_id", userId).eq("workspace_id", workspaceId).eq("week_start", weekStart).maybeSingle();
    if (error) throw new Error(error.message);
    return (data?.summary as T | undefined) ?? null;
}

export async function saveWeeklySummary(client: SupabaseClient, userId: string, workspaceId: string, weekStart: string, summary: unknown) {
    const { error } = await client.from("weekly_summaries").upsert({ user_id: userId, workspace_id: workspaceId, week_start: weekStart, summary }, { onConflict: "workspace_id,week_start" });
    if (error) throw new Error(error.message);
}

// Recent sentences the learner wrote that the AI had to correct, used for "which sentence is correct?" quiz questions.
export async function loadErroredSentences(client: SupabaseClient, userId: string, workspaceId: string, limit = 40) {
    const { data, error } = await client
        .from("sentence_attempts")
        .select("word_id, sentence, corrected, errors")
        .eq("user_id", userId)
        .eq("workspace_id", workspaceId)
        .order("created_at", { ascending: false })
        .limit(limit);
    if (error) throw new Error(error.message);
    return (data ?? []).flatMap((row) => {
        const errors = Array.isArray(row.errors) ? row.errors as Array<{ explanation?: string }> : [];
        if (!row.corrected || row.corrected === row.sentence || !errors.length) return [];
        return [{ wordId: row.word_id as string, sentence: row.sentence as string, corrected: row.corrected as string, explanation: errors[0]?.explanation ?? "" }];
    });
}

// A missed quiz word comes back in the review queue today. Only words due later are moved, never the other way round.
export async function pullWordsForward(client: SupabaseClient, userId: string, workspaceId: string, wordIds: string[], nowIso: string) {
    if (!wordIds.length) return;
    const { error } = await client.from("word_progress").update({ due_at: nowIso }).eq("user_id", userId).eq("workspace_id", workspaceId).in("word_id", wordIds).gt("due_at", nowIso);
    if (error) throw new Error(error.message);
}
