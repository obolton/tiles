import type { ColorSchema } from "@/schema/Color";

const DARK_TEXT: ColorSchema = "1a1a1a1a1a1a";
const LIGHT_TEXT: ColorSchema = "ffffffffffff";

const COLOR_MATCH = /^[0-9a-f]{12}$/i;
const CHANNEL_MAX = 0xffff;

/** The share of each Display P3 channel in the luminance of a color. */
const LUMINANCE_WEIGHTS = [0.229, 0.6917, 0.0793];

function luminance(color: string): number | null {
  if (!COLOR_MATCH.test(color)) {
    return null;
  }
  return LUMINANCE_WEIGHTS.reduce((sum, weight, index) => {
    const channel = parseInt(color.slice(index * 4, index * 4 + 4), 16) / CHANNEL_MAX;
    const linear = channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    return sum + weight * linear;
  }, 0);
}

const DARK_LUMINANCE = luminance(DARK_TEXT) ?? 0;
const LIGHT_LUMINANCE = luminance(LIGHT_TEXT) ?? 1;

/** The WCAG contrast ratio of two luminances, from 1 (the same) to 21 (black on white). */
function contrast(a: number, b: number): number {
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

/**
 * The text color, dark or light, that is the more readable on every one of the given background
 * colors. Returns null when a color is not valid.
 */
export function readableTextColor(backgrounds: string[]): ColorSchema | null {
  const luminances: number[] = [];
  for (const background of backgrounds) {
    const value = luminance(background);
    if (value === null) {
      return null;
    }
    luminances.push(value);
  }
  if (luminances.length === 0) {
    return null;
  }
  const worst = (text: number) => Math.min(...luminances.map((value) => contrast(value, text)));
  return worst(DARK_LUMINANCE) >= worst(LIGHT_LUMINANCE) ? DARK_TEXT : LIGHT_TEXT;
}
