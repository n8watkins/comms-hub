// Settings, Data and storage: the sizes and the sentence that asks before anything is deleted.

import { describe, expect, it } from "vitest";
import type { RetentionPeriod, RetentionPreview } from "../api/types";
import { deletionSentence, storageSize } from "./Settings";

const MB = 1024 * 1024;
const LABELS: Record<RetentionPeriod, string> = { "30d": "30 days", "90d": "90 days", "6m": "6 months", "1y": "1 year", "2y": "2 years", forever: "Keep forever" };
const label = (id: RetentionPeriod) => LABELS[id];

function preview(rec: [RetentionPeriod, number], tx: [RetentionPeriod, number]): RetentionPreview {
  return { recordings: { period: rec[0], cutoff: null, count: rec[1], bytes: 0 }, transcripts: { period: tx[0], cutoff: null, count: tx[1] } };
}

describe("storageSize", () => {
  it("reads as the Android app shows it, in binary megabytes", () => {
    expect(storageSize(0)).toBe("0 MB");
    expect(storageSize(200)).toBe("0.1 MB");
    expect(storageSize(MB / 2)).toBe("0.5 MB");
    expect(storageSize(20 * MB)).toBe("20 MB");
    expect(storageSize(48 * MB + 1000)).toBe("48 MB");
    expect(storageSize(1229 * MB)).toBe("1.2 GB");
  });
});

describe("deletionSentence", () => {
  it("names both counts and one age when the periods match", () => {
    expect(deletionSentence(preview(["90d", 14], ["90d", 3]), label)).toBe("This deletes 14 recordings and 3 transcripts older than 90 days.");
  });

  it("names each age when they differ", () => {
    expect(deletionSentence(preview(["90d", 1], ["1y", 1_200]), label)).toBe("This deletes 1 recording older than 90 days and 1,200 transcripts older than 1 year.");
  });

  it("names only what is deleted", () => {
    expect(deletionSentence(preview(["30d", 2], ["forever", 0]), label)).toBe("This deletes 2 recordings older than 30 days.");
    expect(deletionSentence(preview(["forever", 0], ["6m", 1]), label)).toBe("This deletes 1 transcript older than 6 months.");
  });
});
