/**
 * Hotspot detection based on git churn analysis
 */

import type { FileChurn } from './gitAnalysis.js';

/**
 * Hotspot severity levels
 */
export type HotspotSeverity = 'critical' | 'warning' | 'normal';

/**
 * Hotspot file result
 */
export interface HotspotFile {
  filePath: string;
  churnScore: number;
  commitsCount: number;
  authorsCount: number;
  severity: HotspotSeverity;
  riskScore: number;
}

/**
 * Hotspot detection result
 */
export interface HotspotResult {
  critical: HotspotFile[];
  warning: HotspotFile[];
  normal: HotspotFile[];
  totalFiles: number;
}

/**
 * Aggregate churn metrics
 */
export interface ChurnMetrics {
  totalCommits: number;
  totalChurnScore: number;
  averageChurnScore: number;
  totalAdditions: number;
  totalDeletions: number;
  netChange: number;
  totalFiles: number;
}

/**
 * Risky file assessment
 */
export interface RiskyFile {
  filePath: string;
  riskScore: number;
  riskLevel: 'low' | 'medium' | 'high' | 'critical';
  factors: {
    highChurn: boolean;
    manyAuthors: boolean;
    recentActivity: boolean;
  };
}

/**
 * Author distribution for a file
 */
export interface AuthorDistribution {
  filePath: string;
  totalAuthors: number;
  mostFrequentAuthor: string;
  authorCounts: Record<string, number>;
}

/**
 * Detect hotspots based on churn data
 */
export function detectHotspots(fileChurn: FileChurn[]): HotspotResult {
  const critical: HotspotFile[] = [];
  const warning: HotspotFile[] = [];
  const normal: HotspotFile[] = [];

  // Calculate thresholds based on data distribution
  const churnScores = fileChurn.map(f => f.churnScore);
  const avgChurn = churnScores.reduce((a, b) => a + b, 0) / churnScores.length;
  const maxChurn = Math.max(...churnScores);

  for (const file of fileChurn) {
    const riskScore = calculateRiskScore(file);
    const severity = getSeverity(file.churnScore, avgChurn, maxChurn);

    const hotspotFile: HotspotFile = {
      filePath: file.filePath,
      churnScore: file.churnScore,
      commitsCount: file.commitsCount,
      authorsCount: file.authorsCount,
      severity,
      riskScore
    };

    if (severity === 'critical') {
      critical.push(hotspotFile);
    } else if (severity === 'warning') {
      warning.push(hotspotFile);
    } else {
      normal.push(hotspotFile);
    }
  }

  return {
    critical,
    warning,
    normal,
    totalFiles: fileChurn.length
  };
}

/**
 * Calculate aggregate churn metrics
 */
export function calculateChurnMetrics(fileChurn: FileChurn[]): ChurnMetrics {
  const totalCommits = fileChurn.reduce((sum, f) => sum + f.commitsCount, 0);
  const totalChurnScore = fileChurn.reduce((sum, f) => sum + f.churnScore, 0);
  const totalAdditions = fileChurn.reduce((sum, f) => sum + f.totalAdditions, 0);
  const totalDeletions = fileChurn.reduce((sum, f) => sum + f.totalDeletions, 0);
  const netChange = fileChurn.reduce((sum, f) => sum + f.netChange, 0);

  return {
    totalCommits,
    totalChurnScore,
    averageChurnScore: fileChurn.length > 0 ? totalChurnScore / fileChurn.length : 0,
    totalAdditions,
    totalDeletions,
    netChange,
    totalFiles: fileChurn.length
  };
}

/**
 * Identify risky files based on multiple factors
 */
export function identifyRiskyFiles(fileChurn: FileChurn[]): RiskyFile[] {
  const risky: RiskyFile[] = [];

  // Calculate thresholds
  const avgChurn = fileChurn.reduce((sum, f) => sum + f.churnScore, 0) / fileChurn.length;
  const avgAuthors = fileChurn.reduce((sum, f) => sum + f.authorsCount, 0) / fileChurn.length;

  for (const file of fileChurn) {
    const highChurn = file.churnScore > avgChurn * 2;
    const manyAuthors = file.authorsCount > Math.max(3, avgAuthors * 1.5);
    const recentActivity = file.commitsCount > 20; // arbitrary threshold

    const riskScore = calculateRiskScore(file);

    let riskLevel: 'low' | 'medium' | 'high' | 'critical';
    if (riskScore >= 80) {
      riskLevel = 'critical';
    } else if (riskScore >= 60) {
      riskLevel = 'high';
    } else if (riskScore >= 40) {
      riskLevel = 'medium';
    } else {
      riskLevel = 'low';
    }

    if (highChurn || manyAuthors || recentActivity) {
      risky.push({
        filePath: file.filePath,
        riskScore,
        riskLevel,
        factors: {
          highChurn,
          manyAuthors,
          recentActivity
        }
      });
    }
  }

  return risky.sort((a, b) => b.riskScore - a.riskScore);
}

/**
 * Get author distribution for files
 */
export function getAuthorDistribution(
  authorData: Array<{ filePath: string; authors: string[] }>
): Record<string, AuthorDistribution> {
  const distribution: Record<string, AuthorDistribution> = {};

  for (const file of authorData) {
    const authorCounts: Record<string, number> = {};

    for (const author of file.authors) {
      authorCounts[author] = (authorCounts[author] || 0) + 1;
    }

    const sortedAuthors = Object.entries(authorCounts).sort((a, b) => b[1] - a[1]);

    distribution[file.filePath] = {
      filePath: file.filePath,
      totalAuthors: file.authors.length,
      mostFrequentAuthor: sortedAuthors[0]?.[0] || 'unknown',
      authorCounts
    };
  }

  return distribution;
}

/**
 * Calculate risk score for a file (0-100)
 */
function calculateRiskScore(file: FileChurn): number {
  let score = 0;

  // Churn score contribution (0-40 points)
  score += Math.min(40, file.churnScore / 2);

  // Commits count contribution (0-20 points)
  score += Math.min(20, file.commitsCount);

  // Author count contribution (0-20 points) - more authors = more risk
  score += Math.min(20, file.authorsCount * 3);

  // High deletion ratio contribution (0-20 points)
  if (file.totalAdditions + file.totalDeletions > 0) {
    const deletionRatio = file.totalDeletions / (file.totalAdditions + file.totalDeletions);
    if (deletionRatio > 0.5) {
      score += Math.min(20, deletionRatio * 40);
    }
  }

  return Math.min(100, Math.round(score));
}

/**
 * Determine severity based on churn score
 */
function getSeverity(
  churnScore: number,
  avgChurn: number,
  maxChurn: number
): HotspotSeverity {
  // Use absolute thresholds for small datasets
  if (churnScore >= 100 || churnScore > avgChurn * 2) {
    return 'critical';
  }
  if (churnScore >= 40 || churnScore > avgChurn * 1.2) {
    return 'warning';
  }
  return 'normal';
}
