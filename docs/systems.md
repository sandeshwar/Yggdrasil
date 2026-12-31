# Service and database connections

Open **More → Architecture → Systems** on desktop or in a browser workspace. The scan runs against indexed source in the local worker. It does not run project code, open network connections, call a broker, connect to databases or download schemas.

The **Contracts** view starts with static relationships. Use [Repositories](linked.md) to search, browse and reopen a set of desktop checkouts. Use [Requests](requests.md) for recorded service interactions on desktop or in the browser.

## Follow the demo order

1. Select the HTTP route `GET /api/orders/:id`. The client in `src/orders.ts` uses a template parameter. Its arrow points to the handler in `services/orders.ts`.
2. Choose **Same file · Read** to follow the nearby SQL query. Choose **Reads** to inspect the `orders` table. Selecting `customer_id` shows the declaring line. Follow the reference to `customers` to inspect its key.
3. Return to the route and choose **Same file · Publisher**. Follow `order.viewed` to the consumer in `services/metrics.ts`.
4. Use the back arrow to revisit previous locations. **Open source** opens the current evidence line. **Ask Auri** pins that line for further investigation. No model request starts with that action.

Arrows show static candidates. Dashed connectors indicate nearby evidence from the same file. A handler might never execute a nearby query. To check a real execution, compare the locations with an [imported trace](knowledge.md).

## Find connections in a project

- **Connections by file** groups candidates by path pair and action across the full scan. Filter by either path or by an action such as `Reads`. Select a pair to inspect its first target. The back arrow opens the corresponding caller or reference.
- Narrow the location list using the category, connection status or text field. Search accepts paths, route labels, repository aliases, identifiers, field names and topic names. Links can lead outside the filtered list. **No match** means the scan found no direct link for that location. Dynamic URLs, ignored code and scan limits can leave valid contracts unmatched.
- **Multiple candidates** identifies alternative handlers or tables for a request, query or foreign key. Inspect every candidate before changing a contract. A publisher can have several consumers by design.
- To rescan part of the project, enter a workspace-relative folder such as `services/billing` and choose **Scan folder**. Leave the folder empty to include the entire workspace. Refresh the index after changes on disk.
- On desktop, **Link repository** adds a checkout to the same set used by [Auri diagnosis](linked.md) and includes linked sources in the scan. A scanned folder applies to each checkout. Use **Cross-repository** to find links between repositories. The current checkout is `r0`. Other checkouts have distinct aliases even when relative paths coincide. Their previews are read-only. Clear **Include linked repositories** to restrict the scan to the active checkout. Unlinking also removes the checkout from Auri.
- **JSON** exports the full scan, including relative paths, repository aliases, locations, extracted names and candidate links. It omits source previews, query string values, HTTP origins, SQL bodies and message payloads. Paths, endpoint segments and schema names may themselves be sensitive. Review the file before sharing it.

## Reading the evidence

| Contract | What the scanner uses | Limits |
| --- | --- | --- |
| HTTP | Literal `fetch`, Axios and requests-style calls, recognizable Express and Fastify routes, Python decorators, simple Flask blueprint and FastAPI router prefixes, Spring verb mappings and explicit method patterns in Go `HandleFunc` | Matching uses method and path shape. Named parameters match one segment. Hosts, query strings and fragments are discarded. Proxies, deployment configuration, runtime options, framework mounting and URL rewrites can change the result. |
| Database | SQL `CREATE TABLE` declarations, column types, primary keys, inline and table foreign keys, query reads and writes, Prisma models and common client operations, literal SQLAlchemy table names | Names are compared without case sensitivity. Unqualified table names can match multiple schemas. No migration ordering, full SQL dialect parser, live schema inspection or general ORM inference. |
| Messages | Literal topic names in recognizable publish, subscribe, queue send and consume calls | Matching uses exact topic names. Broker identity, exchanges, bindings, wildcards and delivery guarantees are unknown. |

The scanner recognizes common literal forms in JavaScript, TypeScript, Vue, Svelte, Python, Go, Java, Kotlin, C#, Ruby, PHP, Rust, SQL and Prisma files. This is a lexical scan. Framework wrappers, generated clients, dynamically assembled identifiers, comments inside unusual quoting syntax and unrelated APIs with matching names can cause omissions or false positives.

## Bounds and checks

Each checkout scan examines up to 120,000 indexed paths, 4,000 eligible files and 12 million source characters. Files above 524,288 characters are skipped. A six-second budget is checked between files. Each tokenization pass is bounded to 48,000 tokens. Tables retain up to 128 fields and 64 foreign keys. The result holds up to 4,000 locations, 20,000 fields and references, and 12,000 links. Candidate comparisons stop at 160,000. Multiple checkouts share the location and field budgets equally. The UI flags skipped files, scan limits and some malformed inputs. Narrow the folder if more detail is needed.

Run `npm run test:run -- src/test/systems.test.ts src/test/systems-ui.test.tsx` for extraction, linking, bounds, filtering, schema navigation and checkout isolation. A local scan of `examples/tutorial` in Flask 3.1.0 found 47 locations and 34 candidate links across 11 eligible tracked files. It distinguished GET and POST on `/auth/register` and resolved the adjacent Python SQL literals for `post` and `user`. The count includes test callers and can differ when the set of indexed files changes.
