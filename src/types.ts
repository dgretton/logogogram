export type DocumentKind = "pdf" | "markdown" | "docx" | "text";

export type FileKind = DocumentKind | "directory" | "unsupported";

export interface FileNode {
  id: string;
  name: string;
  path: string;
  kind: "directory" | "file";
  fileKind: FileKind;
  children?: FileNode[];
}

export interface StoredProject {
  id: string;
  name: string;
  path: string;
  addedAt: number;
}

export interface ProjectState {
  id: string;
  name: string;
  path: string;
  addedAt: number;
  tree: FileNode[];
  loading: boolean;
  error?: string;
}

export interface WordRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface WordToken {
  id: number;
  text: string;
  pageIndex: number;
  sentenceEnd: boolean;
  paragraphEnd: boolean;
  rect?: WordRect;
}

export interface TextBlock {
  id: string;
  tag: "h1" | "h2" | "h3" | "p" | "li" | "quote" | "code";
  tokenIds: number[];
}

export interface PageModel {
  pageIndex: number;
  label: string;
  width: number;
  height: number;
  tokenIds: number[];
  blocks?: TextBlock[];
}

export interface LoadedDocument {
  id: string;
  path: string;
  title: string;
  kind: DocumentKind;
  wordCount: number;
  pageCount: number;
  tokens: WordToken[];
  pages: PageModel[];
  pdf?: unknown;
}

export interface ReaderSettings {
  wpm: number;
  sentencePause: number;
  fontSize: number;
  fieldWidth: number;
  fieldHeight: number;
  contextWords: number;
  pageZoom: number;
  wordColor: string;
  orpColor: string;
  fieldColor: string;
  fieldBackground: string;
  followCurrent: boolean;
  showContext: boolean;
}

export interface ReadRange {
  start: number;
  end: number;
}
