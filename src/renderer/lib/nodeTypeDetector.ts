import type { NodeType } from '../../shared/types';

// ============= FILE PATH PATTERNS =============
const PATTERNS = {
  // Component patterns
  component: {
    extensions: ['.tsx', '.jsx'],
    directories: ['components/', 'src/components/', 'app/components/', 'views/', 'src/views/'],
    filePatterns: [/.*\.component\.(ts|tsx|js|jsx)$/, /.*\.view\.(ts|tsx|js|jsx)$/],
    namingPatterns: [
      /^[A-Z][a-zA-Z0-9]*\.(tsx|jsx)$/, // PascalCase + component extension
      /^(use|create|provide)[A-Z].*\.(tsx|jsx)$/ // Negative patterns for hooks/providers
    ]
  },

  // Hook patterns
  hook: {
    extensions: ['.ts', '.tsx', '.js', '.jsx'],
    directories: ['hooks/', 'src/hooks/', 'lib/hooks/', 'utils/hooks/'],
    filePatterns: [/hooks?\.(ts|tsx|js|jsx)$/],
    namingPatterns: [/^use[A-Z].*$/, /^use[A-Z]/] // Must start with 'use' followed by capital letter
  },

  // Page/route patterns
  page: {
    extensions: ['.tsx', '.jsx', '.mdx'],
    directories: ['pages/', 'src/pages/', 'app/', 'routes/', 'src/routes/', 'app/routes/', 'app/(group)/'],
    filePatterns: [
      /.*\.page\.(ts|tsx|js|jsx)$/,
      /.*\.route\.(ts|tsx|js|jsx)$/
    ],
    namingPatterns: [
      // Next.js App Router specific
      [/^page\.(tsx|jsx)$/],
      // File-based routing pages
      [/index\.(tsx|jsx)$/]
    ]
  },

  // Test patterns
  test: {
    extensions: ['.ts', '.tsx', '.js', '.jsx'],
    directories: ['__tests__/', 'test/', 'tests/', 'spec/', 'src/__tests__/', 'src/test/', 'src/tests/'],
    filePatterns: [
      /\.test\.(ts|tsx|js|jsx)$/,
      /\.spec\.(ts|tsx|js|jsx)$/,
      /^test_[^/]+\.(ts|tsx|js|jsx)$/,
      /^spec_[^/]+\.(ts|tsx|js|jsx)$/
    ],
    namingPatterns: []
  },

  // Style patterns
  style: {
    extensions: ['.css', '.scss', '.sass', '.less', '.styl', '.stylus'],
    directories: ['styles/', 'src/styles/', 'assets/styles/', 'css/', 'scss/', 'sass/'],
    filePatterns: [
      /\.module\.(css|scss|sass|less)$/,
      /\.global\.(css|scss|sass|less)$/
    ],
    namingPatterns: []
  },

  // Type definition patterns
  type: {
    extensions: ['.ts', '.tsx'],
    directories: ['types/', 'src/types/', '@types/', 'typings/'],
    filePatterns: [
      /\.d\.ts$/,
      /.*\.types\.(ts|tsx)$/,
      /.*\.interface\.(ts|tsx)$/
    ],
    namingPatterns: []
  },

  // Config patterns
  config: {
    extensions: ['.js', '.ts', '.json', '.yaml', '.yml', '.toml', '.xml'],
    directories: ['config/', 'configs/'],
    filePatterns: [
      /^(.*\.)?config\.(js|ts|mjs|cjs|json)$/,
      /^(.*\.)?rc\.(js|ts|json|yml|yaml)$/,
      /^(tsconfig|jsconfig|vite|webpack|babel|eslint|prettier|tailwind|postcss)\.(config\.)?(js|ts|mjs|cjs|json)$/,
      /.*\.example\.(env|json)$/,
      /^\.env(\..+)?$/
    ],
    namingPatterns: []
  },

  // Utility/helper patterns
  utility: {
    extensions: ['.ts', '.tsx', '.js', '.jsx'],
    directories: [
      'utils/',
      'src/utils/',
      'lib/',
      'src/lib/',
      'helpers/',
      'src/helpers/',
      'common/',
      'src/common/',
      'shared/',
      'src/shared/'
    ],
    filePatterns: [
      /.*\.util\.(ts|tsx|js|jsx)$/,
      /.*\.helper\.(ts|tsx|js|jsx)$/
    ],
    namingPatterns: []
  }
};

