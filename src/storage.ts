import { defaultSettings } from "./rsvp";
import type { ReaderSettings, StoredProject } from "./types";

const SETTINGS_KEY = "logogogram:settings";
const PROJECTS_KEY = "logogogram:projects";

export function loadSettings(): ReaderSettings {
  const raw = localStorage.getItem(SETTINGS_KEY);

  if (!raw) return defaultSettings;

  try {
    const parsed = JSON.parse(raw) as Partial<ReaderSettings>;
    return { ...defaultSettings, ...parsed };
  } catch {
    return defaultSettings;
  }
}

export function saveSettings(settings: ReaderSettings) {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
}

export function getStoredProjects(): StoredProject[] {
  const raw = localStorage.getItem(PROJECTS_KEY);
  if (!raw) return [];

  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is StoredProject =>
        typeof item?.id === "string" &&
        typeof item?.name === "string" &&
        typeof item?.path === "string" &&
        typeof item?.addedAt === "number",
    );
  } catch {
    return [];
  }
}

export function saveStoredProjects(projects: StoredProject[]) {
  localStorage.setItem(PROJECTS_KEY, JSON.stringify(projects));
}

export function loadBookmarks(documentId: string): number[] {
  return loadNumberList(`logogogram:bookmarks:${documentId}`);
}

export function saveBookmarks(documentId: string, bookmarks: number[]) {
  localStorage.setItem(
    `logogogram:bookmarks:${documentId}`,
    JSON.stringify([...new Set(bookmarks)].sort((a, b) => a - b)),
  );
}

export function loadPosition(documentId: string): number {
  const value = Number(localStorage.getItem(`logogogram:position:${documentId}`));
  return Number.isFinite(value) ? value : 0;
}

export function savePosition(documentId: string, position: number) {
  localStorage.setItem(`logogogram:position:${documentId}`, String(position));
}

function loadNumberList(key: string): number[] {
  const raw = localStorage.getItem(key);

  if (!raw) return [];

  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((value) => Number.isFinite(value))
      : [];
  } catch {
    return [];
  }
}
