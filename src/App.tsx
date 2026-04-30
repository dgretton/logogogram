import {
  Bookmark,
  BookOpen,
  ChevronDown,
  ChevronRight,
  FileText,
  Folder,
  FolderOpen,
  Gauge,
  Highlighter,
  LocateFixed,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Settings2,
  SkipBack,
  SkipForward,
  SlidersHorizontal,
  Trash2,
  X,
} from "lucide-react";
import type { CSSProperties, PointerEvent } from "react";
import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { watch, type UnwatchFn } from "@tauri-apps/plugin-fs";
import {
  basename,
  isDocumentKind,
  projectFromStored,
  scanProject,
} from "./fileSystem";
import { loadDocumentFromPath, PDF_TEXT_SCALE } from "./documentLoaders";
import { splitAtOrp } from "./rsvp";
import {
  getStoredProjects,
  loadBookmarks,
  loadPosition,
  loadSettings,
  saveBookmarks,
  savePosition,
  saveSettings,
  saveStoredProjects,
} from "./storage";
import type {
  FileNode,
  LoadedDocument,
  PageModel,
  ProjectState,
  ReadRange,
  ReaderSettings,
  StoredProject,
  TextBlock,
  WordToken,
} from "./types";

const EMPTY_PROJECTS: ProjectState[] = [];

type CurrentIndexStore = {
  get: () => number;
  getSnapshot: () => number;
  set: (index: number) => void;
  subscribe: (listener: () => void) => () => void;
};

type CurrentIndexUpdate = number | ((index: number) => number);
type PlaybackScheduleMode = "reset" | "continue" | "rephase";

