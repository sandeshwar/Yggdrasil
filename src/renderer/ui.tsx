import { useEffect, useRef, useState, type ReactNode } from 'react';
import { FileText, FileCode2, FileJson, Braces, Hash, X, LoaderCircle } from 'lucide-react';
import type { Query, Results } from '../shared/platform';
import { languageColor } from './theme';

export const api = () => window.yggdrasil!;
export const base = (file: string) => file.split('/').pop()!;
export const message = (e: unknown) =>
  String(e instanceof Error ? e.message : e).replace(/^Error invoking remote method .*?: Error: /, '');
export const number = (n: number) => n.toLocaleString('en-US');
export const size = (n: number) => (n < 1024 ? n + ' B' : (n / 1024).toFixed(1) + ' KB');
export type View = 'Map' | 'Source' | 'Impact' | 'History' | 'Profile';
export type Go = (path: string, view?: View, line?: number) => void;

export function useQuery<Q extends Query>(q: Q | null, delay = 0) {
  type Response = { id: string; data?: Results[Q['type']]; error?: string };
  const key = JSON.stringify(q);
  const [response, set] = useState<Response>();
  useEffect(() => {
    if (!q) return;
    let live = true;
    const timer = setTimeout(() => {
      api()
        .query(q)
        .then(
          (data) => {
            if (live) set({ id: key, data });
          },
          (e) => {
            if (live) set({ id: key, error: message(e) });
          },
        );
    }, delay);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [key, delay]);
  return response?.id === key ? response : { id: key, data: undefined, error: undefined };
}

export function Pending({ error }: { error?: string }) {
  return (
    <div className="empty" role="status">
      {error || (
        <>
          <LoaderCircle size={20} className="spin" />
          Loading…
        </>
      )}
    </div>
  );
}
export function Logo() {
  return (
    <svg width="27" height="31" viewBox="0 0 28 32" fill="none" aria-hidden="true">
      <path
        d="m3 11 11 8 11-8M14 3v25m-7 1 7-5 7 5M8 6l6 5 6-5"
        stroke="#5ee3b0"
        strokeWidth="2.4"
        strokeLinejoin="round"
        strokeLinecap="round"
      />
      {[
        [3, 11],
        [25, 11],
        [14, 3],
        [8, 6],
        [20, 6],
      ].map(([cx, cy]) => (
        <circle key={cx} cx={cx} cy={cy} r="2.1" fill="#5ee3b0" />
      ))}
    </svg>
  );
}
export function FileMark({ lang }: { lang: string }) {
  const color = languageColor(lang);
  const abbrev: Record<string, string> = {
    TypeScript: 'TS',
    TSX: 'TSX',
    JavaScript: 'JS',
    JSX: 'JSX',
    Python: 'Py',
    Rust: 'Rs',
    Go: 'Go',
    Java: 'J',
    Ruby: 'Rb',
    C: 'C',
    'C++': 'C++',
    'C#': 'C#',
    PHP: 'php',
    Vue: 'V',
    Kotlin: 'Kt',
  };
  const Icon =
    lang === 'CSS'
      ? Hash
      : lang === 'JSON'
        ? FileJson
        : lang === 'Text'
          ? FileText
          : lang === 'HTML'
            ? FileCode2
            : Braces;
  return (
    <span className="filemark" style={{ color }} title={lang}>
      {abbrev[lang] ?? <Icon size={15} />}
    </span>
  );
}

export function Modal({ children, close, title }: { children: ReactNode; close: () => void; title: string }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    dialog.querySelector<HTMLElement>('input,textarea')?.focus();
    return () => dialog.close();
  }, []);
  return (
    <dialog
      aria-label={title}
      ref={ref}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <section>
        <header>
          <h2>{title}</h2>
          <button className="icon" title="Close" onClick={close}>
            <X size={18} />
          </button>
        </header>
        {children}
      </section>
    </dialog>
  );
}

export function download(name: string, data: string) {
  const url = URL.createObjectURL(new Blob([data], { type: 'text/plain;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
