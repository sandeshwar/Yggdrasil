# GitHub pull requests and CI

Use **Review → GitHub** in the desktop app. Opening the tab makes no network requests. The remote repository is independent of the current workspace, so you can read a PR without checking out its branch.

1. Enter the repository name as `owner/repository`, for example `vuejs/core`. Public repositories usually work without a token.
2. Choose **Open**, **Closed** or **All**, then **List pull requests**. The list starts with the most recently updated PRs. Alternatively, enter a PR number and choose **Open PR**.
3. Open a PR and inspect **Changed files**. The heading shows both commit IDs, the direction of the change and line counts. Select a path for its GitHub patch. Expand **PR description** for the author's summary.
4. Open **CI checks** for check runs and commit statuses on the PR's head commit. Failures sort first within each page. Expand a job for its output summary. When GitHub supplies annotations, choose **Load annotations** to see reported paths, line ranges and messages.
5. **View annotated patch** highlights matching head lines in a GitHub patch on the loaded file page. An annotation can point outside a diff hunk. In that case, Yggdrasil shows the message and explains that the lines are missing from the patch.
6. **Open local file**, **Ask Auri about local code** and **Trace failure with Auri** require a local checkout at the loaded PR head. Yggdrasil checks the complete commit ID, maps repository-relative paths into the open workspace, verifies the indexed text against the committed blob and checks that the requested line exists. UTF-8 BOMs and CRLF line endings are normalized. Other files in the checkout can still differ. Refresh after a branch change or a local edit.
7. **Review patch with Auri** also checks that the local merge-base patch matches the selected file. Opening Auri sends nothing to a model. Select **Git diff** to preview the comparison, review the sharing scope and explicitly choose to send it. Hosted PR text, check messages and tokens stay out of that handoff.

Expand **Review signals** to prioritize files and open failing checks from the loaded pages. The panel combines [review rules](changes.md) for changed paths and line counts with removed JavaScript or TypeScript export and route lines, plus matching failure annotations you have already loaded. It makes no requests. Removed lines can indicate a rewrite or move. Partial file lists suppress the test-gap warning. Omitted or clipped patches reduce coverage. The remote summary never assumes that local importers describe this PR.

Use **Compare local commits** to open the [local review](review.md) for those two commit IDs. Both commits and their common ancestor must already exist in the current Git checkout. No branch changes, downloads of Git objects, workflow reruns, comments, approvals or merges occur.

## Reading CI results

- **Refresh checks** asks for the same commit again. **Reload PR** fetches the current head, base, changed files and checks. GitHub can update the PR between requests. Yggdrasil checks both tips again after loading a patch page and rejects that page if either moved.
- **Partial CI results** means another page exists, a previous page contains additional checks, or some data was unavailable. A permissions error for checks can leave commit statuses accessible. A blank list or an incomplete page gives no assurance that a merge is safe.
- This view combines the latest GitHub check runs with statuses reported for the head SHA to the base repository. A fork, merge queue or test merge can have checks elsewhere. Required checks, branch protection, full Actions logs and artifacts are outside this view. Test results may change while paging.
- Patches come from the GitHub API. Binary data, renames and large changes can lack a patch. GitHub may omit portions of large diffs. Yggdrasil displays up to 1,500 lines or 128,000 characters per patch and caps descriptions, annotations and job summaries. It treats output as untrusted text and never follows embedded links.

## Access and data handling

For private repositories or higher rate limits, use a token authorized only for the intended repositories. Request read access for pull requests, checks and commit statuses under your organization's GitHub policy. If an organization restricts token access, some data may be unavailable. Use **Repository settings** to change the credential.

The renderer holds a token in memory while this tab is active. A request passes it to the desktop process, which uses it only in the HTTPS Authorization header. Changing the repository or leaving the tab clears the token input. The selected PR, patches and loaded annotations can remain in memory when you follow a local link. **Clear session**, workspace refresh and workspace changes discard this review state. Use **Clear session** before sharing your screen or machine.

Only read-only requests to `https://api.github.com` are supported. The desktop client builds routes from validated identifiers, refuses redirects and does not reuse URLs returned in responses. The API receives repository coordinates, PR or check identifiers, commit IDs, request options and any token supplied. No local directory, source file, workspace ID or Auri conversation is uploaded to GitHub. GitHub Enterprise Server and custom API hosts are unsupported.

Listing one page costs one API request. Opening a PR normally costs five, refreshing checks costs two and opening an annotation page costs two. Pages contain up to 25 entries per API collection. Each collection stops at 120 pages. Individual responses are limited to 4 MiB. If the first patch page is too large, CI remains available for the selected commit. The desktop process allows one review action at a time with a 30-second deadline. **Cancel** stops pending work. Requests already received by GitHub can still count toward rate limits.

## Verification

Run `npm run test:run -- src/test/github.test.tsx` for deterministic transport and renderer checks. Fixtures cover authentication boundaries, cancellation, rate limits, large responses, changed revisions, partial CI, annotations and local navigation. An unauthenticated GitHub.com check loaded a page of 25 public PRs from `vuejs/core` and retrieved two changed files and three CI entries for PR #16868. Live results vary. Private repositories, SSO and organization-specific rules require separate validation.
