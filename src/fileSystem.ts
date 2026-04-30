import { readDir, stat } from "@tauri-apps/plugin-fs";
import type {
  DocumentKind,
  FileKind,
  FileNode,
  StoredProject,
  ProjectState,
} from "./types";

const IGNORED_DIRS = new Set([
  ".git",
  ".hg",
  ".svn",
  "node_modules",
  ".obsidian",
  ".trash",
]);

const MAX_DEPTH = 7;
const MAX_ENTRIES_PER_DIR = 600;

export function getFileKind(name: string): FileKind {
  const lower = name.toLowerCase();

  if (lower.endsWith(".pdf")) return "pdf";
  if (lower.endsWith(".md") || lower.endsWith(".markdown")) return "markdown";
  if (lower.endsWith(".docx")) return "docx";
  if (lower.endsWith(".txt") || lower.endsWith(".text")) return "text";
  return "unsupported";
}

export function isDocumentKind(kind: FileKind): kind is DocumentKind {
  return (
    kind === "pdf" ||
    kind === "markdown" ||
    kind === "docx" ||
    kind === "text"
  );
}

export function joinPath(parent: string, name: string): string {
  if (parent.endsWith("/")) return `${parent}${name}`;
  return `${parent}/${name}`;
}

export function basename(path: string): string {
  const trimmed = path.replace(/\/+$/, "");
  const slash = trimmed.lastIndexOf("/");
  return slash === -1 ? trimmed : trimmed.slice(slash + 1);
}

export async function scanProject(rootPath: string): Promise<FileNode[]> {
  return scanDirectory(rootPath, 0);
}

async function scanDirectory(path: string, depth: number): Promise<FileNode[]> {
  if (depth > MAX_DEPTH) return [];

  let entries;
  try {
    entries = await readDir(path);
  } catch {
    return [];
  }

  const nodes: FileNode[] = [];
  let count = 0;

  for (const entry of entries) {
    count += 1;
    if (count > MAX_ENTRIES_PER_DIR) break;

    const name = entry.name;
    if (!name) continue;
    if (name.startsWith(".") && name !== ".notes") continue;

    const childPath = joinPath(path, name);

    if (entry.isDirectory) {
      if (IGNORED_DIRS.has(name.toLowerCase())) continue;

      const children = await scanDirectory(childPath, depth + 1);
      if (children.length === 0) continue;

      nodes.push({
        id: childPath,
        name,
        path: childPath,
        kind: "directory",
        fileKind: "directory",
        children,
      });
    } else if (entry.isFile) {
      const fileKind = getFileKind(name);
      if (!isDocumentKind(fileKind)) continue;

      nodes.push({
        id: childPath,
        name,
        path: childPath,
        kind: "file",
        fileKind,
      });
    }
  }

  return sortNodes(nodes);
}

export function projectFromStored(project: StoredProject): ProjectState {
  return {
    id: project.id,
    name: project.name,
    path: project.path,
    addedAt: project.addedAt,
    tree: [],
    loading: false,
  };
}

export async function getFileMtime(path: string): Promise<number> {
  try {
    const info = await stat(path);
    if (info.mtime) return new Date(info.mtime).getTime();
  } catch {
    // ignore
  }
  return 0;
}

function sortNodes(nodes: FileNode[]): FileNode[] {
  return nodes.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === "directory" ? -1 : 1;
    return a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
  });
}
