import type { FileChurn } from './gitAnalysis.js';
import type { CodeMetricsResult } from './codeMetrics.js';

/**
 * Filter options for analysis panel
 */
export interface AnalysisFilterOptions {
  // Complexity filters
  minComplexity?: number;
  maxComplexity?: number;

  // Coupling filters
  maxEfferentCoupling?: number;
  maxAfferentCoupling?: number;
  minInstability?: number;
  maxInstability?: number;

  // Maintainability filters
  minMaintainabilityIndex?: number;
  maxMaintainabilityIndex?: number;

  // Git churn filters
  minChurnScore?: number;
  maxChurnScore?: number;

  // File size filters
  minLinesOfCode?: number;
  maxLinesOfCode?: number;
}

/**
 * Analysis data for a file
 */
export interface FileAnalysisData {
  filePath: string;
  metrics?: CodeMetricsResult;
  churn?: FileChurn;
  hasCircularDependency?: boolean;
}

/**
 * Filtered analysis results
 */
export interface FilteredAnalysisResult {
  files: FileAnalysisData[];
  totalComplexity: number;
  averageMaintainability: number;
  totalChurn: number;
  riskyFiles: string[];
}

/**
 * Filter files based on analysis criteria
 */
export function filterFilesByAnalysis(
  files: FileAnalysisData[],
  options: AnalysisFilterOptions
): FileAnalysisData[] {
  // Determine which filters are active
  const hasMetricsFilter = options.minComplexity !== undefined ||
                           options.maxComplexity !== undefined ||
                           options.maxEfferentCoupling !== undefined ||
                           options.maxAfferentCoupling !== undefined ||
                           options.minInstability !== undefined ||
                           options.maxInstability !== undefined ||
                           options.minMaintainabilityIndex !== undefined ||
                           options.maxMaintainabilityIndex !== undefined ||
                           options.minLinesOfCode !== undefined ||
                           options.maxLinesOfCode !== undefined;

  const hasChurnFilter = options.minChurnScore !== undefined ||
                         options.maxChurnScore !== undefined;

  return files.filter(file => {
    // If metrics filters are active, only include files with metrics
    if (hasMetricsFilter && !file.metrics) {
      return false;
    }

    // If churn filters are active, only include files with churn
    if (hasChurnFilter && !file.churn) {
      return false;
    }

    // Complexity filters
    if (file.metrics) {
      if (options.minComplexity !== undefined && file.metrics.complexity < options.minComplexity) {
        return false;
      }
      if (options.maxComplexity !== undefined && file.metrics.complexity > options.maxComplexity) {
        return false;
      }

      // Coupling filters
      if (options.maxEfferentCoupling !== undefined &&
          file.metrics.coupling.efferent > options.maxEfferentCoupling) {
        return false;
      }
      if (options.maxAfferentCoupling !== undefined &&
          file.metrics.coupling.afferent > options.maxAfferentCoupling) {
        return false;
      }
      if (options.minInstability !== undefined &&
          file.metrics.coupling.instability < options.minInstability) {
        return false;
      }
      if (options.maxInstability !== undefined &&
          file.metrics.coupling.instability > options.maxInstability) {
        return false;
      }

      // Maintainability filter
      if (options.minMaintainabilityIndex !== undefined &&
          file.metrics.maintainabilityIndex < options.minMaintainabilityIndex) {
        return false;
      }
      if (options.maxMaintainabilityIndex !== undefined &&
          file.metrics.maintainabilityIndex > options.maxMaintainabilityIndex) {
        return false;
      }

      // Lines of code filter
      if (options.minLinesOfCode !== undefined &&
          file.metrics.linesOfCode < options.minLinesOfCode) {
        return false;
      }
      if (options.maxLinesOfCode !== undefined &&
          file.metrics.linesOfCode > options.maxLinesOfCode) {
        return false;
      }
    }

    // Churn filters
    if (file.churn) {
      if (options.minChurnScore !== undefined && file.churn.churnScore < options.minChurnScore) {
        return false;
      }
      if (options.maxChurnScore !== undefined && file.churn.churnScore > options.maxChurnScore) {
        return false;
      }
    }

    return true;
  });
}

/**
 * Calculate aggregate statistics for filtered files
 */
export function calculateAnalysisStats(
  files: FileAnalysisData[]
): FilteredAnalysisResult {
  let totalComplexity = 0;
  let totalMaintainability = 0;
  let maintainabilityCount = 0;
  let totalChurn = 0;
  const riskyFiles: string[] = [];

  for (const file of files) {
    if (file.metrics) {
      totalComplexity += file.metrics.complexity;

      if (file.metrics.maintainabilityIndex > 0) {
        totalMaintainability += file.metrics.maintainabilityIndex;
        maintainabilityCount++;
      }

      // Identify risky files
      if (file.metrics.complexity > 15 ||
          file.metrics.coupling.efferent > 10 ||
          file.metrics.maintainabilityIndex < 40) {
        riskyFiles.push(file.filePath);
      }
    }

    if (file.churn) {
      totalChurn += file.churn.churnScore;
    }
  }

  return {
    files,
    totalComplexity,
    averageMaintainability: maintainabilityCount > 0
      ? Math.round(totalMaintainability / maintainabilityCount)
      : 0,
    totalChurn,
    riskyFiles
  };
}

/**
 * Get preset filter configurations
 */
export function getFilterPresets(): Record<string, AnalysisFilterOptions> {
  return {
    highComplexity: {
      minComplexity: 10
    },
    lowMaintainability: {
      maxMaintainabilityIndex: 50
    },
    highChurn: {
      minChurnScore: 10
    },
    unstableModules: {
      minInstability: 0.7
    },
    stableModules: {
      maxInstability: 0.3
    },
    largeFiles: {
      minLinesOfCode: 500
    }
  };
}
