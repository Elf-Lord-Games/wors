/**
 * Types for libwors, the WOrS userspace library (os/sdk.js).
 *
 *   import W, { fs, proc } from 'wors/sdk';
 *
 * It runs in a page inside WOrS: syscalls are fetch() calls to the kernel, a
 * service worker on the same origin. Errors are HTTP status codes (SysError).
 */

export declare const VERSION: string;
/** The URL WOrS is hosted at (it may be a subpath). */
export declare const base: string;
/** This app's machine: "main", or a bundled app's own. */
export declare const machine: string;
export declare const pid: number | null;
export declare const args: Record<string, unknown>;
/** base, plus vm/<machine>/ for a machine other than main. Syscall URLs start here. */
export declare const prefix: string;
export declare const TRASH: string;
export declare const TEXT_EXT: RegExp;
export declare const IMAGE_EXT: RegExp;
export declare const CODE_EXT: RegExp;
export declare const MEDIA_EXT: RegExp;
/** Documents Writer opens: .docx, .odt. */
export declare const DOC_EXT: RegExp;
/** Spreadsheets Sheets opens: .xlsx, .xls, .ods, .csv, .tsv. */
export declare const SHEET_EXT: RegExp;
/** Presentations Slides opens: .pptx, .wslides. */
export declare const SLIDE_EXT: RegExp;

export interface SysResponse {
  status: number;
  statusText: string;
  ok: boolean;
  method: string;
  url: string;
  path?: string;
  ms: number;
  headers?: Headers;
  blob?: Blob;
  text(): Promise<string>;
  json<T = any>(): Promise<T>;
}

/** A syscall that failed. status is the HTTP status: 404 is ENOENT, literally. */
export declare class SysError extends Error {
  constructor(r: Partial<SysResponse>, message: string);
  status: number;
  statusText: string;
  response: SysResponse;
}

export declare function enc(path: string): string;
export declare function norm(path: string, cwd?: string): string;
export declare function onTrace(fn: (r: SysResponse) => void): () => boolean;
/** The next syscall goes out with X-WOrS-Sudo. */
export declare function sudo(on?: boolean): void;
/** Make a syscall: path is relative to this machine ("fs/etc/motd", "sys/proc"), or an absolute URL. */
export declare function req(method: string, path: string, options?: { body?: unknown; headers?: Record<string, string> }): Promise<SysResponse>;

export interface DirEntry { name: string; type: 'file' | 'dir'; size: number; mtime: number; mime: string | null }
type FileData = string | Blob | ArrayBuffer | ArrayBufferView | object;

export declare const fs: {
  url(path: string): string;
  stat(path: string): Promise<{ type: 'file' | 'dir'; size: number; mtime: string | null } | null>;
  list(path: string): Promise<DirEntry[]>;
  read(path: string): Promise<string>;
  readBlob(path: string): Promise<Blob>;
  readJson<T = any>(path: string): Promise<T>;
  write(path: string, data: FileData, options?: { parents?: boolean }): Promise<SysResponse>;
  mkdir(path: string, options?: { parents?: boolean }): Promise<SysResponse>;
  rm(path: string, options?: { recursive?: boolean }): Promise<SysResponse>;
  move(from: string, to: string): Promise<SysResponse>;
  copy(from: string, to: string): Promise<SysResponse>;
  exists(path: string): Promise<boolean>;
};

export interface Process { pid: number; ppid?: number; name: string; title?: string; icon?: string; entry: string; bundled?: boolean; args?: Record<string, unknown>; [k: string]: unknown }
export interface SpawnSpec { name: string; entry: string; title?: string; icon?: string; bundled?: boolean; args?: Record<string, unknown>; ppid?: number }

export declare const proc: {
  list(): Promise<Process[]>;
  get(pid: number): Promise<Process>;
  spawn(spec: SpawnSpec): Promise<Process>;
  kill(pid: number, signal?: string): Promise<unknown>;
  update(pid: number, patch: Partial<Pick<Process, 'title'>> & Record<string, unknown>): Promise<Process>;
};

export type SystemApp = 'terminal' | 'files' | 'notepad' | 'code' | 'browser' | 'taskmgr' | 'settings' | 'photos' | 'media' | 'store' | 'assistant'
  | 'calendar' | 'clock' | 'weather' | 'contacts' | 'chat' | 'writer' | 'sheets' | 'slides';

export declare function setTitle(title: string): Promise<void>;
export declare function exit(): Promise<void>;
export declare function launch(wappPath: string, extra?: Partial<SpawnSpec>): Promise<Process>;
export declare function run(app: SystemApp, args?: Record<string, unknown>): Promise<Process>;
export declare function handlersFor(path: string): Array<[string, () => Promise<Process>]>;
/** A name with the characters Terminal's shell gives a meaning escaped, so it stays one word. */
export declare function shellPath(path: string): string;
export declare function open(target: string): Promise<Process>;
export declare function notify(title: string, body?: string, icon?: string): Promise<SysResponse>;
export declare function trash(path: string): Promise<string | SysResponse>;
export declare function restoreFromTrash(name: string): Promise<string>;
export declare function emptyTrash(): Promise<void>;
export declare function walk(dir: string, options?: { maxDepth?: number; includeDirs?: boolean; skipHidden?: boolean }): Promise<Array<{ path: string; type: 'file' | 'dir'; size: number; mtime?: number }>>;
export declare function download(blob: Blob, name: string): void;

