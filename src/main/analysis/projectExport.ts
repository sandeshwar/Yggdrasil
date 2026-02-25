/**
 * Project Export/Import Module
 *
 * Allows saving and loading full project analysis snapshots,
 * enabling sharing of visualization data without requiring source code.
 */

import type { GraphNodeType, GraphEdgeType, CircularDependency } from '../../shared/types.js';
import { gzipSync, gunzipSync } from 'node:zlib';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

// ============= VERSION =============
const EXPORT_FORMAT_VERSION = '1.0.0';

// ============= EXPORT FORMAT TYPES =============

/**
 * Full project export data structure
 */
export interface ProjectExportData {
  // Format metadata
  format: 'yggdrasil-project';
  version: string;

  // Project metadata
  project: {
    name: string;
    path: string;  // Original path (for reference, not required on import)
    exportedAt: string;  // ISO timestamp
    yggdrasilVersion: string;
  };

  // Graph data
  nodes: GraphNodeType[];
  edges: GraphEdgeType[];

  // Analysis data
  analysis: {
    fileCount: number;
    totalLines: number;
    languageStats: Record<string, number>;
    circularDependencies: CircularDependency[];
  };

  // View state (optional, for restoring user's view)
  viewState?: {
    layoutAlgorithm: string;
    cameraPosition: { x: number; y: number };
    zoom: number;
  };

  // Integrity check
  checksum: string;  // SHA-256 hash of all data above
}

/**
 * Export options
 */
export interface ProjectExportOptions {
  includeViewState?: boolean;  // Include camera/zoom state
  compressed?: boolean;         // Use gzip compression
  compressionLevel?: number;    // 0-9, default 6
}

/**
 * Import validation result
 */
export interface ImportValidationResult {
  valid: boolean;
  version: string;
  projectName: string;
  nodeCount: number;
  edgeCount: number;
  warnings: string[];
  errors: string[];
}

// ============= EXPORT =============

/**
 * Export current project data to a portable format
 */
export function exportProject(
  nodes: GraphNodeType[],
  edges: GraphEdgeType[],
  projectPath: string,
  projectName: string,
  circularDependencies: CircularDependency[] = [],
  options: ProjectExportOptions = {}
): ProjectExportData {
  const {
    includeViewState = false,
  } = options;

  // Calculate language stats
  const languageStats = calculateLanguageStats(nodes);
  const totalLines = nodes.reduce((sum, n) => sum + (n.lines || 0), 0);

  // Build export data (without checksum first)
  const exportData: Omit<ProjectExportData, 'checksum'> = {
    format: 'yggdrasil-project',
    version: EXPORT_FORMAT_VERSION,
    project: {
      name: projectName,
      path: projectPath,
      exportedAt: new Date().toISOString(),
      yggdrasilVersion: getPackageVersion(),
    },
    nodes,
    edges,
    analysis: {
      fileCount: nodes.length,
      totalLines,
      languageStats,
      circularDependencies,
    },
  };

  // Add optional view state
  if (includeViewState) {
    exportData.viewState = {
      layoutAlgorithm: 'grid',  // Could be passed in from actual state
      cameraPosition: { x: 0, y: 0 },
      zoom: 1,
    };
  }

  // Calculate checksum
  const checksum = calculateChecksum(exportData);

  return {
    ...exportData,
    checksum,
  };
}

/**
 * Export project to file
 */
