import { test, describe } from "node:test";
import * as assert from "node:assert";
import { resolveHealthRecordDate, todayInTimeZone } from "../worker/mcp";

// 2026-12-12 05:51:57 in Asia/Taipei; still 2026-12-11 in UTC.
const NOW = new Date("2026-12-11T21:51:57.000Z");

describe("todayInTimeZone", () => {
  test("reports the user's calendar day, not the Worker's UTC day", () => {
    assert.strictEqual(todayInTimeZone("Asia/Taipei", NOW), "2026-12-12");
    assert.strictEqual(todayInTimeZone("UTC", NOW), "2026-12-11");
    assert.strictEqual(todayInTimeZone("America/New_York", NOW), "2026-12-11");
  });

  test("falls back to UTC for a missing or invalid timezone", () => {
    assert.strictEqual(todayInTimeZone(undefined, NOW), "2026-12-11");
    assert.strictEqual(todayInTimeZone("Invalid/Timezone", NOW), "2026-12-11");
  });
});

describe("resolveHealthRecordDate", () => {
  test("defaults to the current time, keeping the time of day", () => {
    assert.strictEqual(
      resolveHealthRecordDate(undefined, "Asia/Taipei", NOW),
      "2026-12-11T21:51:57.000Z",
    );
  });

  test("normalizes timestamps with an explicit offset to UTC", () => {
    assert.strictEqual(
      resolveHealthRecordDate("2026-12-12T05:51:57+08:00", "Asia/Taipei", NOW),
      "2026-12-11T21:51:57.000Z",
    );
    assert.strictEqual(
      resolveHealthRecordDate("2026-12-11T21:51:57.000Z", "Asia/Taipei", NOW),
      "2026-12-11T21:51:57.000Z",
    );
  });

  test("reads a naive datetime in the user's timezone", () => {
    assert.strictEqual(
      resolveHealthRecordDate("2026-12-12T05:51:57", "Asia/Taipei", NOW),
      "2026-12-11T21:51:57.000Z",
    );
    assert.strictEqual(
      resolveHealthRecordDate("2026-12-12 05:51", "Asia/Taipei", NOW),
      "2026-12-11T21:51:00.000Z",
    );
  });

  test("reads a date-only value as noon in the user's timezone", () => {
    // Noon Taipei = 04:00 UTC, so the displayed date stays 2026-12-12.
    assert.strictEqual(
      resolveHealthRecordDate("2026-12-12", "Asia/Taipei", NOW),
      "2026-12-12T04:00:00.000Z",
    );
  });

  test("rejects invalid dates instead of storing them verbatim", () => {
    assert.throws(() => resolveHealthRecordDate("not-a-date", "Asia/Taipei", NOW), /Invalid date/);
    assert.throws(() => resolveHealthRecordDate("2026-02-30", "Asia/Taipei", NOW), /Invalid date/);
    assert.throws(
      () => resolveHealthRecordDate("2026-13-01T00:00:00Z", "Asia/Taipei", NOW),
      /Invalid date/,
    );
  });
});
