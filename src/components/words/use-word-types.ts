import { useEffect, useRef, useState } from "react";
import { requestWordTypes } from "@/lib/api-client";
import type { WordRecord, WordType } from "@/lib/types";

// Keep search results separate from forms. A label alone must not prevent full grammar enrichment in Review.
const cache = new Map<string, WordType>();
const keyFor = (card: WordRecord) => JSON.stringify([card.id, card.sourceLanguage, card.word, card.meaning]);
const knownType = (card: WordRecord) => {
    const type = card.forms?.partOfSpeech;
    return type && type !== "other" ? type : cache.get(keyFor(card));
};

export function useWordTypes(cards: WordRecord[], search: string, selecting: boolean) {
    const listRef = useRef<HTMLDivElement>(null);
    const [, refresh] = useState(0);
    const [failed, setFailed] = useState(false);
    const [retry, setRetry] = useState(0);
    useEffect(() => {
        setFailed(false);
        if (!search || !listRef.current) return;
        const pending = new Set<WordRecord>();
        const attempted = new Set<string>();
        let stopped = false;
        let running = false;
        let timer: number;

        async function classify() {
            if (running || stopped) return;
            running = true;
            while (!stopped && pending.size) {
                const batch = Array.from(pending).slice(0, 20);
                batch.forEach((card) => {
                    pending.delete(card);
                    attempted.add(card.id);
                });
                try {
                    const missing = batch.filter((card) => !knownType(card));
                    if (!missing.length) {
                        refresh((n) => n + 1);
                        continue;
                    }
                    const types = await requestWordTypes(missing);
                    missing.forEach((card, index) => {
                        const type = types[index];
                        if (type) cache.set(keyFor(card), type);
                        else if (!stopped) setFailed(true);
                    });
                    if (!stopped) refresh((n) => n + 1);
                } catch {
                    if (!stopped) setFailed(true);
                    break;
                }
            }
            running = false;
        }

        // A short query may match thousands of entries. Only classify results close to the viewport.
        const observer = new IntersectionObserver((entries) => {
            for (const entry of entries) {
                const card = cards[Number(entry.target.getAttribute("data-index"))];
                if (!entry.isIntersecting) pending.delete(card);
                else if (!knownType(card) && !attempted.has(card.id)) pending.add(card);
            }
            window.clearTimeout(timer);
            if (pending.size) timer = window.setTimeout(classify, 500);
        }, { rootMargin: "120px" });
        listRef.current.querySelectorAll("[data-index]").forEach((row) => observer.observe(row));
        return () => {
            stopped = true;
            observer.disconnect();
            window.clearTimeout(timer);
        };
    }, [cards, search, retry, selecting]);

    return { listRef, failed, retry: () => setRetry((n) => n + 1), typeFor: knownType };
}
