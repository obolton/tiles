import { describe, expect, test } from "vitest";
import { readableTextColor } from "../colors";

const DARK = "1a1a1a1a1a1a";
const LIGHT = "ffffffffffff";

describe("readableTextColor", () => {
  test.each([
    ["white", "ffffffffffff"],
    ["bright yellow", "ffffe6e60000"],
    ["a pale blue", "d9d9ececffff"],
    ["a mid green", "3333cccc6666"],
  ])("chooses dark text on %s", (_name, background) => {
    expect(readableTextColor([background])).toBe(DARK);
  });

  test.each([
    ["black", "000000000000"],
    ["the dark theme's background", "1a1a1a1a1a1a"],
    ["a deep blue", "00003333aaaa"],
    ["a dark red", "8b8b00000000"],
  ])("chooses light text on %s", (_name, background) => {
    expect(readableTextColor([background])).toBe(LIGHT);
  });

  test("chooses the text that stays readable across a gradient", () => {
    expect(readableTextColor(["ffffe6e60000", "ffffffffffff"])).toBe(DARK);
    expect(readableTextColor(["000000000000", "00003333aaaa"])).toBe(LIGHT);
    expect(readableTextColor(["1a1a1a1a1a1a", "88888888ffff"])).toBe(LIGHT);
  });

  test("reads colors in either case", () => {
    expect(readableTextColor(["FFFFE6E60000"])).toBe(DARK);
  });

  test("returns null for a color that is not valid", () => {
    expect(readableTextColor(["#ff0000"])).toBeNull();
    expect(readableTextColor(["ffffe6e60000", "yellow"])).toBeNull();
  });

  test("returns null without a background color", () => {
    expect(readableTextColor([])).toBeNull();
  });
});
