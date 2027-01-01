import { wordTypes, type WordForms } from "@/lib/types";
import { asText as text } from "@/lib/server/gemini";

export const wordTypeInstructions = `Classify the whole entry in its source language using its meaning for context.
Use exactly one lowercase English label: ${wordTypes.join(", ")}.
Use idiom for a fixed expression with a nonliteral meaning, phrase for other multi-word expressions.
A noun with its article is a noun and a verb with an infinitive marker is a verb.`;

// Gemini sometimes returns "" or "null" for fields that do not apply.
const optional = (value: unknown) => {
    const result = text(value);
    return result && !/^(null|none|n\/a|-)$/i.test(result) ? result : undefined;
};

export function parseForms(raw: Record<string, unknown>): WordForms {
    const partOfSpeech = wordTypes.find((item) => item === text(raw.partOfSpeech).toLowerCase()) ?? "other";
    const inflected = Array.isArray(raw.inflected)
        ? Array.from(new Set(raw.inflected.map(text).filter(Boolean))).slice(0, 20)
        : [];
    const forms: WordForms = {
        partOfSpeech,
        article: partOfSpeech === "noun" ? optional(raw.article) : undefined,
        plural: partOfSpeech === "noun" ? optional(raw.plural) : undefined,
        gender: partOfSpeech === "noun" ? optional(raw.gender) : undefined,
        perfect: partOfSpeech === "verb" ? optional(raw.perfect) : undefined,
        pastSimple: partOfSpeech === "verb" ? optional(raw.pastSimple) : undefined,
        separablePrefix: partOfSpeech === "verb" ? optional(raw.separablePrefix) : undefined,
        inflected: inflected.length ? inflected : undefined,
    };
    // Drop undefined keys so the stored JSON stays small.
    return JSON.parse(JSON.stringify(forms)) as WordForms;
}
