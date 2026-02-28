# Yggdrasil - Codebase Visualization & Analysis Tool

Desktop Electron application for visualizing and analyzing code dependencies and data flow across JavaScript, TypeScript, and Go projects.

![Yggdrasil](https://img.shields.io/badge/version-0.1.0-blue)
![TypeScript](https://img.shields.io/badge/TypeScript-5.0-blue)
![Electron](https://img.shields.io/badge/Electron-Latest-green)
![License](https://img.shields.io/badge/license-MIT-green)

## Features

### Core Visualization
- **Dependency Graph**: Interactive 2D visualization using ReactFlow
- **Flow View**: Expandable upstream/downstream dependency exploration with connection badges
- **File Tree Sidebar**: Hierarchical file browser with dependency-aware sorting
- **Node Inspector**: Detailed file inspection with code preview
- **Smart Filtering**: Filter by node type, edge type, and search queries

### Language Support
- **TypeScript** / **JavaScript** (`.ts`, `.tsx`, `.js`, `.jsx`)
- **Go** (`.go`) with tree-sitter parsing
- **CSS** / **SCSS** / **Sass** / **Less**

### Advanced Analysis
- **Data Flow Analysis**: Trace how data flows through your codebase
  - Source identification (where functions/types are defined)
  - Consumer detection (find all files using an identifier)
  - Impact analysis (what breaks if you change X?)
  - Variable tracking within files
  - Cross-file flow visualization
  - Function ranking by impact

- **Code Metrics**:
  - Cyclomatic complexity
  - Maintainability index
  - Code coupling (afferent/efferent)
  - Lines of code vs comments

- **Git Integration**:
  - File churn analysis
  - Commit history per file
  - Multi-branch project comparison
  - Branch-specific analysis

### Import/Export
- **Diagram Export**: Export to Mermaid or PlantUML formats
- **Project Export**: Save and load project analysis snapshots
- **Demo Project**: Built-in demo showcasing all features

## Screenshots

The app features a dark-themed digital archaeology aesthetic with:
- Interactive node graphs
- Expandable flow visualization
- Inspector panel with tabs (Metrics/Data Flow)
- Symbol search with autocomplete

## Installation & Development

```bash
# Install dependencies
npm install

# Development mode
npm run dev

# Build for production
npm run build

# Run production build
npm run start

# Run tests
npm test

# Run tests with UI
npm test -- --ui
```

### Windows Development Notes

This project uses **tree-sitter** for Go code parsing. On Windows, you may need:

1. **Windows SDK** - Installed via Visual Studio Installer
2. **Visual Studio 2022** (or Build Tools)
3. **C++20** support

If you encounter tree-sitter build errors:
```bash
# Install with build scripts skipped, then patch and rebuild
npm install tree-sitter --ignore-scripts
# Manually patch binding.gyp to use C++20
npm rebuild
```

## Architecture

```
yggdrasil/
├── src/
│   ├── main/           # Electron main process
│   │   ├── analysis.ts      # TS/JS project analysis
│   │   ├── go-parser.ts     # Go language parser (tree-sitter)
│   │   ├── data-flow.ts     # Data flow analysis
│   │   └── __tests__/       # Unit & integration tests
│   ├── renderer/       # React frontend
│   │   ├── components/      # UI components
│   │   ├── store/           # Zustand state management
│   │   └── styles.css       # Application styles
│   ├── preload/        # Electron preload scripts
│   └── shared/         # Shared TypeScript types
└── test-fixtures/     # Test data for development
```

## Data Flow Analysis

The data flow feature helps you understand how data moves through your codebase:

1. **Symbol Search**: Enter any function, type, or variable name
2. **Source Detection**: See where it's defined with line numbers
3. **Consumer Discovery**: Find all files that use it
4. **Impact Scoring**: Understand change impact before refactoring
5. **Flow Chains**: Visualize the complete data path

## Keyboard Shortcuts

- `Ctrl/Cmd + O` - Open local project
- `Ctrl/Cmd + E` - Export project
- `Escape` - Clear selection

## Roadmap

See [docs/roadmap.md](docs/roadmap.md) for planned features.

## Contributing

Contributions are welcome! Please run tests before submitting PRs:

```bash
npm test
npm run lint  # If linter is configured
```

## License

MIT License - see LICENSE file for details.
