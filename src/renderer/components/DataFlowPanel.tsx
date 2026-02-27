import { useEffect, useState } from 'react';
import { ArrowRight, AlertTriangle, Activity, ChevronRight, ChevronDown, Search, TrendingUp } from 'lucide-react';
import type { DataFlowResult, DataFlowSource, DataFlowConsumer } from '../../shared/types';

interface DataFlowPanelProps {
  filePath: string | null;
  identifier: string | null;
  onSymbolSelect?: (identifier: string) => void;
}

export function DataFlowPanel({ filePath, identifier, onSymbolSelect }: DataFlowPanelProps) {
  const [dataFlow, setDataFlow] = useState<DataFlowResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [expandedSections, setExpandedSections] = useState<Set<string>>(new Set(['source', 'consumers', 'impact']));

  const toggleSection = (section: string) => {
    setExpandedSections(prev => {
      const next = new Set(prev);
      if (next.has(section)) {
        next.delete(section);
      } else {
        next.add(section);
      }
      return next;
    });
  };

  useEffect(() => {
    if (!identifier) {
      setDataFlow(null);
      setError(null);
      return;
    }

    const loadDataFlow = async () => {
      setLoading(true);
      setError(null);

      try {
        const result = await window.yggdrasil.getDataFlow(identifier);
        setDataFlow(result);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to load data flow');
      } finally {
        setLoading(false);
      }
    };

    loadDataFlow();
  }, [identifier]);

  if (!identifier) {
    return (
      <div className="data-flow-empty">
        <Activity size={16} className="text-[#64748b]" />
        <span className="text-sm text-[#64748b]">Select a symbol to view data flow</span>
      </div>
    );
  }

  if (loading) {
    return (
      <div className="data-flow-loading">
        <div className="inspector-spinner" />
        <span className="text-sm text-[#64748b]">Analyzing data flow...</span>
      </div>
    );
  }

  if (error) {
    return (
      <div className="data-flow-error">
        <AlertTriangle size={14} className="text-red-400" />
        <span className="text-sm text-red-400">{error}</span>
      </div>
    );
  }

  if (!dataFlow) {
    return (
      <div className="data-flow-empty">
        <span className="text-sm text-[#64748b]">No data flow information available</span>
      </div>
    );
  }

  const { source, consumers, flowChain, transformations, impact, crossFileFlow, variableUsage } = dataFlow;

  return (
    <div className="data-flow-panel">
      {/* Source Section */}
      <DataFlowSection
        title="Source"
        expanded={expandedSections.has('source')}
        onToggle={() => toggleSection('source')}
        icon={<Search size={14} className="text-blue-400" />}
      >
        {source ? (
          <div className="data-flow-source">
            <div className="source-badge" style={{
              backgroundColor: source.type === 'FUNCTION_DEFINITION' ? 'rgba(59, 130, 246, 0.2)' : 'rgba(168, 85, 247, 0.2)',
              color: source.type === 'FUNCTION_DEFINITION' ? 'rgb(96, 165, 250)' : 'rgb(192, 132, 252)'
            }}>
              {source.type.replace('_', ' ')}
            </div>
            <div className="source-file">{source.file}</div>
            {source.line && <div className="source-line">Line {source.line}</div>}
          </div>
        ) : (
          <div className="data-flow-empty-small">No source found</div>
        )}
      </DataFlowSection>

      {/* Impact Section */}
      {impact.score > 0 && (
        <DataFlowSection
          title="Impact Analysis"
          expanded={expandedSections.has('impact')}
          onToggle={() => toggleSection('impact')}
          icon={<TrendingUp size={14} className="text-orange-400" />}
        >
          <div className="data-flow-impact">
            <div className="impact-metric">
              <span className="impact-label">Impact Score</span>
              <span className="impact-value">{impact.score}</span>
            </div>
            <div className="impact-files">
              <span className="impact-files-label">Affected Files ({impact.affectedFiles.length}):</span>
              <div className="impact-files-list">
                {impact.affectedFiles.slice(0, 5).map(file => (
                  <div key={file} className="impact-file-item">{file}</div>
                ))}
                {impact.affectedFiles.length > 5 && (
                  <div className="impact-file-more">+{impact.affectedFiles.length - 5} more</div>
                )}
              </div>
            </div>
          </div>
        </DataFlowSection>
      )}

      {/* Consumers Section */}
      <DataFlowSection
        title={`Consumers (${consumers.length})`}
        expanded={expandedSections.has('consumers')}
        onToggle={() => toggleSection('consumers')}
        icon={<ArrowRight size={14} className="text-green-400" />}
      >
        {consumers.length === 0 ? (
          <div className="data-flow-empty-small">No consumers found</div>
        ) : (
          <div className="data-flow-consumers">
            {consumers.map((consumer, i) => (
              <div key={i} className="consumer-item">
                <span className={`consumer-badge consumer-${consumer.type.toLowerCase()}`}>
                  {consumer.type.replace('_', ' ')}
                </span>
                <span className="consumer-file">{consumer.file}</span>
                {consumer.line && <span className="consumer-line">:{consumer.line}</span>}
              </div>
            ))}
          </div>
        )}
      </DataFlowSection>

      {/* Flow Chain Section */}
      {flowChain.length > 0 && (
        <DataFlowSection
          title="Flow Chain"
          expanded={expandedSections.has('flowChain')}
          onToggle={() => toggleSection('flowChain')}
          icon={<Activity size={14} className="text-purple-400" />}
        >
          <div className="data-flow-chain">
            {flowChain.map((step, i) => (
              <div key={i} className="flow-chain-step">
                <div className={`flow-step-badge flow-step-${step.type.toLowerCase()}`}>
                  {step.type}
                </div>
                <div className="flow-step-file">{step.file}</div>
                {i < flowChain.length - 1 && <ArrowRight size={12} className="flow-arrow" />}
              </div>
            ))}
          </div>
        </DataFlowSection>
      )}

      {/* Transformations Section */}
      {transformations.length > 0 && (
        <DataFlowSection
          title="Transformations"
          expanded={expandedSections.has('transformations')}
          onToggle={() => toggleSection('transformations')}
          icon={<Activity size={14} className="text-cyan-400" />}
        >
          <div className="data-flow-transformations">
            {transformations.map((trans, i) => (
              <div key={i} className="transformation-item">
                <span className="transformation-from">{trans.from}</span>
                <ArrowRight size={12} className="transformation-arrow" />
                <span className="transformation-to">{trans.to}</span>
              </div>
            ))}
          </div>
        </DataFlowSection>
      )}

      {/* Cross-File Flow Section */}
      {crossFileFlow && crossFileFlow.length > 0 && (
        <DataFlowSection
          title="Cross-File Flow"
          expanded={expandedSections.has('crossFileFlow')}
          onToggle={() => toggleSection('crossFileFlow')}
          icon={<Activity size={14} className="text-yellow-400" />}
        >
          <div className="data-flow-cross-file">
            {crossFileFlow.map((flow, i) => (
              <div key={i} className="cross-file-flow">
                <div className="cross-file-source">{flow.sourceName}</div>
                <div className="cross-file-targets">
                  {flow.targetFiles.map((target, j) => (
                    <div key={j} className="cross-file-target">
                      <span className="target-file">{target.file}</span>
                      <span className="target-usage">{target.usage}</span>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </DataFlowSection>
      )}

      {/* Variable Usage Section */}
      {variableUsage && (
        <DataFlowSection
          title="Variable Usage"
          expanded={expandedSections.has('variableUsage')}
          onToggle={() => toggleSection('variableUsage')}
          icon={<Search size={14} className="text-pink-400" />}
        >
          <div className="data-flow-variable">
            <div className="variable-definition">
              <span className="variable-def-label">Definition:</span>
              <span className="variable-def-type">{variableUsage.definition.type}</span>
              <span className="variable-def-line">Line {variableUsage.definition.line}</span>
            </div>
            <div className="variable-reads">
              <span className="variable-label">Reads ({variableUsage.reads.length}):</span>
              {variableUsage.reads.slice(0, 5).map((read, i) => (
                <div key={i} className="variable-read">
                  <span className="variable-line">L{read.line}</span>
                  <span className="variable-context">{read.context}</span>
                </div>
              ))}
              {variableUsage.reads.length > 5 && (
                <div className="variable-more">+{variableUsage.reads.length - 5} more</div>
              )}
            </div>
            {variableUsage.writes.length > 0 && (
              <div className="variable-writes">
                <span className="variable-label">Writes ({variableUsage.writes.length}):</span>
                {variableUsage.writes.slice(0, 5).map((write, i) => (
                  <div key={i} className="variable-write">
                    <span className="variable-line">L{write.line}</span>
                    <span className="variable-context">{write.context}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </DataFlowSection>
      )}
    </div>
  );
}

interface DataFlowSectionProps {
  title: string;
  expanded: boolean;
  onToggle: () => void;
  icon: React.ReactNode;
  children: React.ReactNode;
}

function DataFlowSection({ title, expanded, onToggle, icon, children }: DataFlowSectionProps) {
  return (
    <div className="data-flow-section">
      <button
        className="data-flow-section-header"
        onClick={onToggle}
      >
        <div className="section-header-left">
          {icon}
          <span className="section-title">{title}</span>
        </div>
        {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
      </button>
      {expanded && <div className="data-flow-section-content">{children}</div>}
    </div>
  );
}
