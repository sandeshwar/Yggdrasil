# Exploring dependencies

Open a workspace, select **Map** and choose a file from the explorer. In the demo, open `src/App.tsx`, select `LoginForm.tsx` on the map and inspect its imports. Double-click `LoginForm.tsx` to center the next investigation on that file. Use **Back** to return.

Every arrow points from a file that imports something to the file it imports. The map highlights outgoing imports in vermilion and incoming dependencies in blue. Hover a node to preview its connections without changing the inspector. Neutral links show other resolved imports within the current result. Arrow direction is authoritative, even when neighboring nodes share a column.

## Choosing the scope

| Scope | What it includes |
| --- | --- |
| 1–4 hops | Explore both incoming and outgoing dependencies from the focused file, one level at a time. |
| Workspace | Start from highly connected files and their neighbors. Smaller projects can also show disconnected files. |
| Group by folder | Merge the current result by each file's immediate parent. A folder count describes that result only. Files in the workspace root form a group called Project root. |
| Architecture | Start at the workspace root and summarize each immediate child from the full index. Folders count indexed files across their subtrees. Double-click a folder to descend, then use Parent folder to go up. |

Folder views combine multiple links in the same direction between the same two groups. Thicker edges represent higher weights. Internal links disappear at that level. For example, `web/src/index.ts → web/src/view.ts` becomes internal when grouped under `web/src`. Navigate into that folder or focus either file to inspect the link.

## Working with the canvas

| Action | Pointer | Keyboard with a node focused |
| --- | --- | --- |
| Inspect a node | Click | Space |
| Focus a file or enter a folder | Double-click | Enter |
| Move between nodes | Hover | Arrow keys cycle through paths |
| Move the 2D canvas | Drag the background | Shift + arrows |
| Orbit the 3D camera | Drag the background | Shift + arrows |
| Pan in 3D | Shift + drag or middle-button drag | Use Center selection to reframe a chosen node |
| Adjust a node position | Drag the node | — |
| Zoom | Wheel at the pointer, or use − and + | − and + |
| Fit the graph | Fit graph | 0 |

**Find on map** searches the paths already in view, including hidden 3D labels. Click the magnifier beside the layout switch or press Cmd/Ctrl + F while a map control or node has focus. Type part of a path, use the up and down arrows, then press Enter to center and inspect a match. Escape dismisses the list. Searching keeps the surrounding nodes, connections and manual positions intact. Use workspace search to find files outside this map.

Names that repeat show distinguishing parent folders. For example, `packages/api/src/index.ts` and `packages/web/src/index.ts` show `api` and `web`. In folder views, a number below a folder icon is its file count. Hover or focus a node to see its full path and its connections in this view.

Tab enters the map at the selection or first path. Tab again to reach the view controls. Click the zoom percentage to return to 100%. **Fit graph** reframes the current positions. **Reset map** also discards manual node placement. Changes to the mode, layout or graph scope start a fresh layout. Moving a node only changes the view.

**Layers** uses dependency order and puts one-hop neighborhoods around their hub. On narrow screens, a file with only imports or only dependents sits beside a single stack of neighbors. Large graphs fold across columns to keep labels readable. **Cluster** draws connected files together. Click the current layout button to switch. **3D** uses perspective projection and an orbit camera with a reference grid. Each block rotates with the scene, with solid colors distinguishing its faces. The floor and depth convey spatial relationships in the layout. Distance has no execution-time meaning. When labels collide, hover a node or use arrow keys to reveal its name.

The download icon in the canvas controls saves the full current layout to SVG, including nodes outside the visible area. For 3D it captures the current camera angle as a flat projection. The main **Export** menu offers JSON, Mermaid and PlantUML. Review paths in exported diagrams before sharing them.

## Reading results on large projects

The desktop and browser maps request at most **80 nodes and 320 directed links** at a time. A **Partial** prefix in the count indicates a limited result. The label counts refer to the returned view. A filtered or grouped result can contain fewer nodes even when the original query hit the limit. Use Architecture, narrow the radius or double-click a file to investigate further.

Maps show static project-local relationships detected by the enabled language analyzers. Unresolved or external imports have no local target to draw. Runtime loading, build-generated code and framework conventions can make dependency paths incomplete. Check the source and the inspector before ruling out a relationship. Refresh after changes to indexed files.

## Filter or trace a selection

Use the filter icon next to the scope selector to narrow the visible nodes by path and language. In a focused neighborhood, choose **Imports** to follow outgoing links or **Imported by** to follow incoming links. The root stays visible. Filtering never fetches hidden nodes beyond the current graph budget. **Clear filters** restores the loaded graph.

**Impact → Choose destination** searches for a directed route in the index, even beyond the loaded neighborhood. Choose **Show path on map** to hide unrelated links and inspect the chain in 2D or 3D. The map displays up to the first 80 files on the path. The complete returned chain is available in the Impact view. To work in reverse, select **Trace** beside an affected file. Back and forward actions retain the map scope.

A truncated scan may miss paths. An import chain shows possible static dependencies. It cannot establish runtime execution order.