// ============= CONTENT-BASED DETECTION =============

/**
 * Analyzes file content to determine node type
 * This is used when path-based detection is inconclusive
 */
export function detectNodeTypeFromContent(
  filePath: string,
  content: string
): NodeType | null {
  const extension = filePath.split('.').pop()?.toLowerCase();
  const basename = filePath.split('/').pop()?.split('\\').pop() ?? '';

  // Check for component exports (React/Vue/Svelte)
  if (['tsx', 'jsx', 'vue', 'svelte'].includes(extension ?? '')) {
    // React component detection
    if (content.includes('export default function') ||
        content.includes('export function') ||
        content.includes('export const') && content.includes('JSX')) {
      // Check if it returns JSX
      if (content.includes('return') && (content.includes('<') || content.includes('React.Fragment') || content.includes('Fragment'))) {
        // But not a hook
        if (!basename.startsWith('use')) {
          return 'COMPONENT';
        }
      }
    }
  }

  // Check for hooks (must start with 'use' and be a function)
  if (basename.startsWith('use') && /^[A-Z]/.test(basename.slice(3))) {
    if (content.includes('function') || content.includes('=>')) {
      // Make sure it's not just importing hooks
      if (content.includes('export') || content.includes('const ' + basename)) {
        return 'HOOK';
      }
    }
  }

  // Check for class definitions
  if (content.includes('class ') && content.includes('extends ')) {
    return 'CLASS';
  }

  // Check for enum definitions
  if (content.includes('enum ') && extension === 'ts') {
    return 'ENUM';
  }

  // Check for interface/type definitions dominating the file
  if ((content.includes('interface ') || content.includes('type ')) &&
      !content.includes('function ') &&
      !content.includes('export function')) {
    const interfaceCount = (content.match(/interface\s+/g) ?? []).length;
    const typeCount = (content.match(/type\s+/g) ?? []).length;
    if (interfaceCount > 0 || typeCount > 0) {
      return 'TYPE';
    }
  }

  return null;
}

// ============= PATH-BASED DETECTION =============

/**
 * Detects node type based on file path and extension
 */
export function detectNodeTypeFromPath(filePath: string): NodeType | null {
  const normalizedPath = filePath.replace(/\\/g, '/').toLowerCase();
  const basename = filePath.split('/').pop()?.split('\\').pop() ?? '';
  const extension = '.' + (filePath.split('.').pop()?.toLowerCase() ?? '');

  // Check each pattern type
  for (const [type, patterns] of Object.entries(PATTERNS) as Array<[string, typeof PATTERNS[keyof typeof PATTERNS]]>) {
    // Check extension
    if (patterns.extensions.length > 0 && !patterns.extensions.includes(extension)) {
      continue;
    }

    // Check directories
    if (patterns.directories.some((dir) => normalizedPath.includes('/' + dir))) {
      // Special case: hooks shouldn't match if they're components
      if (type === 'hook') {
        // Verify hook naming convention
        if (/^use[A-Z]/.test(basename)) {
          return 'HOOK' as NodeType;
        }
        continue;
      }
      return type.toUpperCase() as NodeType;
    }

    // Check file patterns
    if (patterns.filePatterns.some((pattern) => pattern.test(normalizedPath))) {
      return type.toUpperCase() as NodeType;
    }

    // Check naming patterns (only for certain types)
    if (patterns.namingPatterns.length > 0) {
      for (const pattern of patterns.namingPatterns) {
        if (Array.isArray(pattern)) {
          // Special handling for Next.js page pattern
          if (pattern[0].test(basename) && normalizedPath.includes('/app/')) {
            return 'PAGE';
          }
        } else if (pattern.test(basename)) {
          return type.toUpperCase() as NodeType;
        }
      }
    }
  }

  return null;
}

// ============= MAIN DETECTION FUNCTION =============

// Cache for detection results
const detectionCache = new Map<string, NodeType>();

