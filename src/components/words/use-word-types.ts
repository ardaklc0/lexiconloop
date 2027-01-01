import { useEffect, useRef, useState } from "react";
import { useAppData, type CloudContext } from "@/context/app-data-context";
import { saveWordTypes } from "@/lib/supabase/data";
import { requestWordTypes } from "@/lib/api-client";
import { hasGrammarForms } from "@/lib/grammar-languages";
import type { WordRecord, WordType } from "@/lib/types";

// Keep the AI result until its write succeeds, including across tab switches.
const pendingWrites = new Map<string, WordType>();
const keyFor = (card: WordRecord) => JSON.stringify([card.id, card.sourceLanguage, card.word, card.meaning]);
// The observer can still hold the old card until React commits the new list.
const justSaved = new WeakMap<WordRecord, WordType>();
const knownType = (card: WordRecord) => card.forms?.partOfSpeech ?? justSaved.get(card);
const inFlight = new Map<string, Promise<void>>();
const retryDelays = [2000, 10000];

async function classifyAndSave(cards: WordRecord[], cloud: CloudContext, setCards: ReturnType<typeof useAppData>["setCards"]) {
    const missing = cards.filter((card) => !pendingWrites.has(keyFor(card)));
    if (missing.length) {
        const types = await requestWordTypes(missing).catch(() => []);
        missing.forEach((card, index) => {
            const type = types[index];
            if (type) pendingWrites.set(keyFor(card), type);
        });
    }
    const entries = cards.flatMap((card) => {
        const label = pendingWrites.get(keyFor(card));
        return label ? [{ card, label }] : [];
    });
    if (!entries.length) return;
    const written = await saveWordTypes(cloud.client, cloud.userId, cloud.workspaceId, entries);
    const saved = new Map<string, WordType>();
    for (const { card, label } of entries) {
        if (!written.has(card.id)) continue;
        saved.set(keyFor(card), label);
        justSaved.set(card, label);
    }
    if (!saved.size) return;
    setCards((previous) => previous.map((card) => {
        const partOfSpeech = saved.get(keyFor(card));
        return partOfSpeech && !card.forms ? { ...card, forms: { partOfSpeech, typeOnly: true } } : card;
    }));
    saved.forEach((_, key) => pendingWrites.delete(key));
}

// Filtering or switching views can replace the observer while a batch is in flight.
async function loadTypes(batch: WordRecord[], cloud: CloudContext, setCards: ReturnType<typeof useAppData>["setCards"]) {
    const missing = batch.filter((card) => !knownType(card) && !inFlight.has(keyFor(card)));
    if (missing.length) {
        const request = classifyAndSave(missing, cloud, setCards).finally(() => {
            missing.forEach((card) => inFlight.delete(keyFor(card)));
        });
        missing.forEach((card) => inFlight.set(keyFor(card), request));
    }
    await Promise.allSettled(batch.map((card) => inFlight.get(keyFor(card))));
}

export function useReviewWordType(card: WordRecord) {
    const { getCloudContext, setCards } = useAppData();
    useEffect(() => {
        // Review already requests full grammar (including the type) for supported languages.
        if (card.practicePending || card.forms || hasGrammarForms(card.sourceLanguage)) return;
        const cloud = getCloudContext();
        if (cloud) void loadTypes([card], cloud, setCards);
    }, [card, getCloudContext, setCards]);
    return knownType(card);
}

export function useWordTypes(cards: WordRecord[], listVisible: boolean, selecting: boolean) {
    const { getCloudContext, setCards } = useAppData();
    const listRef = useRef<HTMLDivElement>(null);
    const [, refresh] = useState(0);
    const [unavailable, setUnavailable] = useState(() => new Set<string>());
    useEffect(() => {
        if (!listVisible || !listRef.current) return;
        const nearby = new Set<WordRecord>();
        const attempts = new Map<WordRecord, { count: number; next: number }>();
        let stopped = false;
        let running = false;
        let timer: number;
        setUnavailable(new Set());

        function schedule(delay = 0) {
            window.clearTimeout(timer);
            if (stopped || running || !navigator.onLine) return;
            let next = Infinity;
            for (const card of nearby) {
                if (!knownType(card)) next = Math.min(next, attempts.get(card)?.next ?? 0);
            }
            if (next < Infinity) timer = window.setTimeout(classify, Math.max(delay, next - Date.now()));
        }

        async function classify() {
            const ready = Array.from(nearby).filter((card) =>
                !knownType(card) && (attempts.get(card)?.next ?? 0) <= Date.now()
            );
            if (stopped || !navigator.onLine) return;
            if (!ready.length) {
                // Another view may have filled the cache during the debounce.
                refresh((n) => n + 1);
                schedule();
                return;
            }
            const cloud = getCloudContext();
            if (!cloud) return;
            const batch = ready.slice(0, 20);
            running = true;
            await loadTypes(batch, cloud, setCards);
            if (stopped) return;
            running = false;
            const failed: string[] = [];
            for (const card of batch) {
                if (knownType(card)) continue;
                const count = attempts.get(card)?.count ?? 0;
                const delay = retryDelays[count] ?? Infinity;
                attempts.set(card, { count: count + 1, next: Date.now() + delay });
                if (delay === Infinity) failed.push(keyFor(card));
            }
            if (failed.length) setUnavailable((prev) => new Set([...prev, ...failed]));
            refresh((n) => n + 1);
            schedule();
        }

        function onOnline() {
            attempts.clear();
            setUnavailable(new Set());
            schedule();
        }

        // Even with no search filter, only classify rows near the viewport.
        const observer = new IntersectionObserver((entries) => {
            for (const entry of entries) {
                const card = cards[Number(entry.target.getAttribute("data-index"))];
                if (entry.isIntersecting) nearby.add(card);
                else nearby.delete(card);
            }
            schedule(500);
        }, { rootMargin: "120px" });
        listRef.current.querySelectorAll("[data-index]").forEach((row) => observer.observe(row));
        window.addEventListener("online", onOnline);
        return () => {
            stopped = true;
            observer.disconnect();
            window.removeEventListener("online", onOnline);
            window.clearTimeout(timer);
        };
    }, [cards, listVisible, selecting, getCloudContext, setCards]);

    return { listRef, typeFor: (card: WordRecord) => knownType(card) ?? (unavailable.has(keyFor(card)) ? "—" : "…") };
}
