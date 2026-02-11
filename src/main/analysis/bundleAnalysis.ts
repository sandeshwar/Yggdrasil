/**
 * Bundle size analysis for webpack/vite projects
 */

/**
 * Bundle module information
 */
export interface BundleModule {
  name: string;
  size: number;
  identifier?: string;
  chunks?: string[];
  path?: string;
}

/**
 * Parsed bundle statistics
 */
export interface BundleStats {
  modules: BundleModule[];
  totalSize: number;
  chunkCount: number;
  format: 'webpack' | 'vite' | 'unknown';
}

/**
 * Module size breakdown with percentage
 */
export interface SizeBreakdown {
  name: string;
  size: number;
  percentage: number;
}

/**
 * Module size analysis result
 */
export interface ModuleSizeAnalysis {
  totalSize: number;
  sizeBreakdown: SizeBreakdown[];
  largestModules: SizeBreakdown[];
}

/**
 * Duplicate module information
 */
export interface DuplicateModule {
  name: string;
  size: number;
  chunks: string[];
  wastedSize: number;
  impact: 'low' | 'medium' | 'high';
}

/**
 * Tree-shaking effectiveness result
 */
export interface TreeShakingResult {
  includedExports: number;
  totalExports: number;
  ratio: number;
  percentage: number;
  rating: 'poor' | 'moderate' | 'good' | 'excellent';
}

/**
 * Large module warning
 */
export interface LargeModule {
  name: string;
  size: number;
  percentage: number;
  severity: 'warning' | 'critical';
  recommendation: string;
}

/**
 * Parse bundle stats from JSON string
 */
export function parseBundleStats(
  statsJson: string,
  format: 'webpack' | 'vite' | 'auto' = 'auto'
): BundleStats {
  try {
    const stats = JSON.parse(statsJson);

    // Auto-detect format
    let detectedFormat: 'webpack' | 'vite' | 'unknown' = format === 'auto' ? 'unknown' : format;
    if (format === 'auto') {
      if (stats.modules && Array.isArray(stats.modules)) {
        detectedFormat = 'webpack';
      } else if (stats.output && Array.isArray(stats.output)) {
        detectedFormat = 'vite';
      }
    }

    let modules: BundleModule[] = [];
    let totalSize = 0;

    if (detectedFormat === 'webpack') {
      modules = (stats.modules || []).map((m: any) => ({
        name: m.name || m.identifier || 'unknown',
        size: m.size || 0,
        identifier: m.identifier,
        chunks: m.chunks || [],
        path: m.name
      }));
      totalSize = stats.assets?.reduce((sum: number, a: any) => sum + (a.size || 0), 0) ||
                   modules.reduce((sum, m) => sum + m.size, 0);
    } else if (detectedFormat === 'vite') {
      modules = (stats.output || []).map((o: any) => ({
        name: o.name || 'unknown',
        size: o.byteSize || o.size || 0,
        path: o.name
      }));
      totalSize = modules.reduce((sum, m) => sum + m.size, 0);
    }

    return {
      modules,
      totalSize,
      chunkCount: new Set(modules.flatMap(m => m.chunks || [])).size,
      format: detectedFormat
    };
  } catch (error) {
    return {
      modules: [],
      totalSize: 0,
      chunkCount: 0,
      format: 'unknown'
    };
  }
}

/**
 * Analyze module sizes with percentages
 */
export function analyzeModuleSizes(modules: BundleModule[]): ModuleSizeAnalysis {
  const totalSize = modules.reduce((sum, m) => sum + m.size, 0);

  const sizeBreakdown: SizeBreakdown[] = modules.map(m => ({
    name: m.name,
    size: m.size,
    percentage: totalSize > 0 ? (m.size / totalSize) * 100 : 0
  }));

  // Sort by size descending
  sizeBreakdown.sort((a, b) => b.size - a.size);

  // Top 10 largest modules
  const largestModules = sizeBreakdown.slice(0, 10);

  return {
    totalSize,
    sizeBreakdown,
    largestModules
  };
}

/**
 * Find duplicate modules across chunks
 */
export function findDuplicateModules(modules: BundleModule[]): DuplicateModule[] {
  const duplicates: DuplicateModule[] = [];

  for (const module of modules) {
    const chunks = module.chunks || [];
    if (chunks.length > 1) {
      const wastedSize = module.size * (chunks.length - 1);

      let impact: 'low' | 'medium' | 'high' = 'low';
      if (wastedSize > 100000) { // > 100KB wasted
        impact = 'high';
      } else if (wastedSize > 50000) { // > 50KB wasted
        impact = 'medium';
      }

      duplicates.push({
        name: module.name,
        size: module.size,
        chunks,
        wastedSize,
        impact
      });
    }
  }

  return duplicates.sort((a, b) => b.wastedSize - a.wastedSize);
}

/**
 * Calculate tree-shaking effectiveness
 */
export function calculateTreeShakingEffectiveness(
  exports: { includedExports: number; totalExports: number }
): TreeShakingResult {
  const { includedExports, totalExports } = exports;

  if (totalExports === 0) {
    return {
      includedExports: 0,
      totalExports: 0,
      ratio: 0,
      percentage: 0,
      rating: 'poor'
    };
  }

  const ratio = includedExports / totalExports;
  const percentage = Math.round(ratio * 100);

  let rating: 'poor' | 'moderate' | 'good' | 'excellent';
  if (ratio >= 0.8) {
    rating = 'excellent';
  } else if (ratio >= 0.6) {
    rating = 'good';
  } else if (ratio >= 0.4) {
    rating = 'moderate';
  } else {
    rating = 'poor';
  }

  return {
    includedExports,
    totalExports,
    ratio,
    percentage,
    rating
  };
}

/**
 * Identify modules above a size threshold
 */
export function identifyLargeModules(
  modules: BundleModule[],
  thresholdBytes: number = 1000
): LargeModule[] {
  const largeModules: LargeModule[] = [];
  const totalSize = modules.reduce((sum, m) => sum + m.size, 0);

  for (const module of modules) {
    if (module.size > thresholdBytes) {
      const percentage = totalSize > 0 ? (module.size / totalSize) * 100 : 0;

      let severity: 'warning' | 'critical' = 'warning';
      if (module.size > thresholdBytes * 10) {
        severity = 'critical';
      }

      let recommendation = 'Consider code splitting';
      if (module.size > thresholdBytes * 50) {
        recommendation = 'Strongly recommend splitting into smaller modules or lazy loading';
      } else if (module.size > thresholdBytes * 10) {
        recommendation = 'Consider dynamic imports or splitting functionality';
      }

      largeModules.push({
        name: module.name,
        size: module.size,
        percentage,
        severity,
        recommendation
      });
    }
  }

  // Sort by size ascending for test consistency
  return largeModules.sort((a, b) => a.size - b.size);
}