function createCurrentIndexStore(initialIndex = 0): CurrentIndexStore {
  let current = initialIndex;
  const listeners = new Set<() => void>();

  return {
    get: () => current,
    getSnapshot: () => current,
    set: (index: number) => {
      if (index === current) return;
      current = index;
      listeners.forEach((listener) => listener());
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

function useCurrentIndex(store: CurrentIndexStore) {
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
}

function useCurrentPageIndex(
  store: CurrentIndexStore,
  document: LoadedDocument | null,
) {
  const [pageIndex, setPageIndex] = useState(() =>
    currentPageIndex(document, store.get()),
  );
  const pageIndexRef = useRef(pageIndex);

  useEffect(() => {
    const updatePageIndex = () => {
      const nextPageIndex = currentPageIndex(document, store.get());
      if (pageIndexRef.current === nextPageIndex) return;

      pageIndexRef.current = nextPageIndex;
      setPageIndex(nextPageIndex);
    };

    pageIndexRef.current = currentPageIndex(document, store.get());
    setPageIndex(pageIndexRef.current);
    updatePageIndex();
    return store.subscribe(updatePageIndex);
  }, [document, store]);

  return pageIndex;
}

export default function App() {
  const currentIndexStore = useMemo(() => createCurrentIndexStore(), []);
  const [projects, setProjects] = useState<ProjectState[]>(() =>
    getStoredProjects().map(projectFromStored),
  );
  const [hydrated, setHydrated] = useState(false);
  const [document, setDocument] = useState<LoadedDocument | null>(null);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [settings, setSettings] = useState<ReaderSettings>(() => loadSettings());
  const [range, setRange] = useState<ReadRange | null>(null);
  const [bookmarks, setBookmarks] = useState<number[]>([]);
  const [playing, setPlaying] = useState(false);
  const [loadingDocument, setLoadingDocument] = useState(false);
  const [documentError, setDocumentError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [dragAnchor, setDragAnchor] = useState<number | null>(null);
  const [dragCurrent, setDragCurrent] = useState<number | null>(null);
  const viewerRef = useRef<HTMLDivElement>(null);
  const watchers = useRef<Map<string, UnwatchFn>>(new Map());
  const documentRef = useRef<LoadedDocument | null>(null);
  const settingsRef = useRef(settings);
  const playingRef = useRef(playing);
  const endIndexRef = useRef(0);
  const playbackTimeoutRef = useRef<number | null>(null);
  const playbackStepStartRef = useRef<number | null>(null);
  const playbackStepDelayRef = useRef<number | null>(null);
  const pendingCurrentIndexRef = useRef<number | null>(null);
  const lastCurrentTokenRef = useRef<HTMLElement | null>(null);
  const lastScrolledPageRef = useRef<number | null>(null);
  const tokenElementsRef = useRef<Map<number, HTMLElement>>(new Map());

  const bookmarkSet = useMemo(() => new Set(bookmarks), [bookmarks]);

  documentRef.current = document;
  settingsRef.current = settings;
  playingRef.current = playing;

  const activeRange = useMemo(() => {
    if (dragAnchor !== null && dragCurrent !== null) {
      return normalizeRange(dragAnchor, dragCurrent);
    }

    return range;
  }, [dragAnchor, dragCurrent, range]);

  const endIndex = range?.end ?? Math.max((document?.tokens.length ?? 1) - 1, 0);
  endIndexRef.current = endIndex;

  const setCurrentIndex = useCallback(
    (update: CurrentIndexUpdate) => {
      const activeDocument = documentRef.current;
      const previous = currentIndexStore.get();
      const next = typeof update === "function" ? update(previous) : update;
      const maxIndex = Math.max((activeDocument?.tokens.length ?? 1) - 1, 0);
      currentIndexStore.set(clamp(Math.round(next), 0, maxIndex));
    },
    [currentIndexStore],
  );

  const registerTokenElement = useCallback(
    (tokenId: number, element: HTMLElement | null) => {
      if (element) {
        tokenElementsRef.current.set(tokenId, element);
      } else {
        tokenElementsRef.current.delete(tokenId);
      }
    },
    [],
  );

  const clearPlaybackTimer = useCallback(() => {
    if (playbackTimeoutRef.current !== null) {
      window.clearTimeout(playbackTimeoutRef.current);
      playbackTimeoutRef.current = null;
    }
  }, []);

  const schedulePlaybackStep = useCallback(
    function schedulePlaybackStep(mode: PlaybackScheduleMode = "continue") {
      clearPlaybackTimer();

      const activeDocument = documentRef.current;
      if (!playingRef.current || !activeDocument || activeDocument.tokens.length === 0) {
        playbackStepStartRef.current = null;
        playbackStepDelayRef.current = null;
        return;
      }

      const currentIndex = currentIndexStore.get();
      const currentEndIndex = endIndexRef.current;
      if (currentIndex >= currentEndIndex) {
        playbackStepStartRef.current = null;
        playbackStepDelayRef.current = null;
        setPlaying(false);
        return;
      }

      const now = performance.now();
      const delay = playbackDelayFor(
        activeDocument.tokens[currentIndex],
        settingsRef.current,
      );
      let remaining = delay;

      if (
        mode === "rephase" &&
        playbackStepStartRef.current !== null &&
        playbackStepDelayRef.current !== null
      ) {
        const elapsed = now - playbackStepStartRef.current;
        const phase = clamp(elapsed / Math.max(playbackStepDelayRef.current, 1), 0, 1);
        remaining = delay * (1 - phase);
        playbackStepStartRef.current = now - delay * phase;
      } else {
        playbackStepStartRef.current = now;
      }

      playbackStepDelayRef.current = delay;
      playbackTimeoutRef.current = window.setTimeout(() => {
        playbackTimeoutRef.current = null;
        if (!playingRef.current) return;

        setCurrentIndex((index) => Math.min(index + 1, endIndexRef.current));
        schedulePlaybackStep("continue");
      }, Math.max(0, remaining));
    },
    [clearPlaybackTimer, currentIndexStore, setCurrentIndex],
  );

  const reloadActiveDocument = useCallback(async () => {
    const active = documentRef.current;
    if (!active) return;

    try {
      const fileKind = active.kind;
      const reloaded = await loadDocumentFromPath(active.path, fileKind);
      const savedPosition = clamp(loadPosition(reloaded.id), 0, reloaded.tokens.length - 1);
      tokenElementsRef.current.clear();
      lastCurrentTokenRef.current = null;
      lastScrolledPageRef.current = null;
      pendingCurrentIndexRef.current = savedPosition;
      setDocument(reloaded);
    } catch {
      setStatus(`${basename(active.path)} could not be reloaded.`);
    }
  }, []);

  const rescanProject = useCallback(async (projectId: string) => {
    setProjects((existing) =>
      existing.map((item) =>
        item.id === projectId ? { ...item, loading: true } : item,
      ),
    );

    const project = projectsRefLookup(projectId);
    if (!project) return;

    try {
      const tree = await scanProject(project.path);
      setProjects((existing) =>
        existing.map((item) =>
          item.id === projectId
            ? { ...item, loading: false, tree, error: undefined }
            : item,
        ),
      );
    } catch (error) {
      setProjects((existing) =>
        existing.map((item) =>
          item.id === projectId
            ? {
                ...item,
                loading: false,
                error:
                  error instanceof Error ? error.message : "Folder unreadable.",
              }
            : item,
        ),
      );
    }
  }, []);

  const projectsRef = useRef<ProjectState[]>(EMPTY_PROJECTS);
  projectsRef.current = projects;

  const projectsRefLookup = (projectId: string) =>
    projectsRef.current.find((item) => item.id === projectId);

  const startWatching = useCallback(
    async (projectId: string, path: string) => {
      const existing = watchers.current.get(projectId);
      if (existing) {
        try {
          existing();
        } catch {
          // ignore
        }
        watchers.current.delete(projectId);
      }

      try {
        const unwatch = await watch(
          path,
          (event) => {
            const eventPaths = Array.isArray(event.paths) ? event.paths : [];
            const active = documentRef.current;
            const touchesActive = active
              ? eventPaths.some((p) => p === active.path)
              : false;

            void rescanProject(projectId);

            if (touchesActive) {
              void reloadActiveDocument();
            }
          },
          { recursive: true, delayMs: 350 },
        );
        watchers.current.set(projectId, unwatch);
      } catch (error) {
        console.warn("watch:failed", path, error);
      }
    },
    [rescanProject, reloadActiveDocument],
  );

  useEffect(() => {
    let cancelled = false;

    async function hydrateProjects() {
      const stored = getStoredProjects();

      for (const project of stored) {
        if (cancelled) return;
        try {
          const tree = await scanProject(project.path);
          if (cancelled) return;
          setProjects((existing) =>
            existing.map((item) =>
              item.id === project.id
                ? { ...item, tree, loading: false, error: undefined }
                : item,
            ),
          );
          await startWatching(project.id, project.path);
        } catch (error) {
          if (cancelled) return;
          setProjects((existing) =>
            existing.map((item) =>
              item.id === project.id
                ? {
                    ...item,
                    loading: false,
                    error:
                      error instanceof Error
                        ? error.message
                        : "Folder unreadable.",
                  }
                : item,
            ),
          );
        }
      }

      if (!cancelled) setHydrated(true);
    }

    hydrateProjects();

    return () => {
      cancelled = true;
      for (const unwatch of watchers.current.values()) {
        try {
          unwatch();
        } catch {
          // ignore
        }
      }
      watchers.current.clear();
    };
  }, [startWatching]);

  useEffect(() => {
    saveSettings(settings);
  }, [settings]);

  useEffect(() => {
    if (pendingCurrentIndexRef.current === null) return;

    const pendingIndex = pendingCurrentIndexRef.current;
    pendingCurrentIndexRef.current = null;
    const maxIndex = Math.max((document?.tokens.length ?? 1) - 1, 0);
    currentIndexStore.set(clamp(pendingIndex, 0, maxIndex));
  }, [currentIndexStore, document]);

  useEffect(() => {
    if (!document) return;

    let timeout: number | null = null;

    const persist = () => savePosition(document.id, currentIndexStore.get());
    const schedulePersist = () => {
      if (timeout !== null) window.clearTimeout(timeout);
      timeout = window.setTimeout(persist, 500);
    };

    const unsubscribe = currentIndexStore.subscribe(schedulePersist);
    persist();

    return () => {
      unsubscribe();
      if (timeout !== null) window.clearTimeout(timeout);
      persist();
    };
  }, [currentIndexStore, document]);

  useEffect(() => {
    if (!document) return;
    saveBookmarks(document.id, bookmarks);
  }, [bookmarks, document]);

  useEffect(() => {
    if (!hydrated) return;
    const persisted: StoredProject[] = projects.map((project) => ({
      id: project.id,
      name: project.name,
      path: project.path,
      addedAt: project.addedAt,
    }));
    saveStoredProjects(persisted);
  }, [projects, hydrated]);

  useEffect(() => {
    if (!playing) {
      clearPlaybackTimer();
      playbackStepStartRef.current = null;
      playbackStepDelayRef.current = null;
      return;
    }

    schedulePlaybackStep("reset");

    return () => {
      clearPlaybackTimer();
    };
  }, [clearPlaybackTimer, document, endIndex, playing, schedulePlaybackStep]);

  useEffect(() => {
    if (!playingRef.current) return;
    schedulePlaybackStep("rephase");
  }, [schedulePlaybackStep, settings.sentencePause, settings.wpm]);

  useEffect(() => {
    // Imperatively highlight the current token. Avoids re-rendering the
    // document subtree on every word advance — the heavy path during playback.
    lastScrolledPageRef.current = null;

    const applyCurrentToken = () => {
      if (lastCurrentTokenRef.current) {
        lastCurrentTokenRef.current.removeAttribute("data-current");
        lastCurrentTokenRef.current = null;
      }

      if (!document) return;

      const currentIndex = currentIndexStore.get();
      const tokenElement = tokenElementsRef.current.get(currentIndex);
      if (!tokenElement) return;

      tokenElement.setAttribute("data-current", "true");
      lastCurrentTokenRef.current = tokenElement;

      if (!settings.followCurrent) {
        lastScrolledPageRef.current = null;
        return;
      }

      const pageIndex = document.tokens[currentIndex]?.pageIndex ?? null;
      if (playing && pageIndex === lastScrolledPageRef.current) return;

      lastScrolledPageRef.current = pageIndex;
      tokenElement.scrollIntoView({
        block: "center",
        inline: "nearest",
        behavior: "instant",
      });
    };

    applyCurrentToken();
    return currentIndexStore.subscribe(applyCurrentToken);
  }, [currentIndexStore, document, playing, settings.followCurrent]);

  const addFolder = useCallback(async () => {
    let selected: string | string[] | null = null;
    try {
      selected = await openDialog({ directory: true, multiple: false });
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Folder picker failed.");
      return;
    }

    if (!selected || Array.isArray(selected)) return;

    const path = selected;
    if (projectsRef.current.some((item) => item.path === path)) {
      setStatus("That folder is already open.");
      return;
    }

    const project: ProjectState = {
      id: crypto.randomUUID(),
      name: basename(path) || path,
      path,
      addedAt: Date.now(),
      tree: [],
      loading: true,
    };

    setProjects((existing) => [project, ...existing]);

    try {
      const tree = await scanProject(path);
      setProjects((existing) =>
        existing.map((item) =>
          item.id === project.id ? { ...item, tree, loading: false } : item,
        ),
      );
      await startWatching(project.id, path);
    } catch (error) {
      setProjects((existing) =>
        existing.map((item) =>
          item.id === project.id
            ? {
                ...item,
                loading: false,
                error:
                  error instanceof Error ? error.message : "Folder unreadable.",
              }
            : item,
        ),
      );
    }
  }, [startWatching]);

  const removeProject = useCallback(async (project: ProjectState) => {
    const unwatch = watchers.current.get(project.id);
    if (unwatch) {
      try {
        unwatch();
      } catch {
        // ignore
      }
      watchers.current.delete(project.id);
    }

    setProjects((existing) => existing.filter((item) => item.id !== project.id));
  }, []);

  const refreshProject = useCallback(
    (projectId: string) => {
      void rescanProject(projectId);
    },
    [rescanProject],
  );

  const openFile = useCallback(async (node: FileNode) => {
    if (node.kind !== "file" || !isDocumentKind(node.fileKind)) return;

    setLoadingDocument(true);
    setPlaying(false);
    setDocumentError(null);
    setStatus(`Opening ${node.name}`);
    setSelectedPath(node.path);

    try {
      const loaded = await loadDocumentFromPath(node.path, node.fileKind);
      const savedPosition = clamp(loadPosition(loaded.id), 0, loaded.tokens.length - 1);

      tokenElementsRef.current.clear();
      lastCurrentTokenRef.current = null;
      lastScrolledPageRef.current = null;
      pendingCurrentIndexRef.current = savedPosition;
      setDocument(loaded);
      setRange(null);
      setBookmarks(loadBookmarks(loaded.id));
      setStatus(null);
    } catch (error) {
      console.error("openFile:failed", node.path, error);
      const message = error instanceof Error ? error.message : String(error);
      const loadMessage = `Could not load ${node.name}: ${message}`;
      tokenElementsRef.current.clear();
      lastCurrentTokenRef.current = null;
      lastScrolledPageRef.current = null;
      pendingCurrentIndexRef.current = 0;
      setDocument(null);
      setRange(null);
      setBookmarks([]);
      setDocumentError(loadMessage);
      setStatus(loadMessage);
    } finally {
      setLoadingDocument(false);
    }
  }, []);

  const updateSettings = useCallback((patch: Partial<ReaderSettings>) => {
    setSettings((existing) => ({ ...existing, ...patch }));
  }, []);

  const adjustWpm = useCallback((delta: number) => {
    setSettings((existing) => ({
      ...existing,
      wpm: clamp(existing.wpm + delta, 100, 900),
    }));
  }, []);

  const setTokenFromPage = useCallback((tokenId: number) => {
    setCurrentIndex(tokenId);
  }, [setCurrentIndex]);

  const beginRange = useCallback((tokenId: number, event: PointerEvent) => {
    event.preventDefault();
    const currentIndex = currentIndexStore.get();

    if (event.shiftKey) {
      setRange(normalizeRange(currentIndex, tokenId));
      setCurrentIndex(tokenId);
      return;
    }

    setCurrentIndex(tokenId);
    setDragAnchor(tokenId);
    setDragCurrent(tokenId);
  }, [currentIndexStore, setCurrentIndex]);

  const hoverRange = useCallback((tokenId: number) => {
    if (dragAnchor !== null) setDragCurrent(tokenId);
  }, [dragAnchor]);

  const commitRange = useCallback((tokenId: number) => {
    if (dragAnchor === null) return;

    if (dragAnchor !== tokenId) {
      setRange(normalizeRange(dragAnchor, tokenId));
    }

    setDragAnchor(null);
    setDragCurrent(null);
  }, [dragAnchor]);

  const togglePlayback = useCallback(() => {
    if (!document || document.tokens.length === 0) return;
    const currentIndex = currentIndexStore.get();

    if (playing) {
      playingRef.current = false;
      clearPlaybackTimer();
      setPlaying(false);
      return;
    }

    if (range && (currentIndex < range.start || currentIndex > range.end)) {
      setCurrentIndex(range.start);
    }

    playingRef.current = true;
    setPlaying(true);
  }, [
    clearPlaybackTimer,
    currentIndexStore,
    document,
    playing,
    range,
    setCurrentIndex,
  ]);

  const jumpBy = useCallback((offset: number) => {
    if (!document) return;
    setCurrentIndex((index) =>
      clamp(index + offset, range?.start ?? 0, range?.end ?? document.tokens.length - 1),
    );
  }, [document, range, setCurrentIndex]);

  const toggleBookmark = useCallback(() => {
    const currentIndex = currentIndexStore.get();
    setBookmarks((existing) =>
      existing.includes(currentIndex)
        ? existing.filter((bookmark) => bookmark !== currentIndex)
        : [...existing, currentIndex],
    );
  }, [currentIndexStore]);

  const jumpToStart = useCallback(() => {
    setCurrentIndex(range?.start ?? 0);
  }, [range, setCurrentIndex]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.repeat ||
        (event.code !== "Space" && event.key !== " ") ||
        shouldIgnorePlaybackShortcut(event.target)
      ) {
        return;
      }

      event.preventDefault();
      togglePlayback();
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [togglePlayback]);

  const rootStyle = {
    "--rsvp-word-color": settings.wordColor,
    "--rsvp-orp-color": settings.orpColor,
    "--rsvp-field-color": settings.fieldColor,
    "--rsvp-field-background": settings.fieldBackground,
  } as CSSProperties;

  return (
    <div className="app-shell" style={rootStyle}>
      <ProjectSidebar
        projects={projects}
        selectedPath={selectedPath}
        onAddFolder={addFolder}
        onOpenFile={openFile}
        onRefresh={refreshProject}
        onRemove={removeProject}
      />

      <main className="reader-workspace">
        <RsvpStage
          document={document}
          currentIndexStore={currentIndexStore}
          settings={settings}
          playing={playing}
          range={range}
          bookmarks={bookmarkSet}
          onTogglePlayback={togglePlayback}
          onJumpBy={jumpBy}
          onJumpToStart={jumpToStart}
          onToggleBookmark={toggleBookmark}
          onClearRange={() => setRange(null)}
          onAdjustWpm={adjustWpm}
        />

        <section className="document-shell">
          <div className="document-header">
            <div>
              <span className="eyebrow">Document</span>
              <h1>{document?.title ?? "No document open"}</h1>
            </div>
            <div className="document-meta">
              <DocumentMeta
                document={document}
                currentIndexStore={currentIndexStore}
                loading={loadingDocument}
              />
            </div>
          </div>

          <DocumentViewer
            viewerRef={viewerRef}
            document={document}
            error={documentError}
            pageZoom={settings.pageZoom}
            activeRange={activeRange}
            bookmarks={bookmarkSet}
            loading={loadingDocument}
            onTokenPointerDown={beginRange}
            onTokenPointerEnter={hoverRange}
            onTokenPointerUp={commitRange}
            onTokenJump={setTokenFromPage}
            onTokenElement={registerTokenElement}
          />
        </section>
      </main>

      <ControlRail
        document={document}
        currentIndexStore={currentIndexStore}
        settings={settings}
        range={range}
        bookmarks={bookmarks}
        status={status}
        onSettingsChange={updateSettings}
        onJump={setTokenFromPage}
        onRangeChange={setRange}
        onRangeToEnd={() => {
          const activeDocument = documentRef.current;
          if (!activeDocument) return;
          setRange({
            start: currentIndexStore.get(),
            end: activeDocument.wordCount - 1,
          });
        }}
        onClearStatus={() => setStatus(null)}
      />
    </div>
  );
}

function ProjectSidebar({
  projects,
  selectedPath,
  onAddFolder,
  onOpenFile,
  onRefresh,
  onRemove,
}: {
  projects: ProjectState[];
  selectedPath: string | null;
  onAddFolder: () => void;
  onOpenFile: (node: FileNode) => void;
  onRefresh: (id: string) => void;
  onRemove: (project: ProjectState) => void;
}) {
  return (
    <aside className="project-sidebar">
      <div className="brand-row">
        <div className="brand-mark">
          <BookOpen size={22} />
        </div>
        <div>
          <div className="brand-name">Logogogram</div>
          <div className="brand-subtitle">Spatial RSVP</div>
        </div>
      </div>

      <button
        className="primary-button"
        data-testid="add-folder-button"
        onClick={onAddFolder}
      >
        <FolderOpen size={18} />
        <span>Add Folder</span>
      </button>

      <div className="project-list">
        {projects.length === 0 ? (
          <div className="empty-projects">Add a folder to begin.</div>
        ) : (
          projects.map((project) => (
            <ProjectBlock
              key={project.id}
              project={project}
              selectedPath={selectedPath}
              onOpenFile={onOpenFile}
              onRefresh={onRefresh}
              onRemove={onRemove}
            />
          ))
        )}
      </div>
    </aside>
  );
}

function ProjectBlock({
  project,
  selectedPath,
  onOpenFile,
  onRefresh,
  onRemove,
}: {
  project: ProjectState;
  selectedPath: string | null;
  onOpenFile: (node: FileNode) => void;
  onRefresh: (id: string) => void;
  onRemove: (project: ProjectState) => void;
}) {
  const [expanded, setExpanded] = useState(true);
  const [expandedNodes, setExpandedNodes] = useState<Set<string>>(() => new Set());

  const toggleNode = (id: string) => {
    setExpandedNodes((existing) => {
      const next = new Set(existing);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  return (
    <section className="project-block">
      <div className="project-title-row">
        <button
          className="project-title"
          onClick={() => setExpanded((value) => !value)}
        >
          {expanded ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
          <Folder size={16} />
          <span>{project.name}</span>
        </button>
        <button
          className="icon-button quiet"
          onClick={() => onRefresh(project.id)}
          aria-label={`Refresh ${project.name}`}
          title="Rescan folder"
          disabled={project.loading}
        >
          <LocateFixed size={15} />
        </button>
        <button
          className="icon-button quiet"
          onClick={() => onRemove(project)}
          aria-label={`Remove ${project.name}`}
          title="Remove folder"
        >
          <Trash2 size={15} />
        </button>
      </div>

      {expanded && (
        <>
          <div className="project-note" title={project.path}>
            {project.error ? project.error : project.path}
          </div>
          {project.loading && project.tree.length === 0 ? (
            <div className="empty-tree">Scanning...</div>
          ) : (
            <FileTree
              nodes={project.tree}
              selectedPath={selectedPath}
              expandedNodes={expandedNodes}
              onToggleNode={toggleNode}
              onOpenFile={onOpenFile}
            />
          )}
        </>
      )}
    </section>
  );
}

function FileTree({
  nodes,
  selectedPath,
  expandedNodes,
  onToggleNode,
  onOpenFile,
  depth = 0,
}: {
  nodes: FileNode[];
  selectedPath: string | null;
  expandedNodes: Set<string>;
  onToggleNode: (id: string) => void;
  onOpenFile: (node: FileNode) => void;
  depth?: number;
}) {
  if (nodes.length === 0) {
    return <div className="empty-tree">No readable documents.</div>;
  }

  return (
    <div className="file-tree">
      {nodes.map((node) => {
        const expanded = depth < 1 || expandedNodes.has(node.id);
        const selected = selectedPath === node.path;

        if (node.kind === "directory") {
          return (
            <div key={node.id}>
              <button
                className="tree-row directory-row"
                style={{ paddingLeft: 10 + depth * 14 }}
                onClick={() => onToggleNode(node.id)}
              >
                {expanded ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
                <Folder size={15} />
                <span>{node.name}</span>
              </button>
              {expanded && (
                <FileTree
                  nodes={node.children ?? []}
                  selectedPath={selectedPath}
                  expandedNodes={expandedNodes}
                  onToggleNode={onToggleNode}
                  onOpenFile={onOpenFile}
                  depth={depth + 1}
                />
              )}
            </div>
          );
        }

        return (
          <button
            key={node.id}
            className={`tree-row file-row ${selected ? "selected" : ""}`}
            style={{ paddingLeft: 31 + depth * 14 }}
            onClick={() => onOpenFile(node)}
          >
            <FileText size={14} />
            <span>{node.name}</span>
          </button>
        );
      })}
    </div>
  );
}

function RsvpStage({
  document,
  currentIndexStore,
  settings,
  playing,
  range,
  bookmarks,
  onTogglePlayback,
  onJumpBy,
  onJumpToStart,
  onToggleBookmark,
  onClearRange,
  onAdjustWpm,
}: {
  document: LoadedDocument | null;
  currentIndexStore: CurrentIndexStore;
  settings: ReaderSettings;
  playing: boolean;
  range: ReadRange | null;
  bookmarks: Set<number>;
  onTogglePlayback: () => void;
  onJumpBy: (offset: number) => void;
  onJumpToStart: () => void;
  onToggleBookmark: () => void;
  onClearRange: () => void;
  onAdjustWpm: (delta: number) => void;
}) {
  const currentIndex = useCurrentIndex(currentIndexStore);
  const currentToken = document?.tokens[currentIndex] ?? null;
  const split = splitAtOrp(currentToken?.text ?? "");
  const context = getContext(document, currentIndex, settings.contextWords);
  const isBookmarked = bookmarks.has(currentIndex);
  const speedDialRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const node = speedDialRef.current;
    if (!node) return;

    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const direction = event.deltaY > 0 ? 1 : -1;
      const magnitude = Math.min(
        50,
        Math.max(5, Math.round(Math.abs(event.deltaY) * 0.5)),
      );
      onAdjustWpm(direction * magnitude);
    };

    node.addEventListener("wheel", onWheel, { passive: false });
    return () => node.removeEventListener("wheel", onWheel);
  }, [onAdjustWpm]);

  return (
    <section className="rsvp-stage">
      <div className="rsvp-topbar">
        <div
          ref={speedDialRef}
          className="speed-dial"
          role="slider"
          aria-label="Reading speed (scroll to adjust)"
          aria-valuemin={100}
          aria-valuemax={900}
          aria-valuenow={settings.wpm}
          tabIndex={0}
          title="Scroll here to change reading speed"
        >
          <span className="eyebrow">RSVP · scroll to adjust</span>
          <div className="rsvp-title">
            <Gauge size={18} />
            <span>{settings.wpm} WPM</span>
          </div>
        </div>
        <div className="rsvp-actions">
          {range && (
            <button className="range-pill" onClick={onClearRange}>
              <Highlighter size={15} />
              <span>
                {range.start + 1}-{range.end + 1}
              </span>
              <X size={14} />
            </button>
          )}
          <button
            className={`icon-button ${isBookmarked ? "active" : ""}`}
            onClick={onToggleBookmark}
            disabled={!document}
            aria-label="Toggle bookmark"
            title="Toggle bookmark"
          >
            <Bookmark size={18} />
          </button>
        </div>
      </div>

      <div
        className="rsvp-field"
        style={{
          width: settings.fieldWidth,
          minHeight: settings.fieldHeight,
          fontSize: settings.fontSize,
        }}
      >
        <div className="orp-rule" />
        <div className="rsvp-word" aria-live="polite">
          <span className="rsvp-before">{split.before}</span>
          <span className="rsvp-orp">{split.orp}</span>
          <span className="rsvp-after">{split.after}</span>
        </div>
        {settings.showContext && (
          <div className="context-strip">
            <span>{context.before}</span>
            <strong>{currentToken?.text ?? ""}</strong>
            <span>{context.after}</span>
          </div>
        )}
      </div>

      <div className="transport-row">
        <button
          className="icon-button"
          onClick={onJumpToStart}
          disabled={!document}
          aria-label="Jump to start"
          title="Jump to start"
        >
          <RotateCcw size={18} />
        </button>
        <button
          className="icon-button"
          onClick={() => onJumpBy(-1)}
          disabled={!document}
          aria-label="Previous word"
          title="Previous word"
        >
          <SkipBack size={18} />
        </button>
        <button
          className="play-button"
          onClick={onTogglePlayback}
          disabled={!document}
          aria-label={playing ? "Pause" : "Play"}
        >
          {playing ? <Pause size={24} /> : <Play size={24} />}
        </button>
        <button
          className="icon-button"
          onClick={() => onJumpBy(1)}
          disabled={!document}
          aria-label="Next word"
          title="Next word"
        >
          <SkipForward size={18} />
        </button>
      </div>
    </section>
  );
}

const DocumentViewer = memo(function DocumentViewer({
  viewerRef,
  document,
  error,
  pageZoom,
  activeRange,
  bookmarks,
  loading,
  onTokenPointerDown,
  onTokenPointerEnter,
  onTokenPointerUp,
  onTokenJump,
  onTokenElement,
}: {
  viewerRef: React.RefObject<HTMLDivElement | null>;
  document: LoadedDocument | null;
  error: string | null;
  pageZoom: number;
  activeRange: ReadRange | null;
  bookmarks: Set<number>;
  loading: boolean;
  onTokenPointerDown: (tokenId: number, event: PointerEvent) => void;
  onTokenPointerEnter: (tokenId: number) => void;
  onTokenPointerUp: (tokenId: number) => void;
  onTokenJump: (tokenId: number) => void;
  onTokenElement: (tokenId: number, element: HTMLElement | null) => void;
}) {
  if (loading) {
    return (
      <div className="document-viewer loading-viewer">
        <div className="loader-line" />
        <span>Reading the page geometry...</span>
      </div>
    );
  }

  if (!document) {
    return (
      <div className={`document-viewer empty-viewer ${error ? "error-viewer" : ""}`}>
        <BookOpen size={42} />
        <h2>{error ? "Could not open document." : "Open a document from the sidebar."}</h2>
        {error && <p>{error}</p>}
      </div>
    );
  }

  return (
    <div className="document-viewer" ref={viewerRef}>
      <div className="page-stack">
        {document.pages.map((page) =>
          document.kind === "pdf" ? (
            <PdfPage
              key={page.pageIndex}
              document={document}
              page={page}
              pageZoom={pageZoom}
              activeRange={activeRange}
              bookmarks={bookmarks}
              onTokenPointerDown={onTokenPointerDown}
              onTokenPointerEnter={onTokenPointerEnter}
              onTokenPointerUp={onTokenPointerUp}
              onTokenJump={onTokenJump}
              onTokenElement={onTokenElement}
            />
          ) : (
            <TextPage
              key={page.pageIndex}
              document={document}
              page={page}
              pageZoom={pageZoom}
              activeRange={activeRange}
              bookmarks={bookmarks}
              onTokenPointerDown={onTokenPointerDown}
              onTokenPointerEnter={onTokenPointerEnter}
              onTokenPointerUp={onTokenPointerUp}
              onTokenElement={onTokenElement}
            />
          ),
        )}
      </div>
    </div>
  );
});

const PdfPage = memo(function PdfPage({
  document,
  page,
  pageZoom,
  activeRange,
  bookmarks,
  onTokenPointerDown,
  onTokenPointerEnter,
  onTokenPointerUp,
  onTokenJump,
  onTokenElement,
}: {
  document: LoadedDocument;
  page: PageModel;
  pageZoom: number;
  activeRange: ReadRange | null;
  bookmarks: Set<number>;
  onTokenPointerDown: (tokenId: number, event: PointerEvent) => void;
  onTokenPointerEnter: (tokenId: number) => void;
  onTokenPointerUp: (tokenId: number) => void;
  onTokenJump: (tokenId: number) => void;
  onTokenElement: (tokenId: number, element: HTMLElement | null) => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const zoom = pageZoom;

  useEffect(() => {
    let cancelled = false;

    async function renderPage() {
      const pdf = document.pdf as {
        getPage: (pageNumber: number) => Promise<{
          getViewport: (options: { scale: number }) => {
            width: number;
            height: number;
          };
          render: (options: {
            canvas: HTMLCanvasElement;
            canvasContext: CanvasRenderingContext2D;
            viewport: unknown;
            transform?: number[];
          }) => { promise: Promise<void> };
        }>;
      };
      const pdfPage = await pdf.getPage(page.pageIndex + 1);
      const viewport = pdfPage.getViewport({ scale: PDF_TEXT_SCALE * zoom });
      const canvas = canvasRef.current;
      const context = canvas?.getContext("2d");

      if (!canvas || !context || cancelled) return;

      const ratio = window.devicePixelRatio || 1;
      canvas.width = Math.floor(viewport.width * ratio);
      canvas.height = Math.floor(viewport.height * ratio);
      canvas.style.width = `${viewport.width}px`;
      canvas.style.height = `${viewport.height}px`;
      context.setTransform(1, 0, 0, 1, 0, 0);
      context.clearRect(0, 0, canvas.width, canvas.height);

      await pdfPage.render({
        canvas,
        canvasContext: context,
        viewport,
        transform: ratio === 1 ? undefined : [ratio, 0, 0, ratio, 0, 0],
      }).promise;
    }

    renderPage();

    return () => {
      cancelled = true;
    };
  }, [document.pdf, page.pageIndex, zoom]);

  return (
    <article
      className="pdf-page page-surface"
      style={{
        width: page.width * zoom,
        height: page.height * zoom,
      }}
    >
      <canvas ref={canvasRef} />
      <div className="pdf-token-layer">
        {page.tokenIds.map((tokenId) => {
          const token = document.tokens[tokenId];
          if (!token.rect) return null;

          const tokenClass = tokenStateClass(
            tokenId,
            activeRange,
            bookmarks,
          );

          return (
            <button
              key={tokenId}
              ref={(element) => onTokenElement(tokenId, element)}
              data-token-id={tokenId}
              className={`pdf-token ${tokenClass}`}
              style={{
                left: token.rect.x * zoom,
                top: token.rect.y * zoom,
                width: Math.max(token.rect.width * zoom, 6),
                height: Math.max(token.rect.height * zoom, 8),
              }}
              onClick={() => onTokenJump(tokenId)}
              onPointerDown={(event) => onTokenPointerDown(tokenId, event)}
              onPointerEnter={() => onTokenPointerEnter(tokenId)}
              onPointerUp={() => onTokenPointerUp(tokenId)}
              aria-label={token.text}
              title={token.text}
            />
          );
        })}
      </div>
      <div className="page-number">{page.label}</div>
    </article>
  );
});

const TextPage = memo(function TextPage({
  document,
  page,
  pageZoom,
  activeRange,
  bookmarks,
  onTokenPointerDown,
  onTokenPointerEnter,
  onTokenPointerUp,
  onTokenElement,
}: {
  document: LoadedDocument;
  page: PageModel;
  pageZoom: number;
  activeRange: ReadRange | null;
  bookmarks: Set<number>;
  onTokenPointerDown: (tokenId: number, event: PointerEvent) => void;
  onTokenPointerEnter: (tokenId: number) => void;
  onTokenPointerUp: (tokenId: number) => void;
  onTokenElement: (tokenId: number, element: HTMLElement | null) => void;
}) {
  return (
    <article
      className="text-page page-surface"
      style={{
        width: page.width * pageZoom,
        minHeight: page.height * pageZoom,
      }}
    >
      {page.blocks?.map((block) => (
        <TextBlockView
          key={block.id}
          block={block}
          tokens={document.tokens}
          activeRange={activeRange}
          bookmarks={bookmarks}
          onTokenPointerDown={onTokenPointerDown}
          onTokenPointerEnter={onTokenPointerEnter}
          onTokenPointerUp={onTokenPointerUp}
          onTokenElement={onTokenElement}
        />
      ))}
      <div className="page-number">{page.label}</div>
    </article>
  );
});

const TextBlockView = memo(function TextBlockView({
  block,
  tokens,
  activeRange,
  bookmarks,
  onTokenPointerDown,
  onTokenPointerEnter,
  onTokenPointerUp,
  onTokenElement,
}: {
  block: TextBlock;
  tokens: WordToken[];
  activeRange: ReadRange | null;
  bookmarks: Set<number>;
  onTokenPointerDown: (tokenId: number, event: PointerEvent) => void;
  onTokenPointerEnter: (tokenId: number) => void;
  onTokenPointerUp: (tokenId: number) => void;
  onTokenElement: (tokenId: number, element: HTMLElement | null) => void;
}) {
  const content = block.tokenIds.map((tokenId) => {
    const token = tokens[tokenId];

    return (
      <span
        key={tokenId}
        ref={(element) => onTokenElement(tokenId, element)}
        data-token-id={tokenId}
        className={`text-token ${tokenStateClass(
          tokenId,
          activeRange,
          bookmarks,
        )}`}
        onPointerDown={(event) => onTokenPointerDown(tokenId, event)}
        onPointerEnter={() => onTokenPointerEnter(tokenId)}
        onPointerUp={() => onTokenPointerUp(tokenId)}
      >
        {token.text}{" "}
      </span>
    );
  });

  if (block.tag === "h1") return <h1 className="doc-heading h1">{content}</h1>;
  if (block.tag === "h2") return <h2 className="doc-heading h2">{content}</h2>;
  if (block.tag === "h3") return <h3 className="doc-heading h3">{content}</h3>;
  if (block.tag === "li") return <p className="doc-list-item">{content}</p>;
  if (block.tag === "quote") return <blockquote>{content}</blockquote>;
  if (block.tag === "code") return <pre>{content}</pre>;
  return <p>{content}</p>;
});

function DocumentMeta({
  document,
  currentIndexStore,
  loading,
}: {
  document: LoadedDocument | null;
  currentIndexStore: CurrentIndexStore;
  loading: boolean;
}) {
  const currentPage = useCurrentPageIndex(currentIndexStore, document);

  if (loading) return <>Loading...</>;
  if (!document) return <>Open PDF, MD, DOCX, or TXT</>;

  return (
    <>
      {document.wordCount.toLocaleString()} words · page {currentPage + 1}/
      {document.pageCount}
    </>
  );
}

function PlaceStats({
  document,
  currentIndexStore,
}: {
  document: LoadedDocument | null;
  currentIndexStore: CurrentIndexStore;
}) {
  const currentIndex = useCurrentIndex(currentIndexStore);
  const currentPage = document?.tokens[currentIndex]?.pageIndex ?? 0;
  const percent = document
    ? Math.round((currentIndex / Math.max(document.tokens.length - 1, 1)) * 100)
    : 0;

  return (
    <div className="stat-grid">
      <div>
        <span>Page</span>
        <strong>
          {document ? `${currentPage + 1}/${document.pageCount}` : "-"}
        </strong>
      </div>
      <div>
        <span>Word</span>
        <strong>
          {document ? `${currentIndex + 1}/${document.wordCount}` : "-"}
        </strong>
      </div>
      <div>
        <span>Read</span>
        <strong>{document ? `${percent}%` : "-"}</strong>
      </div>
    </div>
  );
}

function ControlRail({
  document,
  currentIndexStore,
  settings,
  range,
  bookmarks,
  status,
  onSettingsChange,
  onJump,
  onRangeChange,
  onRangeToEnd,
  onClearStatus,
}: {
  document: LoadedDocument | null;
  currentIndexStore: CurrentIndexStore;
  settings: ReaderSettings;
  range: ReadRange | null;
  bookmarks: number[];
  status: string | null;
  onSettingsChange: (patch: Partial<ReaderSettings>) => void;
  onJump: (tokenId: number) => void;
  onRangeChange: (range: ReadRange | null) => void;
  onRangeToEnd: () => void;
  onClearStatus: () => void;
}) {
  return (
    <aside className="control-rail">
      <section className="rail-section progress-section">
        <div className="section-title">
          <LocateFixed size={17} />
          <span>Place</span>
        </div>
        <PlaceStats document={document} currentIndexStore={currentIndexStore} />

        <PageMap
          document={document}
          currentIndexStore={currentIndexStore}
          range={range}
          bookmarks={bookmarks}
          onJump={onJump}
        />
      </section>

      <section className="rail-section">
        <div className="section-title">
          <SlidersHorizontal size={17} />
          <span>Motion</span>
        </div>
        <Slider
          label="Speed"
          value={settings.wpm}
          min={100}
          max={900}
          step={10}
          suffix="WPM"
          onChange={(wpm) => onSettingsChange({ wpm })}
        />
        <Slider
          label="Sentence Pause"
          value={settings.sentencePause}
          min={0}
          max={1200}
          step={20}
          suffix="ms"
          onChange={(sentencePause) => onSettingsChange({ sentencePause })}
        />
        <Toggle
          label="Follow Page"
          checked={settings.followCurrent}
          onChange={(followCurrent) => onSettingsChange({ followCurrent })}
        />
      </section>

      <section className="rail-section">
        <div className="section-title">
          <Settings2 size={17} />
          <span>Field</span>
        </div>
        <Slider
          label="Word Size"
          value={settings.fontSize}
          min={28}
          max={118}
          step={1}
          suffix="px"
          onChange={(fontSize) => onSettingsChange({ fontSize })}
        />
        <Slider
          label="Field Width"
          value={settings.fieldWidth}
          min={360}
          max={1080}
          step={10}
          suffix="px"
          onChange={(fieldWidth) => onSettingsChange({ fieldWidth })}
        />
        <Slider
          label="Field Height"
          value={settings.fieldHeight}
          min={150}
          max={420}
          step={10}
          suffix="px"
          onChange={(fieldHeight) => onSettingsChange({ fieldHeight })}
        />
        <Slider
          label="Context"
          value={settings.contextWords}
          min={0}
          max={12}
          step={1}
          suffix="words"
          onChange={(contextWords) => onSettingsChange({ contextWords })}
        />
        <Toggle
          label="Show Context"
          checked={settings.showContext}
          onChange={(showContext) => onSettingsChange({ showContext })}
        />
      </section>

      <section className="rail-section">
        <div className="section-title">
          <Highlighter size={17} />
          <span>Color</span>
        </div>
        <ColorInput
          label="Word"
          value={settings.wordColor}
          onChange={(wordColor) => onSettingsChange({ wordColor })}
        />
        <ColorInput
          label="ORP"
          value={settings.orpColor}
          onChange={(orpColor) => onSettingsChange({ orpColor })}
        />
        <ColorInput
          label="Field"
          value={settings.fieldColor}
          onChange={(fieldColor) => onSettingsChange({ fieldColor })}
        />
        <ColorInput
          label="Ground"
          value={settings.fieldBackground}
          onChange={(fieldBackground) => onSettingsChange({ fieldBackground })}
        />
      </section>

      <section className="rail-section">
        <div className="section-title">
          <FileText size={17} />
          <span>Page</span>
        </div>
        <Slider
          label="Zoom"
          value={Math.round(settings.pageZoom * 100)}
          min={70}
          max={150}
          step={5}
          suffix="%"
          onChange={(pageZoom) => onSettingsChange({ pageZoom: pageZoom / 100 })}
        />
        <div className="range-buttons">
          <button
            onClick={onRangeToEnd}
            disabled={!document}
          >
            <Plus size={15} />
            <span>To End</span>
          </button>
          <button onClick={() => onRangeChange(null)} disabled={!range}>
            <X size={15} />
            <span>Clear</span>
          </button>
        </div>
      </section>

      {status && (
        <div className="status-toast">
          <span>{status}</span>
          <button onClick={onClearStatus} aria-label="Dismiss">
            <X size={15} />
          </button>
        </div>
      )}
    </aside>
  );
}

function PageMap({
  document,
  currentIndexStore,
  range,
  bookmarks,
  onJump,
}: {
  document: LoadedDocument | null;
  currentIndexStore: CurrentIndexStore;
  range: ReadRange | null;
  bookmarks: number[];
  onJump: (tokenId: number) => void;
}) {
  const mapRef = useRef<HTMLDivElement>(null);
  const currentPage = useCurrentPageIndex(currentIndexStore, document);
  const rangeStartPage =
    range && document ? document.tokens[range.start]?.pageIndex ?? null : null;
  const rangeEndPage =
    range && document ? document.tokens[range.end]?.pageIndex ?? null : null;
  const bookmarkPages = useMemo(() => {
    const pages = new Set<number>();
    if (!document) return pages;

    bookmarks.forEach((tokenId) => {
      const pageIndex = document.tokens[tokenId]?.pageIndex;
      if (pageIndex !== undefined) pages.add(pageIndex);
    });

    return pages;
  }, [bookmarks, document]);

  useEffect(() => {
    const updateProgress = () => {
      if (!document || !mapRef.current) return;

      const progress =
        currentIndexStore.get() / Math.max(document.tokens.length - 1, 1);
      mapRef.current.style.setProperty("--read-progress", `${progress * 100}%`);
    };

    updateProgress();
    return currentIndexStore.subscribe(updateProgress);
  }, [currentIndexStore, document]);

  if (!document) {
    return <div className="page-map empty-map" />;
  }

  return (
    <div className="page-map" ref={mapRef}>
      {document.pages.map((page) => {
        const inRange =
          rangeStartPage !== null &&
          rangeEndPage !== null &&
          page.pageIndex >= rangeStartPage &&
          page.pageIndex <= rangeEndPage;
        const hasBookmark = bookmarkPages.has(page.pageIndex);
        const pageStart = page.tokenIds[0] ?? 0;
        const height = clamp(18 + page.tokenIds.length * 0.08, 20, 74);

        return (
          <button
            key={page.pageIndex}
            className={`map-page ${
              page.pageIndex === currentPage ? "current" : ""
            } ${inRange ? "in-range" : ""} ${hasBookmark ? "has-bookmark" : ""}`}
            style={{ height }}
            onClick={() => onJump(pageStart)}
            title={`Page ${page.label}`}
            aria-label={`Page ${page.label}`}
          >
            <span />
          </button>
        );
      })}
    </div>
  );
}

function Slider({
  label,
  value,
  min,
  max,
  step,
  suffix,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  suffix: string;
  onChange: (value: number) => void;
}) {
  return (
    <label className="slider-control">
      <span>
        {label}
        <strong>
          {value}
          {suffix}
        </strong>
      </span>
      <input
        type="range"
        value={value}
        min={min}
        max={max}
        step={step}
        onChange={(event) => onChange(Number(event.currentTarget.value))}
      />
    </label>
  );
}

function Toggle({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className="toggle-control">
      <span>{label}</span>
      <input
        type="checkbox"
        checked={checked}
        onChange={(event) => onChange(event.currentTarget.checked)}
      />
      <i />
    </label>
  );
}

function ColorInput({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <label className="color-control">
      <span>{label}</span>
      <input
        type="color"
        value={value}
        onChange={(event) => onChange(event.currentTarget.value)}
      />
    </label>
  );
}

function playbackDelayFor(token: WordToken | undefined, settings: ReaderSettings) {
  const baseDelay = 60_000 / settings.wpm;
  return baseDelay + (token?.sentenceEnd ? settings.sentencePause : 0);
}

function shouldIgnorePlaybackShortcut(target: EventTarget | null) {
  if (!(target instanceof HTMLElement)) return false;

  return Boolean(
    target.closest(
      'button,input,select,textarea,[contenteditable="true"],[role="slider"]',
    ),
  );
}

function getContext(
  document: LoadedDocument | null,
  currentIndex: number,
  count: number,
) {
  if (!document || count === 0) return { before: "", after: "" };

  const before = document.tokens
    .slice(Math.max(0, currentIndex - count), currentIndex)
    .map((token) => token.text)
    .join(" ");
  const after = document.tokens
    .slice(currentIndex + 1, currentIndex + count + 1)
    .map((token) => token.text)
    .join(" ");

  return { before, after };
}

function tokenStateClass(
  tokenId: number,
  range: ReadRange | null,
  bookmarks: Set<number>,
) {
  const classes = [];
  if (range && tokenId >= range.start && tokenId <= range.end) {
    classes.push("in-range");
  }
  if (bookmarks.has(tokenId)) classes.push("bookmarked");
  return classes.join(" ");
}

function currentPageIndex(
  document: LoadedDocument | null,
  currentIndex: number,
) {
  return document?.tokens[currentIndex]?.pageIndex ?? 0;
}

function normalizeRange(a: number, b: number): ReadRange {
  return {
    start: Math.min(a, b),
    end: Math.max(a, b),
  };
}

function clamp(value: number, min: number, max: number) {
  if (max < min) return min;
  return Math.min(Math.max(value, min), max);
}
