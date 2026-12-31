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

## Map lenses

Open **Lenses** next to the magnifier. Choose a measure to recolor the current map without losing a manual layout, zoom or selection. In both 2D and 3D, select a result to center the node and inspect it. Press Escape to dismiss the panel. Open it again and choose **Language** to return to the usual file and folder colors.

| Lens | Reading the numbers | What to check |
| --- | --- | --- |
| Coupling | The badge counts distinct neighbors connected in either direction. Mutual imports count once. Repeated imports and group weights do not increase this count. | Start at the top of the list to inspect highly connected files. Check the outgoing and incoming links before deciding what to change. |
| Cycles | The same ID (such as C1) marks nodes that can reach each other through directed imports. Larger groups appear first. A self link forms its own group when the node has no other mutually reachable neighbor. | A group can contain several cycles. A folder-level cycle can involve unrelated files, so check the links at file level. |
| Test links | **T** marks a likely test based on the naming rules used in Impact. A number gives the fewest import hops from any visible test candidate. A dash means no path was found here. | Open `src/format.ts` in the demo to inspect a test link. This lens skips folders and cannot prove which code tests exercise. |

Lenses reflect the currently displayed nodes and links, including any filters and map limits. A zero count or missing path can change when you expand the scope. The active lens carries across layout and 2D/3D switches. Small 3D blocks may hide the number. Hover or focus a block to read its value, or use the results list. SVG export includes the active measure and node descriptions.

## Working with the canvas

| Action | Pointer | Keyboard with a node focused |
| --- | --- | --- |
| Inspect a node | Click | Space |
| Focus a file or enter a folder | Double-click | Enter |
| Move between nodes | Hover | Arrow keys cycle through paths |
| Move the 2D canvas | Drag the background | Shift + arrows |
| Orbit the 3D camera | Drag the background | Shift + arrows |
| Pan in 3D | Shift + drag or middle-button drag | Use Center selection to reframe a chosen node |
| Adjust a node position | Drag the node | No keyboard shortcut |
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

**Impact** lists every file that may depend on the selected one. In JavaScript, TypeScript and Python, pick a declaration under **Changing** to list only its users. A warning appears if a local import that matches no file might point here.

**Impact → Choose destination** searches for a directed route in the index, even beyond the loaded neighborhood. Choose **Show path on map** to hide unrelated links and inspect the chain in 2D or 3D. The map displays up to the first 80 files on the path. The complete returned chain is available in the Impact view. To work in reverse, select **Trace** beside an affected file. Back and forward actions retain the map scope.

A truncated scan may miss paths. An import chain shows possible static dependencies. It cannot establish runtime execution order.

## Semantic zoom

Choose **More → Zoom** to walk the workspace from its root down to individual definitions. The treemap, city and matrix use the same immediate child groups as **Architecture**. Their counts cover indexed files and resolved imports. They exclude unindexed paths and inferred runtime calls.

- **Treemap** uses an area weight of `1 + log₂(file count)` per item. Log scaling leaves room to select small items alongside large folders. Files have a weight of one.
- **City** projects the same groups as buildings. Each building has a short base. Additional height follows `log₂(1 + incoming imports + outgoing imports)` relative to the busiest visible item. Drag to orbit, use Shift and arrows with a building focused or reset the camera with the circular arrow. Overlapping labels can be hidden.
- **Matrix** counts imports from each row to each numbered column. The column numbers correspond to the row numbers. Hover a populated cell for both names. Darker fills indicate larger counts within this view. Internal imports are omitted. An empty cell may also represent missing or truncated data.

The **Partial** flag has the same limits as the regular map. Group sizes include files in nested folders. Incoming and outgoing counts sum import occurrences between groups shown at this level. The number of links counts distinct directed pairs. The same file can contribute several import occurrences.

Click a tile, building or row name to enter it. You can also choose an item in the bottom selector and use **Explore**, including items hidden behind other buildings. Scroll up over a tile or building to zoom in. Scroll down to back out. A single trackpad gesture changes one level. The matrix, source pane and long symbol lists keep their usual scrolling. Use the breadcrumb path or the up button to move to a parent.

With the map focused, press an arrow key to reach a child. Further arrows cycle through the children. Enter or + opens the selection. Use − or Backspace to go up a level. The main Back and Forward buttons revisit semantic levels.

The top-right file shortcut jumps from the hierarchy to the workbench's selected file. The file overview lists indexed definitions and shows a source preview when space permits. Choose a symbol to focus its code. **Follow calls** opens the flow explorer at that line. **Open source** switches to the regular source view. Partial details may omit definitions. Files without recognized symbols remain readable.
