# Yggdrasil Demo Project

A comprehensive demo project designed to showcase all features of **Yggdrasil** - a code visualization and dependency analysis tool.

## Purpose

This project is intentionally structured to demonstrate various code patterns, dependency relationships, and node types that Yggdrasil can detect and visualize.

## Features Demonstrated

### Node Type Detection
Yggdrasil automatically identifies and categorizes different types of files:

| Type | Location | Example |
|------|----------|---------|
| **COMPONENT** | `src/components/` | Header, Button, Card, Dashboard |
| **HOOK** | `src/hooks/` | useAuth, useData, useLocalStorage |
| **PAGE** | `src/pages/` | HomePage, AboutPage, ContactPage |
| **UTILITY** | `src/utils/` | helpers, session, validation |
| **TYPE** | `src/types/` | index.ts, api.types.ts |
| **TEST** | `__tests__/` | All .test.ts and .test.tsx files |
| **CONFIG** | Root level | vite.config.ts, tsconfig.json |
| **STYLE** | `src/styles/` | globals.css, components.css |

### Dependency Visualization

#### Simple Dependencies
- `App.tsx` imports `Header`, `Dashboard`, `SettingsPanel`
- `Dashboard` imports `StatsWidget`, `ActivityChart`, `RecentActivity`
- Components import from `hooks/`, `utils/`, `types/`, `styles/`

#### Circular Dependencies
The project intentionally includes circular dependencies to demonstrate Yggdrasil's cycle detection:

**Auth Feature Cycle** (`src/features/auth/`):
```
authSlice.ts → authUtils.ts → authValidator.ts → authSlice.ts
```

**Data Feature Cycle** (`src/features/data/`):
```
dataLoader.ts → dataProcessor.ts → dataSource.ts → dataLoader.ts
```

#### Multi-level Depth
The dependency graph includes multiple levels:
- Level 1: App imports components
- Level 2: Components import other components/hooks
- Level 3: Hooks import services/utils
- Level 4: Services import types/config

### Flow View Features

1. **2-Level Deep Expansion**: When you expand a node, it shows both immediate connections and grandchildren automatically.

2. **Connection Count Badges**: Red badges show how many hidden connections each node has.

3. **Visual Feedback**: Nodes glow when expanded, and shake if expansion yields no new nodes.

4. **Bidirectional Traversal**: See both upstream (what imports this) and downstream (what this imports) connections.

## Project Structure

```
demo-project/
├── src/
│   ├── App.tsx                    # Main application component
│   ├── main.tsx                   # Entry point
│   ├── components/
│   │   ├── Shared/                # Reusable UI components
│   │   │   ├── Header.tsx
│   │   │   ├── Button.tsx
│   │   │   ├── Card.tsx
│   │   │   └── Input.tsx
│   │   ├── Dashboard/             # Dashboard feature components
│   │   │   ├── Dashboard.tsx
│   │   │   ├── StatsWidget.tsx
│   │   │   ├── ActivityChart.tsx
│   │   │   └── RecentActivity.tsx
│   │   └── Settings/              # Settings feature components
│   │       ├── SettingsPanel.tsx
│   │       ├── ThemeToggle.tsx
│   │       └── NotificationSettings.tsx
│   ├── hooks/
│   │   ├── useAuth.ts             # Authentication hook
│   │   ├── useData.ts             # Data fetching hook
│   │   └── useLocalStorage.ts     # Local storage hook
│   ├── pages/
│   │   ├── HomePage.tsx
│   │   ├── AboutPage.tsx
│   │   └── ContactPage.tsx
│   ├── utils/
│   │   ├── helpers.ts             # Helper functions (cn, debounce, throttle)
│   │   ├── session.ts             # Session management
│   │   └── validation.ts          # Validation utilities
│   ├── types/
│   │   ├── index.ts               # Core type definitions
│   │   └── api.types.ts           # API-specific types
│   ├── services/
│   │   └── api.ts                 # API service layer
│   ├── config/
│   │   └── app.config.ts          # App configuration
│   ├── features/
│   │   ├── auth/                  # Auth feature (circular dependencies)
│   │   │   ├── authSlice.ts
│   │   │   ├── authUtils.ts
│   │   │   └── authValidator.ts
│   │   └── data/                  # Data feature (circular dependencies)
│   │       ├── dataLoader.ts
│   │       ├── dataProcessor.ts
│   │       └── dataSource.ts
│   └── styles/
│       ├── globals.css
│       └── components.css
├── __tests__/                     # Test files (TEST node type)
│   ├── helpers.test.ts
│   ├── validation.test.ts
│   ├── hooks.test.ts
│   ├── api.test.ts
│   └── components/
│       ├── Button.test.tsx
│       └── Input.test.tsx
├── package.json
├── tsconfig.json
├── vite.config.ts
└── index.html
```

## How to Use with Yggdrasil

1. Open Yggdrasil application
2. Click "Import Project" or select File → Open Project
3. Navigate to and select this `demo-project` folder
4. Explore the visualizations:
   - **Graph View**: See all files and their connections
   - **Flow View**: Click files from the sidebar to expand dependencies
   - **Cycles Panel**: View detected circular dependencies

## Key Files to Explore

| File | Why It's Interesting |
|------|---------------------|
| `src/App.tsx` | Entry point - imports from many places |
| `src/components/Dashboard/Dashboard.tsx` | Aggregates multiple dashboard widgets |
| `src/features/auth/` | Contains intentional circular dependencies |
| `src/features/data/` | Another circular dependency example |
| `src/hooks/useAuth.ts` | Shows hook-to-service-to-utils chain |
| `__tests__/` | Demonstrates TEST node type detection |

## License

MIT
