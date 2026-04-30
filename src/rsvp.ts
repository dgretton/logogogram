import type { ReaderSettings } from "./types";

export const defaultSettings: ReaderSettings = {
  wpm: 450,
  sentencePause: 260,
  fontSize: 58,
  fieldWidth: 720,
  fieldHeight: 230,
  contextWords: 4,
  pageZoom: 1,
  wordColor: "#18211f",
  orpColor: "#e34d3e",
  fieldColor: "#fffaf0",
  fieldBackground: "#17251f",
  followCurrent: true,
  showContext: true,
};

export function getOrpIndex(word: string): number {
  const cleanLength = visibleLength(word);

  if (cleanLength <= 1) return 0;
  if (cleanLength <= 5) return 1;
  if (cleanLength <= 9) return 2;
  if (cleanLength <= 13) return 3;
  return 4;
}

export function splitAtOrp(word: string) {
  if (!word) {
    return { before: "", orp: "", after: "" };
  }

  const index = Math.min(getOrpIndex(word), word.length - 1);

  return {
    before: word.slice(0, index),
    orp: word.slice(index, index + 1),
    after: word.slice(index + 1),
  };
}

export function isSentenceEnd(word: string): boolean {
  return /[.!?]["')\]}]*$/.test(word);
}

function visibleLength(word: string): number {
  return word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "").length;
}
