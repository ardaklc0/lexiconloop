import type { ReviewLog } from "@/lib/types";

export const calculateStreak = (logs: ReviewLog[], now = new Date(), olderDays: string[] = []) => {
    const reviewedDays = new Set(logs.map((log) => {
        const date = new Date(log.reviewedAt);
        return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
    }));
    for (const day of olderDays) reviewedDays.add(new Date(`${day}T00:00:00`).getTime());
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const cursor = new Date(today);
    if (!reviewedDays.has(cursor.getTime())) cursor.setDate(cursor.getDate() - 1);
    let streak = 0;
    while (reviewedDays.has(cursor.getTime())) {
        streak += 1;
        cursor.setDate(cursor.getDate() - 1);
    }
    return streak;
};

export const getTodayLogs = (logs: ReviewLog[], now = new Date()) =>
    logs.filter((log) => new Date(log.reviewedAt).toDateString() === now.toDateString());
