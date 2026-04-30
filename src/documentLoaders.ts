import mammoth from "mammoth";
import * as pdfjsLib from "pdfjs-dist/legacy/build/pdf.mjs";
import pdfWorkerUrl from "pdfjs-dist/legacy/build/pdf.worker.mjs?url";
import { marked } from "marked";
import { readFile, readTextFile } from "@tauri-apps/plugin-fs";
import { basename } from "./fileSystem";
import { isSentenceEnd } from "./rsvp";
import type {
  DocumentKind,
  LoadedDocument,
  PageModel,
  TextBlock,
  WordToken,
} from "./types";

export const PDF_TEXT_SCALE = 1.35;
const TEXT_PAGE_TARGET = 360;

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

interface RawBlock {
  tag: TextBlock["tag"];
  text: string;
}

export async function loadDocumentFromPath(
  path: string,
  kind: DocumentKind,
): Promise<LoadedDocument> {
  const id = path;
  const title = basename(path);

  if (kind === "pdf") {
    const bytes = await readFile(path);
    // Copy into a fresh ArrayBuffer so pdfjs's worker can transfer ownership
    // without detaching a buffer that Tauri/IPC may still reference.
    const owned = new Uint8Array(bytes.byteLength);
    owned.set(bytes);
    return loadPdf(owned, id, path, title);
  }

  if (kind === "docx") {
    const bytes = await readFile(path);
    const result = await mammoth.convertToHtml({
      arrayBuffer: bytes.buffer.slice(
        bytes.byteOffset,
        bytes.byteOffset + bytes.byteLength,
      ) as ArrayBuffer,
    });
    return buildTextDocument(id, path, title, kind, result.value);
  }

  const text = await readTextFile(path);

  if (kind === "markdown") {
    const html = await marked.parse(text, { gfm: true });
    return buildTextDocument(id, path, title, kind, html);
  }

  return buildPlainTextDocument(id, path, title, text);
}

async function loadPdf(
  bytes: Uint8Array,
  id: string,
  path: string,
  title: string,
): Promise<LoadedDocument> {
  const pdf = await pdfjsLib.getDocument({
    data: bytes,
    disableStream: true,
    disableAutoFetch: true,
  }).promise;
  const tokens: WordToken[] = [];
  const pages: PageModel[] = [];

  for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
    const page = await pdf.getPage(pageNumber);
    const viewport = page.getViewport({ scale: PDF_TEXT_SCALE });
    const textContent = await page.getTextContent();
    const pageTokenIds: number[] = [];

    for (const item of textContent.items) {
      if (!("str" in item) || !item.str.trim()) continue;

      const transform = pdfjsLib.Util.transform(
        viewport.transform,
        item.transform,
      );
      const rawText = item.str;
      const width = Math.max(item.width * PDF_TEXT_SCALE, rawText.length * 5);
      const fontHeight = Math.max(
        Math.hypot(transform[2], transform[3]),
        item.height * PDF_TEXT_SCALE,
        8,
      );
      const x = transform[4];
      const top = transform[5] - fontHeight;
      const matches = Array.from(rawText.matchAll(/\S+/g));

      for (const match of matches) {
        const word = match[0];
        const start = match.index ?? 0;
        const preceding = rawText.slice(0, start);
        const wordX = x + (stringWeight(preceding) / stringWeight(rawText)) * width;
        const wordWidth =
          (stringWeight(word) / stringWeight(rawText)) * width || fontHeight;
        const id = tokens.length;

        tokens.push({
          id,
          text: word,
          pageIndex: pageNumber - 1,
          sentenceEnd: isSentenceEnd(word),
          paragraphEnd: Boolean("hasEOL" in item && item.hasEOL),
          rect: {
            x: wordX,
            y: top,
            width: Math.max(wordWidth, 4),
            height: Math.max(fontHeight * 1.12, 8),
          },
        });
        pageTokenIds.push(id);
      }
    }

    pages.push({
      pageIndex: pageNumber - 1,
      label: String(pageNumber),
      width: viewport.width,
      height: viewport.height,
      tokenIds: pageTokenIds,
    });
  }

  return {
    id,
    path,
    title,
    kind: "pdf",
    wordCount: tokens.length,
    pageCount: pages.length,
    tokens,
    pages,
    pdf,
  };
}