/**
 * Main function to detect node type
 * Combines path-based and content-based detection
 */
export function detectNodeType(
  filePath: string,
  content?: string
): NodeType {
  // Check cache first
  if (detectionCache.has(filePath)) {
    return detectionCache.get(filePath)!;
  }

  // Try path-based detection first
  let detectedType = detectNodeTypeFromPath(filePath);

  // If inconclusive and content is provided, try content-based detection
  if (!detectedType && content) {
    detectedType = detectNodeTypeFromContent(filePath, content);
  }

  // Default to FILE if no type detected
  const result = detectedType ?? 'FILE';

  // Cache the result
  detectionCache.set(filePath, result);

  return result;
}

/**
 * Clears the detection cache
 * Useful when re-analyzing a project
 */
export function clearNodeTypeCache(): void {
  detectionCache.clear();
}

/**
 * Batch detect node types for multiple files
 */
export function detectNodeTypes(
  files: Array<{ path: string; content?: string }>
): Map<string, NodeType> {
  const results = new Map<string, NodeType>();

  files.forEach((file) => {
    results.set(file.path, detectNodeType(file.path, file.content));
  });

  return results;
}

// ============= NODE TYPE UTILITIES =============

/**
 * Gets the display name for a node type
 */
export function getNodeTypeName(type: NodeType): string {
  const names: Record<NodeType, string> = {
    FILE: 'File',
    COMPONENT: 'Component',
    FUNCTION: 'Function',
    CLASS: 'Class',
    HOOK: 'Hook',
    MODULE: 'Module',
    PAGE: 'Page',
    UTILITY: 'Utility',
    STYLE: 'Style',
    TEST: 'Test',
    TYPE: 'Type',
    ENUM: 'Enum',
    CONSTANT: 'Constant',
    CONFIG: 'Config',
    ASSET: 'Asset'
  };
  return names[type] ?? type;
}

/**
 * Gets the color for a node type
 */
export function getNodeTypeColor(type: NodeType): string {
  const colors: Record<NodeType, string> = {
    COMPONENT: '#3b82f6',    // Blue
    HOOK: '#a855f7',         // Purple
    PAGE: '#22c55e',         // Green
    UTILITY: '#64748b',      // Slate
    STYLE: '#ec4899',        // Pink
    TEST: '#f59e0b',         // Amber
    TYPE: '#06b6d4',         // Cyan
    CONFIG: '#8b5cf6',       // Violet
    FILE: '#64748b',         // Slate (same as utility)
    FUNCTION: '#60a5fa',     // Light Blue
    CLASS: '#818cf8',        // Indigo
    MODULE: '#94a3b8',       // Light Slate
    ENUM: '#f472b6',         // Light Pink
    CONSTANT: '#fbbf24',     // Yellow
    ASSET: '#10b981'         // Emerald
  };
  return colors[type] ?? '#64748b';
}

/**
 * Gets the icon name for a node type (for lucide-react)
 */
export function getNodeTypeIcon(type: NodeType): string {
  const icons: Record<NodeType, string> = {
    COMPONENT: 'box',
    HOOK: 'workflow',
    PAGE: 'file-text',
    UTILITY: 'wrench',
    STYLE: 'palette',
    TEST: 'flask',
    TYPE: 'braces',
    CONFIG: 'settings',
    FILE: 'file',
    FUNCTION: 'code',
    CLASS: 'layers',
    MODULE: 'package',
    ENUM: 'list',
    CONSTANT: 'hash',
    ASSET: 'image'
  };
  return icons[type] ?? 'file';
}

/**
 * Gets the size category for a node type
 */
export function getNodeSize(type: NodeType): 'small' | 'medium' | 'large' {
  if (type === 'PAGE' || type === 'MODULE') return 'large';
  if (type === 'COMPONENT' || type === 'CLASS') return 'medium';
  if (type === 'HOOK' || type === 'UTILITY' || type === 'STYLE') return 'small';
  return 'medium';
}

/**
 * Checks if a node type should be visible by default
 */
export function isNodeTypeVisibleByDefault(type: NodeType): boolean {
  const hiddenByDefault: NodeType[] = ['TEST', 'ASSET'];
  return !hiddenByDefault.includes(type);
}
