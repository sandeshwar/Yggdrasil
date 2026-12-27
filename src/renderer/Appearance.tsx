import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { ChevronDown, Monitor, Moon, Sun } from 'lucide-react';
import type { ThemePreference } from '../shared/platform';
import { themes, type Scheme } from './theme';

const storageKey = 'yggdrasil.theme';
const system = window.matchMedia('(prefers-color-scheme: dark)');

function preference(value: string | null): ThemePreference {
  return value === 'light' || value === 'dark' ? value : 'system';
}

function storedPreference() {
  try {
    return preference(localStorage.getItem(storageKey));
  } catch {
    return 'system';
  }
}

function subscribe(notify: () => void) {
  system.addEventListener('change', notify);
  return () => system.removeEventListener('change', notify);
}

const systemScheme = (): Scheme => (system.matches ? 'dark' : 'light');
function applyScheme(scheme: Scheme) {
  const root = document.documentElement;
  root.dataset.theme = scheme;
  for (const [name, color] of Object.entries(themes[scheme])) {
    root.style.setProperty('--' + name, color);
  }
}

// Apply the saved palette before loading the browser adapter or the demo.
export function initializeTheme() {
  const choice = storedPreference();
  applyScheme(choice === 'system' ? systemScheme() : choice);
  return choice;
}

const Appearance = createContext<{
  choice: ThemePreference;
  scheme: Scheme;
  choose: (value: ThemePreference) => void;
}>({ choice: 'system', scheme: 'light', choose: () => {} });

export const useScheme = () => useContext(Appearance).scheme;

export function AppearanceProvider({ initial, children }: { initial: ThemePreference; children: ReactNode }) {
  const [choice, setChoice] = useState(initial);
  const os = useSyncExternalStore(subscribe, systemScheme);
  const scheme = choice === 'system' ? os : choice;
  useLayoutEffect(() => applyScheme(scheme), [scheme]);
  useLayoutEffect(() => window.yggdrasil?.setNativeTheme?.(choice), [choice]);
  useEffect(() => {
    function sync(event: StorageEvent) {
      if (event.key === storageKey || event.key === null) setChoice(storedPreference());
    }
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, []);
  function choose(value: ThemePreference) {
    setChoice(value);
    try {
      localStorage.setItem(storageKey, value);
    } catch {
      // Private browsing may disable storage. Keep the preference in memory.
    }
  }
  return <Appearance.Provider value={{ choice, scheme, choose }}>{children}</Appearance.Provider>;
}

export function ThemePicker() {
  const { choice, choose } = useContext(Appearance);
  const Icon = { light: Sun, dark: Moon, system: Monitor }[choice];
  return (
    <label className="theme-picker" title="Theme">
      <Icon size={16} aria-hidden="true" />
      <select aria-label="Theme" value={choice} onChange={(event) => choose(preference(event.target.value))}>
        <option value="light">Light</option>
        <option value="dark">Dark</option>
        <option value="system">System</option>
      </select>
      <ChevronDown size={14} aria-hidden="true" />
    </label>
  );
}