function buildTextDocument(
  id: string,
  path: string,
  title: string,
  kind: DocumentKind,
  html: string,
): LoadedDocument {
  const blocks = extractBlocks(html);
  return buildPagesFromBlocks(id, path, title, kind, blocks);
}

function buildPlainTextDocument(
  id: string,
  path: string,
  title: string,
  text: string,
): LoadedDocument {
  const blocks = text
    .split(/\n{2,}/)
    .map((paragraph) => paragraph.trim())
    .filter(Boolean)
    .map((paragraph) => ({ tag: "p" as const, text: paragraph }));

  return buildPagesFromBlocks(id, path, title, "text", blocks);
}

function buildPagesFromBlocks(
  id: string,
  path: string,
  title: string,
  kind: DocumentKind,
  rawBlocks: RawBlock[],
): LoadedDocument {
  const tokens: WordToken[] = [];
  const pages: PageModel[] = [];
  let currentPage = newTextPage(0);
  let pageWordCount = 0;

  const commitPage = () => {
    if (currentPage.tokenIds.length === 0) return;

    pages.push(currentPage);
    currentPage = newTextPage(pages.length);
    pageWordCount = 0;
  };

  for (const rawBlock of rawBlocks) {
    const words = tokenizeWords(rawBlock.text);
    if (words.length === 0) continue;

    let offset = 0;

    while (offset < words.length) {
      const remainingRoom = Math.max(TEXT_PAGE_TARGET - pageWordCount, 80);
      const chunkWords = words.slice(offset, offset + remainingRoom);

      if (
        pageWordCount > 0 &&
        pageWordCount + chunkWords.length > TEXT_PAGE_TARGET + 60
      ) {
        commitPage();
        continue;
      }

      const block: TextBlock = {
        id: `${currentPage.pageIndex}:${currentPage.blocks?.length ?? 0}:${offset}`,
        tag: rawBlock.tag,
        tokenIds: [],
      };

      chunkWords.forEach((word, index) => {
        const tokenId = tokens.length;

        tokens.push({
          id: tokenId,
          text: word,
          pageIndex: currentPage.pageIndex,
          sentenceEnd: isSentenceEnd(word),
          paragraphEnd: index === chunkWords.length - 1,
        });
        block.tokenIds.push(tokenId);
        currentPage.tokenIds.push(tokenId);
      });

      currentPage.blocks?.push(block);
      pageWordCount += chunkWords.length;
      offset += chunkWords.length;

      if (pageWordCount >= TEXT_PAGE_TARGET) {
        commitPage();
      }
    }
  }

  commitPage();

  if (pages.length === 0) {
    pages.push(newTextPage(0));
  }

  return {
    id,
    path,
    title,
    kind,
    wordCount: tokens.length,
    pageCount: pages.length,
    tokens,
    pages,
  };
}

function extractBlocks(html: string): RawBlock[] {
  const parser = new DOMParser();
  const document = parser.parseFromString(html, "text/html");
  const selectors = "h1,h2,h3,p,li,blockquote,pre";
  const elements = Array.from(document.body.querySelectorAll(selectors));
  const blocks = elements
    .map((element) => ({
      tag: normalizeTag(element.tagName.toLowerCase()),
      text: (element.textContent ?? "").replace(/\s+/g, " ").trim(),
    }))
    .filter((block) => block.text.length > 0);

  if (blocks.length > 0) return blocks;

  const fallback = (document.body.textContent ?? "").trim();
  return fallback ? [{ tag: "p", text: fallback }] : [];
}

function normalizeTag(tag: string): TextBlock["tag"] {
  if (tag === "h1") return "h1";
  if (tag === "h2") return "h2";
  if (tag === "h3") return "h3";
  if (tag === "li") return "li";
  if (tag === "blockquote") return "quote";
  if (tag === "pre") return "code";
  return "p";
}

function tokenizeWords(text: string): string[] {
  return Array.from(text.matchAll(/\S+/g), (match) => match[0]);
}

function newTextPage(pageIndex: number): PageModel {
  return {
    pageIndex,
    label: String(pageIndex + 1),
    width: 760,
    height: 980,
    tokenIds: [],
    blocks: [],
  };
}

function stringWeight(text: string): number {
  return Math.max(text.replace(/\s/g, "").length + text.length * 0.35, 1);
}
