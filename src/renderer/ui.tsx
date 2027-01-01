import mark from './brand.svg';
import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { FileText, FileCode2, FileJson, Braces, Hash, X, LoaderCircle } from 'lucide-react';
import type { Query, Results } from '../shared/platform';
import { useScheme } from './Appearance';
import { languageColor } from './theme';

export const api = () => window.yggdrasil!;
export const base = (file: string) => file.split('/').pop()!;
export const message = (e: unknown) =>
  String(e instanceof Error ? e.message : e).replace(/^Error invoking remote method .*?: Error: /, '');
export const number = (n: number) => n.toLocaleString('en-US');
export const size = (n: number) => (n < 1024 ? n + ' B' : (n / 1024).toFixed(1) + ' KB');
export type View =
  | 'Overview'
  | 'Architecture'
  | 'Zoom'
  | 'Atlas'
  | 'Flow'
  | 'Review'
  | 'Assist'
  | 'Map'
  | 'Source'
  | 'Impact'
  | 'History'
  | 'Profile';
export type Go = (path: string, view?: View, line?: number, flowSymbol?: string) => void;

export const IndexRevision = createContext<number | string>(0);
export function useQuery<Q extends Query>(q: Q | null, delay = 0) {
  return useIndexRead<Q, Results[Q['type']]>(q, (query) => api().query(query), delay);
}

// Inputs are JSON values, just like bridge queries. Read results are only
// usable for the exact request and index revision that produced them.
export function useIndexRead<Q, T>(
  q: Q | null,
  read: (input: Q, active: () => boolean) => Promise<T>,
  delay = 0,
) {
  type Response = { id: string; data?: T; error?: string };
  const key = useContext(IndexRevision) + ' ' + JSON.stringify(q);
  const [response, set] = useState<Response>();
  useEffect(() => {
    if (q === null) return;
    let live = true;
    const timer = setTimeout(() => {
      read(q, () => live).then(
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
  return <img src={mark} width="29" height="29" alt="" />;
}
export function FileMark({ lang }: { lang: string }) {
  const color = languageColor(lang, useScheme());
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

export function NativeDialog({
  children,
  title,
  cancel,
  className,
  dismissOnBackdrop = false,
}: {
  children: ReactNode;
  title: string;
  cancel: () => void;
  className?: string;
  dismissOnBackdrop?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    const trigger = document.activeElement;
    dialog.showModal();
    dialog
      .querySelector<HTMLElement>(
        'input:not(:disabled, [type="hidden"], [type="checkbox"], [type="radio"]), textarea:not(:disabled)',
      )
      ?.focus();
    return () => {
      // Close while attached so native focus restoration also works during React unmount.
      dialog.close();
      if (document.activeElement === document.body && trigger instanceof HTMLElement && trigger.isConnected)
        trigger.focus({ preventScroll: true });
    };
  }, []);
  return (
    <dialog
      className={className}
      aria-label={title}
      aria-modal="true"
      ref={ref}
      onCancel={(e) => {
        e.preventDefault();
        cancel();
      }}
      onClick={(e) => {
        if (dismissOnBackdrop && e.target === e.currentTarget) cancel();
      }}
    >
      {children}
    </dialog>
  );
}

export function Modal({ children, close, title }: { children: ReactNode; close: () => void; title: string }) {
  return (
    <NativeDialog title={title} cancel={close} dismissOnBackdrop>
      <section>
        <header>
          <h2>{title}</h2>
          <button className="icon" title="Close" aria-label="Close" onClick={close}>
            <X size={18} />
          </button>
        </header>
        {children}
      </section>
    </NativeDialog>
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
