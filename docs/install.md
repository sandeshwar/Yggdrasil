# Install the command line and agent server

You need Node 24.12 or later. The package has no Electron and no desktop app.

It isn't published to npm yet, so build it once from a checkout:

```bash
npm ci
npm run pack:cli
npm install -g ./release/cli/yggdrasil-cli-0.2.0.tgz
```

## Connect a coding agent

Run this inside your project:

```bash
ygg init
```

It adds the server to `.mcp.json`, which Claude Code reads. Use `ygg init cursor` or `ygg init vscode` for the other editors. Other servers in the file stay as they are.

The agent can read file names, symbols, imports and local Git history. It can't read source text unless you run `ygg init --source`. Nothing leaves your computer.

## Use it yourself

Every command works on the current folder. Add `--root DIR` for another one.

```bash
ygg affected main
```

This lists what your branch and uncommitted edits change, the files that use it, the tests to run and any import that now points to a deleted file.

```bash
npx vitest run $(ygg affected main --format tests)
```

```bash
ygg affected main --format markdown | gh pr comment --body-file -
```

```bash
ygg impact src/cart.ts --symbol total
```

```bash
ygg help
```
