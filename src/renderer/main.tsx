import React from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import './styles.css';

// Mock API for web development (when not in Electron)
// In production Electron, the preload script exposes the real API
if (typeof window !== 'undefined' && !(window as any).yggdrasil) {
  (window as any).yggdrasil = {
    pickFolder: async () => {
      // In web dev, just return null or a mock path
      console.log('Mock: pickFolder called - not available in web mode');
      return null;
    },
    analyzeProject: async (projectPath: string) => {
      console.log('Mock: analyzeProject called with', projectPath);
      // Return a mock result
      return {
        projectPath,
        nodes: [
          { id: '1', label: 'App.tsx', path: 'src/App.tsx', imports: ['src/components/Header.tsx'], importedBy: [], lines: 25, preview: 'export function App()...', type: 'COMPONENT' },
          { id: '2', label: 'Header.tsx', path: 'src/components/Header.tsx', imports: [], importedBy: ['src/App.tsx'], lines: 15, preview: 'export function Header()...', type: 'COMPONENT' },
          { id: '3', label: 'utils.ts', path: 'src/utils.ts', imports: [], importedBy: [], lines: 50, preview: '// Utility functions', type: 'UTILITY' },
          { id: '4', label: 'hooks.ts', path: 'src/hooks.ts', imports: [], importedBy: [], lines: 30, preview: '// Custom hooks', type: 'HOOK' },
          { id: '5', label: 'types.ts', path: 'src/types.ts', imports: [], importedBy: [], lines: 20, preview: '// Type definitions', type: 'TYPE' },
        ],
        edges: [
          { id: '1->2', source: 'src/App.tsx', target: 'src/components/Header.tsx', type: 'IMPORTS' },
        ],
        files: ['src/App.tsx', 'src/components/Header.tsx', 'src/utils.ts', 'src/hooks.ts', 'src/types.ts'],
        projectName: 'Mock Project',
        languageStats: { 'TypeScript': 5 }
      };
    },
    loadDemoProject: async () => {
      console.log('Mock: loadDemoProject called');
      // Return a mock demo result with proper IDs matching paths
      const nodes = [
        { id: 'src/App.tsx', label: 'App.tsx', path: 'src/App.tsx', imports: ['src/components/Header.tsx', 'src/Counter.tsx'], importedBy: [], lines: 25, preview: 'export function App()...', type: 'COMPONENT' },
        { id: 'src/components/Header.tsx', label: 'Header.tsx', path: 'src/components/Header.tsx', imports: ['src/utils.ts'], importedBy: ['src/App.tsx'], lines: 15, preview: 'export function Header()...', type: 'COMPONENT' },
        { id: 'src/Counter.tsx', label: 'Counter.tsx', path: 'src/Counter.tsx', imports: ['src/hooks.ts', 'src/format.ts'], importedBy: ['src/App.tsx'], lines: 35, preview: 'export function Counter()...', type: 'COMPONENT' },
        { id: 'components/Button.tsx', label: 'Button.tsx', path: 'components/Button.tsx', imports: [], importedBy: ['components/LoginForm.tsx', 'components/TodoList.tsx'], lines: 20, preview: 'export function Button()...', type: 'COMPONENT' },
        { id: 'components/Card.tsx', label: 'Card.tsx', path: 'components/Card.tsx', imports: [], importedBy: ['components/LoginForm.tsx', 'components/TodoList.tsx'], lines: 18, preview: 'export function Card()...', type: 'COMPONENT' },
        { id: 'components/LoginForm.tsx', label: 'LoginForm.tsx', path: 'components/LoginForm.tsx', imports: ['components/Button.tsx', 'components/Card.tsx', 'components/Input.tsx'], importedBy: [], lines: 40, preview: 'export function LoginForm()...', type: 'COMPONENT' },
        { id: 'components/TodoList.tsx', label: 'TodoList.tsx', path: 'components/TodoList.tsx', imports: ['components/Card.tsx', 'components/Button.tsx'], importedBy: [], lines: 35, preview: 'export function TodoList()...', type: 'COMPONENT' },
        { id: 'src/hooks.ts', label: 'hooks.ts', path: 'src/hooks.ts', imports: [], importedBy: ['src/Counter.tsx'], lines: 45, preview: '// Custom hooks', type: 'HOOK' },
        { id: 'src/types.ts', label: 'types.ts', path: 'src/types.ts', imports: [], importedBy: ['src/api.ts'], lines: 30, preview: '// Type definitions', type: 'TYPE' },
        { id: 'src/utils.ts', label: 'utils.ts', path: 'src/utils.ts', imports: [], importedBy: ['src/components/Header.tsx'], lines: 50, preview: '// Utility functions', type: 'UTILITY' },
        { id: 'src/api.ts', label: 'api.ts', path: 'src/api.ts', imports: ['src/types.ts'], importedBy: [], lines: 40, preview: '// API functions', type: 'UTILITY' },
        { id: 'src/constants.ts', label: 'constants.ts', path: 'src/constants.ts', imports: [], importedBy: [], lines: 15, preview: '// Constants', type: 'CONSTANT' },
        { id: 'src/helpers.ts', label: 'helpers.ts', path: 'src/helpers.ts', imports: [], importedBy: [], lines: 35, preview: '// Helper functions', type: 'UTILITY' },
        { id: 'src/format.ts', label: 'format.ts', path: 'src/format.ts', imports: [], importedBy: ['src/Counter.tsx'], lines: 20, preview: '// Format utilities', type: 'UTILITY' },
        { id: 'src/format.test.ts', label: 'format.test.ts', path: 'src/format.test.ts', imports: [], importedBy: [], lines: 25, preview: '// Tests', type: 'TEST' },
        { id: 'styles/global.css', label: 'global.css', path: 'styles/global.css', imports: [], importedBy: [], lines: 15, preview: '/* Global styles */', type: 'STYLE' },
        { id: 'styles/components.css', label: 'components.css', path: 'styles/components.css', imports: [], importedBy: [], lines: 25, preview: '/* Component styles */', type: 'STYLE' },
      ];

      return {
        projectPath: '/demo-project',
        nodes,
        edges: [
          { id: 'src/App.tsx->src/components/Header.tsx', source: 'src/App.tsx', target: 'src/components/Header.tsx', type: 'IMPORTS' },
          { id: 'src/App.tsx->src/Counter.tsx', source: 'src/App.tsx', target: 'src/Counter.tsx', type: 'IMPORTS' },
          { id: 'src/components/Header.tsx->src/utils.ts', source: 'src/components/Header.tsx', target: 'src/utils.ts', type: 'IMPORTS' },
          { id: 'src/Counter.tsx->src/hooks.ts', source: 'src/Counter.tsx', target: 'src/hooks.ts', type: 'IMPORTS' },
          { id: 'src/Counter.tsx->src/format.ts', source: 'src/Counter.tsx', target: 'src/format.ts', type: 'IMPORTS' },
          { id: 'components/LoginForm.tsx->components/Button.tsx', source: 'components/LoginForm.tsx', target: 'components/Button.tsx', type: 'IMPORTS' },
          { id: 'components/LoginForm.tsx->components/Card.tsx', source: 'components/LoginForm.tsx', target: 'components/Card.tsx', type: 'IMPORTS' },
          { id: 'components/TodoList.tsx->components/Card.tsx', source: 'components/TodoList.tsx', target: 'components/Card.tsx', type: 'IMPORTS' },
          { id: 'components/TodoList.tsx->components/Button.tsx', source: 'components/TodoList.tsx', target: 'components/Button.tsx', type: 'IMPORTS' },
          { id: 'src/api.ts->src/types.ts', source: 'src/api.ts', target: 'src/types.ts', type: 'IMPORTS' },
        ],
        files: nodes.map(n => n.path),
        projectName: 'Demo Project',
        languageStats: { 'TypeScript': 13, 'CSS': 2, 'TSX': 4 }
      };
    },
    getRecentProjects: async () => {
      console.log('Mock: getRecentProjects called');
      return [];
    }
  };
  console.log('Mock API initialized for web development');
}

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
