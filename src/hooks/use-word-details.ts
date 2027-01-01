import { useEffect, useRef, useState } from "react";
import { useAppData } from "@/context/app-data-context";
import { loadDetails, mergeDetails, needsDetails, type DetailKind } from "@/lib/supabase/word-details";
import type { WordRecord } from "@/lib/types";

export function useWordDetails(cards: WordRecord[], kind: DetailKind) {
    const { getCloudContext, setCards } = useAppData();
    const [failed, setFailed] = useState("");
    const needed = cards.filter((card) => needsDetails(card, kind));
    const key = needed.length ? JSON.stringify([kind, ...needed.map((card) => card.id)]) : "";
    const [running, setRunning] = useState(false);
    const busy = useRef(false);

    useEffect(() => {
        if (!key || failed === key || running || busy.current) return;
        const cloud = getCloudContext();
        if (!cloud) return;
        busy.current = true;
        setRunning(true);
        loadDetails(cloud, needed, kind).then((loaded) => {
            if (needed.some((card) => needsDetails(mergeDetails(card, loaded.get(card.id)), kind))) {
                throw new Error("Word changed during loading.");
            }
            setCards((previous) => previous.map((card) => mergeDetails(card, loaded.get(card.id))));
            setFailed("");
        }).catch(() => setFailed(key)).finally(() => {
            busy.current = false;
            setRunning(false);
        });
    }, [key, failed, running, getCloudContext, kind, needed, setCards]);

    return { loading: Boolean(key), failed: Boolean(key && failed === key), retry: () => setFailed("") };
}
