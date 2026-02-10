export type GraphNodeType = {
  id: string;
  label: string;
  path: string;
  imports: string[];
  importedBy: string[];
  lines: number;
  preview: string;
};

export type GraphEdgeType = {
  id: string;
  source: string;
  target: string;
};

export type AnalysisResult = {
  projectPath: string;
  nodes: GraphNodeType[];
  edges: GraphEdgeType[];
  files: string[];
};

export type RecentProject = {
  path: string;
  lastOpenedAt: string;
};

export type Api = {
  pickFolder: () => Promise<string | null>;
  analyzeProject: (projectPath: string) => Promise<AnalysisResult>;
  loadDemoProject: () => Promise<AnalysisResult>;
  getRecentProjects: () => Promise<RecentProject[]>;
};
