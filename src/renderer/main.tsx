import { createRoot } from 'react-dom/client';
import { Component, type ReactNode } from 'react';
import { AppearanceProvider, initializeTheme } from './Appearance';
import { App } from './App';
import '@fontsource-variable/hanken-grotesk/index.css';
import '@fontsource/ibm-plex-mono/latin-400.css';
import '@fontsource/ibm-plex-mono/latin-500.css';
import './styles.css';

class Boundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    if (this.state.failed)
      return (
        <div className="empty">
          Unable to render the workspace.
          <button className="primary" onClick={() => location.reload()}>
            Reload
          </button>
        </div>
      );
    return this.props.children;
  }
}

const initialTheme = initializeTheme();
const root = createRoot(document.getElementById('root')!);
async function boot() {
  const desktop = !!window.yggdrasil;
  if (!desktop && location.protocol === 'file:')
    throw new Error('The desktop bridge is unavailable. Rebuild the preload script and restart.');
  if (!desktop) window.yggdrasil = (await import('./browser')).default;
  root.render(
    <Boundary>
      <AppearanceProvider initial={initialTheme}>
        <App desktop={desktop} />
      </AppearanceProvider>
    </Boundary>,
  );
}
boot().catch((error) => root.render(<div className="empty">{String(error)}</div>));
