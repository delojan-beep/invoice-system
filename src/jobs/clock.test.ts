import { describe, expect, it } from "vitest";
import { isDailyDue, isMonthlyDue, isoWeekday, isWeeklyDue, localDate, localTime, parseClock, parseWeeklySchedule } from "./clock";

describe("localTime", () => {
  it("reads the wall clock in a timezone", () => {
    const now = new Date("2026-10-15T13:00:00Z");
    expect(localTime(now, "Asia/Colombo")).toEqual({ date: "2026-10-15", month: "2026-10", day: 15, minutes: 18 * 60 + 30 });
    expect(localTime(now, "America/Toronto")).toEqual({ date: "2026-10-15", month: "2026-10", day: 15, minutes: 9 * 60 });
  });

  it("crosses midnight into the next day ahead of UTC", () => {
    expect(localTime(new Date("2026-10-31T19:00:00Z"), "Asia/Colombo").date).toBe("2026-11-01");
  });
});

describe("parseClock", () => {
  it("reads HH:MM and falls back on bad input", () => {
    expect(parseClock("08:00", "08:00")).toBe(480);
    expect(parseClock("18:30", "08:00")).toBe(1110);
    expect(parseClock("25:00", "08:00")).toBe(480);
    expect(parseClock(null, "07:15")).toBe(435);
  });
});

describe("isDailyDue (CEO summary at 8:00 AM Toronto)", () => {
  const at = parseClock("08:00", "08:00");
  it("is not due before 8 local", () => {
    expect(isDailyDue(new Date("2026-10-28T11:59:00Z"), "America/Toronto", at)).toBe(false); // 7:59 EDT
  });
  it("is due from 8 local onwards", () => {
    expect(isDailyDue(new Date("2026-10-28T12:00:00Z"), "America/Toronto", at)).toBe(true); // 8:00 EDT
    expect(isDailyDue(new Date("2026-10-28T20:00:00Z"), "America/Toronto", at)).toBe(true);
  });
  it("follows daylight saving: 8:00 is 13:00 UTC after clocks go back", () => {
    expect(isDailyDue(new Date("2026-11-02T12:30:00Z"), "America/Toronto", at)).toBe(false); // 7:30 EST
    expect(isDailyDue(new Date("2026-11-02T13:00:00Z"), "America/Toronto", at)).toBe(true);
  });
});

describe("isMonthlyDue (15th at 6:30 PM Sri Lanka time)", () => {
  const at = parseClock("18:30", "18:30");
  it("is not due before the moment", () => {
    expect(isMonthlyDue(new Date("2026-10-15T12:59:00Z"), "Asia/Colombo", 15, at)).toBe(false); // 18:29
    expect(isMonthlyDue(new Date("2026-10-14T20:00:00Z"), "Asia/Colombo", 15, at)).toBe(false); // 15th 01:30
  });
  it("is due from then until the month ends", () => {
    expect(isMonthlyDue(new Date("2026-10-15T13:00:00Z"), "Asia/Colombo", 15, at)).toBe(true); // 18:30
    expect(isMonthlyDue(new Date("2026-10-20T00:00:00Z"), "Asia/Colombo", 15, at)).toBe(true);
  });
});

describe("localDate", () => {
  it("dates an instant in a timezone", () => {
    expect(localDate("2026-10-28T03:00:00Z", "America/Toronto")).toBe("2026-10-27");
    expect(localDate("2026-10-28T03:00:00Z", "Asia/Colombo")).toBe("2026-10-28");
  });
});

describe("isoWeekday", () => {
  it("numbers Monday 1 to Sunday 7", () => {
    expect(isoWeekday("2026-12-21")).toBe(1);
    expect(isoWeekday("2026-12-27")).toBe(7);
  });
});

describe("parseWeeklySchedule", () => {
  it("reads a valid weekday and time", () => {
    expect(parseWeeklySchedule({ weekday: 5, time: "17:45" })).toEqual({ weekday: 5, at: 17 * 60 + 45 });
    expect(parseWeeklySchedule({ weekday: 7, time: "00:00" })).toEqual({ weekday: 7, at: 0 });
  });

  it("falls back to Monday 9:00 when missing or invalid", () => {
    const monday9 = { weekday: 1, at: 9 * 60 };
    expect(parseWeeklySchedule(undefined)).toEqual(monday9);
    expect(parseWeeklySchedule(null)).toEqual(monday9);
    expect(parseWeeklySchedule("tuesday")).toEqual(monday9);
    expect(parseWeeklySchedule({})).toEqual(monday9);
    expect(parseWeeklySchedule({ weekday: 0, time: "09:00" })).toEqual(monday9);
    expect(parseWeeklySchedule({ weekday: 8, time: "09:00" })).toEqual(monday9);
    expect(parseWeeklySchedule({ weekday: "2", time: "09:00" })).toEqual(monday9);
    expect(parseWeeklySchedule({ weekday: 2.5, time: "09:00" })).toEqual(monday9);
  });

  it("keeps a valid weekday with a bad time, and the reverse", () => {
    expect(parseWeeklySchedule({ weekday: 3, time: "9am" })).toEqual({ weekday: 3, at: 9 * 60 });
    expect(parseWeeklySchedule({ weekday: 4, time: "24:00" })).toEqual({ weekday: 4, at: 9 * 60 });
  });
});

describe("isWeeklyDue (Monday 9:00 local, through the week)", () => {
  const at = parseClock("09:00", "09:00");
  it("is not due before 9 on Monday", () => {
    expect(isWeeklyDue(new Date("2026-12-21T03:29:00Z"), "Asia/Colombo", 1, at)).toBe(false); // Mon 08:59 Colombo
  });
  it("is due from 9 on Monday", () => {
    expect(isWeeklyDue(new Date("2026-12-21T03:30:00Z"), "Asia/Colombo", 1, at)).toBe(true); // Mon 09:00 Colombo
  });
  it("is due at any time later in the same week", () => {
    expect(isWeeklyDue(new Date("2026-12-23T12:00:00Z"), "Asia/Colombo", 1, at)).toBe(true); // Wed
    expect(isWeeklyDue(new Date("2026-12-27T12:00:00Z"), "Asia/Colombo", 1, at)).toBe(true); // Sun
  });
  it("is not due the Monday after, until 9 there", () => {
    expect(isWeeklyDue(new Date("2027-01-03T23:00:00Z"), "Asia/Colombo", 1, at)).toBe(false); // Mon 04:30 Colombo
    expect(isWeeklyDue(new Date("2027-01-04T03:30:00Z"), "Asia/Colombo", 1, at)).toBe(true); // Mon 09:00 Colombo
  });
  it("is due in a timezone still on Sunday, because that Sunday is the tail of last week (same claim key)", () => {
    const instant = new Date("2026-12-21T04:00:00Z");
    expect(isWeeklyDue(instant, "Asia/Colombo", 1, at)).toBe(true); // Mon 09:30, week W52
    expect(isWeeklyDue(instant, "America/Toronto", 1, at)).toBe(true); // Sun 23:00, week W51 (its Monday was 14 Dec)
  });
  it("is not due in a timezone where Monday has not started yet", () => {
    const instant = new Date("2026-12-14T12:00:00Z");
    expect(isWeeklyDue(instant, "America/Toronto", 1, at)).toBe(false); // Mon 07:00 Toronto
    expect(isWeeklyDue(instant, "Asia/Colombo", 1, at)).toBe(true); // Mon 17:30 Colombo
  });
});
