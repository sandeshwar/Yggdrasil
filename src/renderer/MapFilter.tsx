import { useState } from 'react';
import type { Graph } from '../shared/platform';
import { Modal } from './ui';
import { filterMap, unfiltered, type Filter } from './map/filters';

export function MapFilter({
  graph,
  root,
  value,
  save,
  close,
}: {
  graph: Graph;
  root: string | null;
  value: Filter;
  save: (value: Filter) => void;
  close: () => void;
}) {
  const [draft, change] = useState(value);
  const languages = [...new Set(graph.nodes.map((n) => n.language))].sort();
  const filtered = filterMap(graph, root, draft);
  return (
    <Modal title="Filter current map" close={close}>
      <form
        className="dialog-body filters"
        onSubmit={(e) => {
          e.preventDefault();
          save(draft);
        }}
      >
        <label>
          Path contains
          <input
            value={draft.path}
            onChange={(e) => change({ ...draft, path: e.target.value })}
            maxLength={256}
            placeholder="File or folder name"
          />
        </label>
        <label>
          Language
          <select value={draft.language} onChange={(e) => change({ ...draft, language: e.target.value })}>
            <option value="">All languages</option>
            {languages.map((language) => (
              <option key={language}>{language}</option>
            ))}
          </select>
        </label>
        {root && (
          <label>
            Follow links from the focused file
            <select
              value={draft.direction}
              onChange={(e) => change({ ...draft, direction: e.target.value as Filter['direction'] })}
            >
              <option value="both">Both directions</option>
              <option value="out">Imports</option>
              <option value="in">Imported by</option>
            </select>
          </label>
        )}
        <p className="muted">
          {filtered.nodes.length} of {graph.nodes.length} nodes visible.{' '}
          {root ? 'The focused file stays visible. ' : ''}Filtering applies to the loaded map. Search the
          workspace to find other files.
        </p>
        <div className="spread">
          <button className="small" type="button" onClick={() => save(unfiltered)}>
            Clear filters
          </button>
          <button className="primary" type="submit">
            Apply filters
          </button>
        </div>
      </form>
    </Modal>
  );
}
