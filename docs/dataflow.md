# Trace a value through code

Choose **Flow → Data flow** in the browser or desktop app. The graph shows possible dependencies between JavaScript and TypeScript values, including JSX and TSX. Use the [call tree or recorded traces](knowledge.md) to investigate control flow or observed runtime behavior.

## Try the demo

1. Open `src/Counter.tsx` and switch to **Flow → Data flow**. In **Trace value**, choose the variable `count` in `Counter`. The selector includes the source line and column to distinguish repeated names.
2. Follow the arrows from `count` to the `value` parameter in `src/format.ts`. Inspect the text interpolation and return, then follow the result back to the `formatCount()` call. Increase **Range** to include more steps at either end.
3. Select a node for a source preview and its links in the current graph. Use left and right arrows on a node for the first incoming and outgoing links. Up and down move within a column. Each row below the preview includes the location of the specific use. Click that location to open the evidence.
4. **Focus value** retraces from the selected node within the same snapshot. For example, focusing a parameter shows other calls that can supply it. **Reset value** returns to the starting value. **Open source** goes to the selected declaration or expression. **Ask Auri** pins the location without initiating a model request.
5. **JSON** exports the current view with relative paths, labels, call-site metadata and one-based source coordinates. Review it before sharing. The preview text is excluded.

## Read the diagram

The initial focus is near the current line. Inputs generally appear to the left and uses to the right. A line between nodes can represent a variable initialization, argument, return, transformation, assignment, test or rendered value. Several branches can be possible in the same graph. A path does not establish that all these branches executed together.

- The TypeScript compiler resolves lexical references, methods, named and namespace imports, aliases and re-exports against the local index. Traversal pairs a call's arguments with its own return path. Selecting a shared function parameter directly starts a fresh trace across its possible callers.
- Known object fields and array positions help distinguish values through packing, reads and destructuring. For example, a trace of `subtotal` in `{ subtotal, tax }` can reach a read of `.subtotal` without also claiming a read of `.tax`. The same distinction applies to named JSX props and known rest argument positions. Computed keys, spreads and nested destructuring can lose precision. The analyzer does not track arbitrary mutation through aliases.
- Dashed links show inputs to unknown calls, including external libraries and unresolved methods. A walk stops at such a call by default. **Follow unknown calls** allows a possible connection from the inputs to the result. Treat it as a hypothesis. When an unknown call itself is the focus, its inputs and uses are both shown.
- Assignments and conditional paths are combined. The diagram cannot establish write order, active runtime types, framework lifecycle effects, callback dispatch, network traffic or database contents. Constructor effects, implicit accessors, metaprogramming and asynchronous behavior can be absent or incomplete.

## Scope and limits

The compiler runs in the local index worker against a virtual filesystem. It never executes project code or loads packages, compiler configuration or plugins from a checkout. Desktop reads check the index stamps. Refresh after external edits. Files with syntax errors may be skipped.

The worker searches both imports and dependents up to three file hops, examining at most 18 indexed files and 512 KiB of source. It caps declaration and expression work separately and produces up to 2,400 values and 5,000 links. A single diagram includes up to 60 values and 128 links, with a maximum range of 12 steps per direction. A partial result indicates a limit or unresolved syntax. To analyze a different neighborhood, open the relevant file and return to **Flow → Data flow**.

Run `npm run test:run -- src/test/dataflow.test.ts src/test/dataflow-ui.test.tsx` to check worker analysis and the interactive flow viewer.