export interface KernelMessage { wors: true; type: string; machine?: string; path?: string; pid?: number; [k: string]: unknown }
export declare function on(fn: (message: KernelMessage) => void): () => boolean;
/** Load the WOrS theme and /etc/user.css into this page, and keep it live. */
export declare function applyTheme(appName?: string): void;
export declare function fmtBytes(n: number): string;
export declare function esc(s: unknown): string;
/** A damaged file is an error, or with a `damaged` list, a name added to it. `dirs` includes folders, as { name, dir: true }. */
export declare function unzip(zip: Blob, options?: { dirs?: boolean; damaged?: string[] }): Promise<Array<{ name: string; blob: Blob; dir?: true }>>;
/** "a, b, c and 4 more" */
export declare function someOf(names: string[]): string;
/** Unzip into a folder. `mayReplace` is asked when files are already there; false leaves those alone. Resolves to how many files were written. */
export declare function unzipTo(zip: Blob, dir: string, mayReplace: (names: string[]) => boolean | Promise<boolean>): Promise<number>;
export declare function zip(files: Array<{ name: string; blob: Blob }>): Promise<Blob>;
export declare function hotkeyName(e: KeyboardEvent): string | null;
/** Install a static web app (files including an index.html) to /apps. Resolves to the .wapp path. */
export declare function installFiles(name: string, files: Array<{ name: string; blob: Blob }>, options?: { icon?: string; bundled?: boolean }): Promise<string>;
export declare function installUrl(name: string, url: string, options?: { icon?: string; bundled?: boolean }): Promise<string>;
/** Uninstall an app with its files, permissions and (on its own origin) saved data. False if that data couldn't be cleared. */
export declare function uninstall(wappPath: string): Promise<boolean>;
export declare function confirmUninstall(name: string, isolated?: boolean): Promise<boolean>;

export interface UpdateInfo { available: boolean; host?: string; canInstall?: boolean; latest?: { tag: string; version: string; [k: string]: unknown }; [k: string]: unknown }
export declare const update: {
  /** 426 Upgrade Required from the kernel means there's a newer release. */
  check(): Promise<UpdateInfo>;
  install(tag?: string): Promise<Record<string, unknown>>;
};

/** prompt(), as a WOrS dialog. Resolves to the text, or null on Cancel. */
export declare function ask(message: string, value?: string): Promise<string | null>;

/** confirm(), as a WOrS dialog. Resolves true for OK. `danger` paints OK red and focuses Cancel. */
export declare function confirmDialog(message: string, options?: { title?: string; ok?: string; cancel?: string; danger?: boolean }): Promise<boolean>;
/** A pop-up from the window manager, with optional buttons. Falls back to notify() outside the WOrS desktop. */
export declare function toast(message: string, options?: { title?: string; error?: boolean; actions?: Array<{ label: string; action: () => unknown }> }): unknown;
/** The Properties dialog for a file or folder (kind, size, dates, and which app opens its type). */
export declare function properties(path: string): Promise<void>;
/** "Image (.png)", "Folder", ... */
export declare function kindOf(path: string, type?: 'file' | 'dir'): string;
export declare const DEFAULTS_FILE: string;
/** Default apps, by extension, kept in /etc/defaults.json. App names are the ones handlersFor() gives. */
export declare const defaults: {
  get(): Promise<Record<string, string>>;
  set(path: string, app: string): Promise<Record<string, string>>;
};
/** handlersFor(), with the user's default app for this type first. open() uses this. */
export declare function handlersForPreferred(path: string): Promise<Array<[string, () => Promise<Process>]>>;

declare const WOrS: {
  VERSION: typeof VERSION; base: typeof base; machine: typeof machine; pid: typeof pid; args: typeof args; prefix: typeof prefix;
  req: typeof req; fs: typeof fs; proc: typeof proc; norm: typeof norm; run: typeof run; open: typeof open; launch: typeof launch;
  handlersFor: typeof handlersFor; on: typeof on; onTrace: typeof onTrace; sudo: typeof sudo; setTitle: typeof setTitle; exit: typeof exit;
  applyTheme: typeof applyTheme; fmtBytes: typeof fmtBytes; esc: typeof esc; someOf: typeof someOf; unzip: typeof unzip; unzipTo: typeof unzipTo; zip: typeof zip;
  installFiles: typeof installFiles; installUrl: typeof installUrl; uninstall: typeof uninstall; confirmUninstall: typeof confirmUninstall; SysError: typeof SysError; enc: typeof enc; notify: typeof notify;
  trash: typeof trash; restoreFromTrash: typeof restoreFromTrash; emptyTrash: typeof emptyTrash; TRASH: typeof TRASH;
  walk: typeof walk; download: typeof download; shellPath: typeof shellPath; hotkeyName: typeof hotkeyName;
  IMAGE_EXT: RegExp; MEDIA_EXT: RegExp; CODE_EXT: RegExp; DOC_EXT: RegExp; SHEET_EXT: RegExp; SLIDE_EXT: RegExp; update: typeof update; ask: typeof ask;
  confirm: typeof confirmDialog; toast: typeof toast; properties: typeof properties; kindOf: typeof kindOf; defaults: typeof defaults; handlersForPreferred: typeof handlersForPreferred;
};
export default WOrS;
