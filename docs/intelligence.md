# Search by meaning and investigate with Auri

## Find a feature from a description

Press **⌘ K** on macOS or **Ctrl K** elsewhere and type a name, some text or a description. Try `format the counter` in the demo. One search looks in four places:

- **Files** matches paths. Add a line number, as in `src/format.ts:3`, to open that line.
- **Definitions** matches names. A name typed in full comes first.
- **Text** matches source contents, including comments and strings, from three characters.
- **Meaning** finds the closest code for a description.

Each group shows its first five results. Choose **Show all** beside its name for the rest. A group that is alone shows everything. **Ctrl Shift F** or **⌘ Shift F** opens the same search with **Text** on top. Paste a stack trace to list its frames.

Select a result to open Source. Under **Meaning**, use the Auri action to pin a result for further investigation. Add a directory prefix such as `in:src format count` or `in:"server code" session expiry` to limit the search to that subtree. Paths are relative to the workspace root.

**Meaning** combines two rankings:

- **Words** counts how many of your words appear in a file's path, definitions and text. Rare words count more than common ones, and related forms such as `resolve` and `resolved` match. Parts of longer words do not: `sign` does not match `signature`.
- **Closeness in meaning** compares your question with short passages of each file. A passage holds the path, the names of definitions, their comments and the start of their code.

Tests and documentation rank lower unless you ask for them. A name written as in code, such as `refreshSessionToken`, puts its definition first. A bundled, quantized Model2Vec model from `mini-semantic-search` runs offline. Browser mode loads the model from the app's own assets. No project files or questions leave the machine for this search.

**Hybrid** marks a result that contains some of your words and **Meaning** one that does not. A result opens at the best matching definition, or at the line where your words come together. These are leads. The closest code is listed even when nothing fits well. Check the actual code, especially for short identifiers, non-English names or projects with generated code.

The first search in a large repository reads files for about 1.5 seconds and then answers with what it has. The files that best match your words are read first. **Limited sample** means some files were not compared by meaning yet. Search again to continue. The desktop app and the command line keep the vectors in the local index, so later searches read only changed files. Browser mode keeps them until the next refresh. An index holds up to 300,000 passages, with at most 300 per file.

## Follow the evidence

1. Choose **Auri → Investigate with Auri**. Enter a question such as `Where is the counter formatted?`. If you already have a starting line, pin it in Source and enable **Start at pinned line**.
2. Choose **Run investigation**. This pass runs locally in both apps. Auri combines semantic retrieval with identifiers, imports, text and any enabled repository memory. It follows likely callers and dependencies, looks for tests, and flags cycles and repeated blocks.
3. Expand the reason under an excerpt to read its numbered lines. Use a path to open Source. **Steps and limits** lists searches, skipped evidence and budget warnings. **Save report** exports a text summary that can include model output and repository details. Review it before sharing.
4. **Stop** ends the investigation. A local query already in progress can finish in the worker. Editing the question or changing the starting options clears the old evidence. Run the new question before sharing anything.

A local pass visits at most twelve candidates, expands three graph roots and collects at most eight files, with up to 21 lines and 4,000 characters per excerpt. Missing tests in this sample do not establish a coverage gap. Calls are inferred statically. No repository code runs during an investigation.

## Remember a decision

On desktop, save a title and note at the pinned line, or use **Draft memory** to prepare a summary linked to the collected evidence. A handwritten draft captures the pinned line when you first type. If the index changes, review the current line and choose **Use pinned line instead** to rebind the draft before **Save memory**. A draft can contain a model answer. Each checkout holds up to 80 notes with titles of 140 characters, bodies of 8,000 characters and up to twelve source links per note. Search by title, note or path. To remove one, choose **Delete memory → Confirm delete**.

**Use repository memory** lets Auri rank related titles and the first 800 characters of each note locally. Up to four related notes can appear. Only current links seed the investigation. **Recheck sources** marks changed or missing files as of the last index refresh. Refresh after editing files. A saved line can become obsolete. **Investigate using title as question** copies the title into a new local investigation.

Saved notes live in the checkout's SQLite index in the desktop profile. Protect that profile as you would the source. Notes survive an ordinary refresh and restart. Deleting the index can remove them. Keep important decisions in your team's durable documentation too. Avoid saving credentials, private customer data or secrets.

## Optional model review

On desktop, select specific excerpts and [configure a trusted model](auri.md). Open **Review sharing scope** to inspect the question, provider, instructions, file catalog and approved source. Only **Investigate with model** starts the model investigation.

The first request contains the question, all selected relative paths and line ranges, and the first selected excerpt. The model can request up to two new approved indices per round. Subsequent requests repeat previous evidence. The limit is three requests in 90 seconds. Stop cancels pending work. Data already received by the provider remains subject to its policies. Saved notes are excluded from the payload. A title reused as the question is sent like any other question.

The desktop process rechecks the selected lines before each request and again before accepting an answer. The model cannot choose new paths, run tools or write files. **Evidence requests** lists which files were sent per round. Clickable findings are restricted to locations within transmitted excerpts. This validation cannot establish that a claim is true. Check the cited code and reproduce the problem.

**Continue in diagnosis** transfers the selected excerpts as read-only context and the question as the problem description. Sending a diagnosis, proposing an edit and [verifying changes](verification.md) are separate actions.

## Reproduce the checks

- `npm run test:run -- src/test/intelligence.test.ts` checks the real local embedding model, search adapters, persistent notes, stale links, cancellation, citation filtering and invalid evidence requests.
- `npm run test:intelligence` builds and runs Electron against a temporary checkout, a loopback model fixture and simulated GitHub responses. It requires a graphical session. No credentials are required.
- `npm run benchmark:search` measures accuracy with questions from `scripts/search-questions.json`. Pass a copy of the Python 3.12 standard library, as in `npm run benchmark:search -- /path/to/lib/python3.12`, to include a second code base. The **tuned** questions were used to choose the ranking. The **held-out** ones were written before the ranking changed and were not used to choose it. Report both, and add new questions to the held-out set.
- `npm run benchmark:semantic` builds the desktop code and times vector indexing and one query over 100,000 generated paths with two declarations each. Names repeat after normalization, so this workload benefits from vector reuse. The timings exclude disk access, parsing, SQLite, model load and drawing. Reported memory is whole-process resident memory. This benchmark measures throughput. Real checkout latency and relevance need separate measurements.

Files with a right answer among the first results, on this repository's `src` folder and the Python standard library together:

| Questions | Method | First | Top 5 | Top 10 |
| --- | --- | ---: | ---: | ---: |
| Tuned (66) | Words only | 31 | 43 | 50 |
| Tuned (66) | Words and meaning | 38 | 49 | 56 |
| Held-out (56) | Words only | 26 | 35 | 40 |
| Held-out (56) | Words and meaning | 31 | 40 | 42 |

Questions that share no words with the code remain hard. Of the 28 held-out questions of that kind, 14 have an answer in the top five.

See [local profile protection](profile.md) for saved note encryption, fallback behavior and backup considerations.
