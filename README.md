# Yggdrasil MVP (Phase 1)

Desktop Electron app for JS/TS codebase visualization.

## MVP scope delivered

- Electron + React + TypeScript scaffolding
- Basic AST parsing for JS/TS imports
- Dependency graph construction
- 2D dependency visualization via React Flow
- File tree sidebar
- Node inspector panel
- Local folder import
- Demo project loading
- Recent projects list (persisted locally)
- Basic filename search

## Run (development)

```bash
npm install
npm run dev
```

`npm run dev` starts:
- Vite renderer server
- TypeScript watchers for Electron main + preload
- Electron app launch once compiled artifacts and renderer are ready

## Build

```bash
npm run build
npm run start
```
