import { useEffect, useRef, useState } from "react";
import { requestWordTypes } from "@/lib/api-client";
import type { WordRecord, WordType } from "@/lib/types";

// A label alone must not prevent full grammar enrichment in Review.
const cache = new Map<string, WordType>();
const keyFor = (card: WordRecord) => JSON.stringify([card.id, card.sourceLanguage, card.word, card.meaning]);
const knownType = (card: WordRecord) => {
    const type = card.forms?.partOfSpeech;
    return type && type !== "other" ? type : cache.get(keyFor(card));
};

const inFlight = new Map<string, Promise<void>>();
const retryDelays = [2000, 10000];

// Filtering or switching views can replace the observer while a batch is in flight.
async function loadTypes(batch: WordRecord[], retry: boolean) {
    const missing = batch.filter((card) => !inFlight.has(keyFor(card)));
    if (missing.length) {
        const request = requestWordTypes(missing).then((types) => {
            missing.forEach((card, index) => {
                const type = types[index];
                if (type && (type !== "other" || retry)) cache.set(keyFor(card), type);
            });
        }).finally(() => {
            missing.forEach((card) => inFlight.delete(keyFor(card)));
        });
        missing.forEach((card) => inFlight.set(keyFor(card), request));
    }
    await Promise.allSettled(batch.map((card) => inFlight.get(keyFor(card))));
}

export function useWordTypes(cards: WordRecord[], listVisible: boolean, selecting: boolean) {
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
            const retry = attempts.has(ready[0]);
            const batch = ready.filter((card) => attempts.has(card) === retry).slice(0, 20);
            running = true;
            await loadTypes(batch, retry);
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
    }, [cards, listVisible, selecting]);

    return { listRef, typeFor: (card: WordRecord) => knownType(card) ?? (unavailable.has(keyFor(card)) ? "—" : "…") };
}