export function exportProjectToFile(
  nodes: GraphNodeType[],
  edges: GraphEdgeType[],
  projectPath: string,
  projectName: string,
  outputPath: string,
  circularDependencies: CircularDependency[] = [],
  options: ProjectExportOptions = {}
): { success: boolean; path: string; size: number; error?: string } {
  try {
    const exportData = exportProject(
      nodes,
      edges,
      projectPath,
      projectName,
      circularDependencies,
      options
    );

    const jsonString = JSON.stringify(exportData, null, 2);
    let dataToWrite: Buffer;

    if (options.compressed) {
      const compressed = gzipSync(
        Buffer.from(jsonString, 'utf-8'),
        options.compressionLevel ? { level: options.compressionLevel } : undefined
      );
      dataToWrite = compressed;
    } else {
      dataToWrite = Buffer.from(jsonString, 'utf-8');
    }

    writeFileSync(outputPath, dataToWrite);

    return {
      success: true,
      path: outputPath,
      size: dataToWrite.length,
    };
  } catch (error) {
    return {
      success: false,
      path: outputPath,
      size: 0,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

// ============= IMPORT =============

/**
 * Validate imported project data
 */
export function validateImport(data: unknown): ImportValidationResult {
  const warnings: string[] = [];
  const errors: string[] = [];

  // Basic type check
  if (!data || typeof data !== 'object') {
    return {
      valid: false,
      version: 'unknown',
      projectName: 'unknown',
      nodeCount: 0,
      edgeCount: 0,
      warnings: [],
      errors: ['Invalid data: not an object'],
    };
  }

  const obj = data as Record<string, unknown>;

  // Check format
  if (obj.format !== 'yggdrasil-project') {
    errors.push(`Invalid format: expected 'yggdrasil-project', got '${obj.format}'`);
  }

  // Check version
  if (typeof obj.version !== 'string') {
    errors.push('Missing or invalid version');
  } else {
    const version = obj.version;
    if (!isCompatibleVersion(version)) {
      warnings.push(`Export version ${version} may not be fully compatible with current version ${EXPORT_FORMAT_VERSION}`);
    }
  }

  // Check project metadata
  if (!obj.project || typeof obj.project !== 'object') {
    errors.push('Missing project metadata');
  } else {
    const project = obj.project as Record<string, unknown>;
    if (typeof project.name !== 'string') {
      errors.push('Missing project name');
    }
  }

  // Check nodes
  if (!Array.isArray(obj.nodes)) {
    errors.push('Missing or invalid nodes array');
  }

  // Check edges
  if (!Array.isArray(obj.edges)) {
    errors.push('Missing or invalid edges array');
  }

  // Check checksum
  if (typeof obj.checksum !== 'string') {
    errors.push('Missing checksum - data may be corrupted');
  } else {
    // Verify checksum
    const dataWithoutChecksum = { ...obj };
    delete dataWithoutChecksum.checksum;
    const calculatedChecksum = calculateChecksum(dataWithoutChecksum);

    if (obj.checksum !== calculatedChecksum) {
      errors.push('Checksum mismatch - data may be corrupted or tampered with');
    }
  }

  // Check for path traversal attempts in node paths
  if (Array.isArray(obj.nodes)) {
    for (const node of obj.nodes) {
      if (node.path && typeof node.path === 'string') {
        if (node.path.includes('..') || node.path.startsWith('/') || /^[A-Za-z]:/.test(node.path)) {
          warnings.push(`Node contains potentially unsafe path: ${node.path}`);
        }
      }
    }
  }

  const valid = errors.length === 0;

  const projectName = (obj.project && typeof obj.project === 'object' && 'name' in obj.project && typeof obj.project.name === 'string')
    ? obj.project.name
    : 'unknown';

  return {
    valid,
    version: (obj.version as string) || 'unknown',
    projectName,
    nodeCount: Array.isArray(obj.nodes) ? obj.nodes.length : 0,
    edgeCount: Array.isArray(obj.edges) ? obj.edges.length : 0,
    warnings,
    errors,
  };
}

/**
 * Import project from file
 */
export function importProjectFromFile(
  filePath: string
): { success: boolean; data?: ProjectExportData; validation?: ImportValidationResult; error?: string } {
  try {
    if (!existsSync(filePath)) {
      return {
        success: false,
        error: `File not found: ${filePath}`,
      };
    }

    const fileContent = readFileSync(filePath);
    let jsonString: string;

    // Try to detect if compressed
    try {
      jsonString = gunzipSync(fileContent).toString('utf-8');
    } catch {
      // Not compressed, use as-is
      jsonString = fileContent.toString('utf-8');
    }

    const parsed = JSON.parse(jsonString);

    // Validate
    const validation = validateImport(parsed);
    if (!validation.valid) {
      return {
        success: false,
        validation,
        error: 'Import validation failed',
      };
    }

    return {
      success: true,
      data: parsed as ProjectExportData,
      validation,
    };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

/**
 * Convert imported data to AnalysisResult format
 */
export function importToAnalysisResult(data: ProjectExportData): {
  projectPath: string;
  nodes: GraphNodeType[];
  edges: GraphEdgeType[];
  files: string[];
  projectName?: string;
  languageStats?: Record<string, number>;
} {
  return {
    projectPath: `<imported>: ${data.project.name}`,
    nodes: data.nodes,
    edges: data.edges,
    files: data.nodes.map(n => n.path),
    projectName: data.project.name,
    languageStats: data.analysis.languageStats,
  };
}

// ============= UTILITIES =============

/**
 * Calculate SHA-256 checksum of data
 */
function calculateChecksum(data: unknown): string {
  const jsonString = JSON.stringify(data, Object.keys(data as Record<string, unknown>).sort());
  return createHash('sha256').update(jsonString).digest('hex');
}

/**
 * Calculate language statistics from nodes
 */
function calculateLanguageStats(nodes: GraphNodeType[]): Record<string, number> {
  const stats: Record<string, number> = {};

  for (const node of nodes) {
    const ext = node.path.split('.').pop()?.toLowerCase() || 'unknown';
    stats[ext] = (stats[ext] || 0) + 1;
  }

  return stats;
}

/**
 * Get package version
 */
function getPackageVersion(): string {
  try {
    // In production, this would read from package.json
    // For now, return a constant
    return '0.1.0';
  } catch {
    return '0.1.0';
  }
}

/**
 * Check if version is compatible
 */
function isCompatibleVersion(version: string): boolean {
  const major = parseInt(version.split('.')[0], 10);
  const currentMajor = parseInt(EXPORT_FORMAT_VERSION.split('.')[0], 10);
  return major === currentMajor;
}

/**
 * Generate a secure token for validation
 */
export function generateSecureToken(): string {
  return randomBytes(32).toString('hex');
}

/**
 * Sanitize paths from imported data to prevent directory traversal
 */
export function sanitizePath(path: string): string {
  // Remove any directory traversal attempts
  let sanitized = path.replace(/\.\./g, '');
  // Remove leading slashes
  sanitized = sanitized.replace(/^\/+/, '');
  // Remove Windows drive letters
  sanitized = sanitized.replace(/^[A-Za-z]:/, '');
  return sanitized;
}
