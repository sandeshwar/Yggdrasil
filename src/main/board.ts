import type { Team } from './team.js';
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { link, lstat, mkdir, open, realpath, unlink } from 'node:fs/promises';
import { basename, isAbsolute, join, relative, sep } from 'node:path';
import {
  boardLimit,
  validNote,
  type BoardEvent,
  type BoardRequest,
  type BoardSnapshot,
} from '../shared/board.js';

const invalid = 'Cannot read this board. Check the shared folder and its review records.';
const conflict = 'The board changed. Review the latest activity before posting.';
const overlap = (parent: string, child: string) => {
  const name = relative(parent, child);
  return !isAbsolute(name) && name !== '..' && !name.startsWith('..' + sep);
};
const recordName = (n: number) => 'review-' + String(n).padStart(5, '0') + '.json';
const maxBytes = 16384;
type Room = {
  team?: Team;
  id: string;
  dir: string;
  name: string;
  inode: number;
  device: number;
  events: BoardEvent[];
};
type Change = Extract<BoardRequest, { kind: 'publish' }>;
type Current = () => void;

async function checkFolder(room: Room) {
  const info = await lstat(room.dir);
  if (
    !info.isDirectory() ||
    info.dev !== room.device ||
    info.ino !== room.inode ||
    (await realpath(room.dir)) !== room.dir
  )
    throw new Error(invalid);
}
async function readEvent(
  file: string,
  sequence: number,
  team?: Team,
  previous?: string,
): Promise<BoardEvent | undefined> {
  const expected = await lstat(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw new Error(invalid);
  });
  if (!expected) return;
  if (!expected.isFile() || expected.size > maxBytes) throw new Error(invalid);
  const fd = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const stat = await fd.stat();
    if (
      !stat.isFile() ||
      stat.dev !== expected.dev ||
      stat.ino !== expected.ino ||
      stat.size !== expected.size
    )
      throw new Error(invalid);
    const buffer = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < stat.size) {
      const read = await fd.read(buffer, offset, stat.size - offset, offset);
      if (!read.bytesRead) throw new Error(invalid);
      offset += read.bytesRead;
    }
    const raw = JSON.parse(buffer.toString('utf8')) as BoardEvent;
    if (
      !validNote(raw) ||
      raw.sequence !== sequence ||
      !Number.isSafeInteger(raw.at) ||
      raw.at < 1 ||
      raw.at > 8640000000000000
    )
      throw new Error(invalid);
    const { path, version, author, assignee, state, note, at } = raw;
    const event = {
      path,
      version,
      author,
      assignee,
      state,
      note,
      at,
      sequence,
      ...(raw.line ? { line: raw.line } : {}),
    };
    if (team) return { ...event, proof: team.verify(event, raw.proof, previous) };
    if (raw.proof !== undefined) throw new Error(invalid);
    return event;
  } finally {
    await fd.close();
  }
}

// This is an append-only collaboration channel, not an approval system.
// Only an explicit native folder selection gives access. Never interpret
// paths found in a shared record as local filesystem capabilities.
export class ReviewBoard {
  private room?: Room;
  private pending = false;
  private generation = 0;
  close() {
    this.room = undefined;
    this.generation++;
  }
  private async sync(room: Room) {
    try {
      room.team?.current();
      await checkFolder(room);
      while (room.events.length < boardLimit) {
        const seq = room.events.length + 1;
        const next = await readEvent(
          join(room.dir, recordName(seq)),
          seq,
          room.team,
          room.events[room.events.length - 1]?.proof,
        );
        if (!next) break;
        room.events.push(next);
      }
    } catch {
      throw new Error(invalid);
    }
  }
  private snapshot(): BoardSnapshot {
    const room = this.room;
    return room
      ? { name: room.name, room: room.id, team: room.team?.access, events: room.events.slice() }
      : { events: [] };
  }
  async request(
    req: BoardRequest,
    ops: {
      team?: () => Promise<Team | undefined>;
      choose: () => Promise<string | undefined>;
      protectedRoots: () => string[];
      current: Current;
      version: (path: string) => Promise<string>;
    },
  ): Promise<BoardSnapshot> {
    if (req.kind === 'leave') {
      this.close();
      return this.snapshot();
    }
    if (this.pending) {
      if (req.kind === 'read') return this.snapshot();
      throw new Error('Another board operation is in progress.');
    }
    const generation = this.generation;
    const current = () => {
      ops.current();
      if (generation !== this.generation) throw new Error('Review board closed.');
    };
    this.pending = true;
    try {
      if (req.kind === 'connect' || req.kind === 'managed') {
        const team = req.kind === 'managed' ? await ops.team?.() : undefined;
        current();
        if (req.kind === 'managed' && !team) return this.snapshot();
        const folder = await ops.choose();
        current();
        if (!folder) return this.snapshot();
        const base = await realpath(folder);
        const parent = join(base, 'Yggdrasil reviews');
        const dir = team ? join(parent, team.access.project) : parent;
        const protectedRoots = await Promise.all(ops.protectedRoots().map((root) => realpath(root)));
        if (protectedRoots.some((root) => overlap(root, dir) || overlap(dir, root)))
          throw new Error('Choose a shared folder outside all checkouts and the application profile.');
        current();
        if (team) {
          await mkdir(parent, { mode: 0o770 }).catch((e: NodeJS.ErrnoException) => {
            if (e.code !== 'EEXIST') throw new Error(invalid);
          });
          if (!(await lstat(parent)).isDirectory() || (await realpath(parent)) !== parent)
            throw new Error(invalid);
          current();
        }
        await mkdir(dir, { mode: 0o770 }).catch((e: NodeJS.ErrnoException) => {
          if (e.code !== 'EEXIST') throw new Error(invalid);
        });
        const stat = await lstat(dir);
        const candidate = {
          team,
          id: randomUUID(),
          dir,
          name: basename(base),
          inode: stat.ino,
          device: stat.dev,
          events: [],
        };
        await this.sync(candidate);
        current();
        this.room = candidate;
      } else if (req.kind === 'read') {
        if (this.room) await this.sync(this.room);
      } else if (req.kind === 'publish') {
        const room = this.room;
        if (!room || room.id !== req.room || !validNote(req.change) || !Number.isSafeInteger(req.previous))
          throw new Error('Invalid review. Check the name, path, reviewer and note.');
        await this.sync(room);
        current();
        const roots = await Promise.all(ops.protectedRoots().map((root) => realpath(root)));
        if (roots.some((root) => overlap(root, room.dir) || overlap(room.dir, root)))
          throw new Error('Disconnect the board from your linked checkouts before posting.');
        await this.append(room, req, current, ops.version);
      } else throw new Error('Unknown review board request.');
      current();
      return this.snapshot();
    } finally {
      this.pending = false;
    }
  }
  private async append(
    room: Room,
    req: Change,
    current: Current,
    getVersion: (path: string) => Promise<string>,
  ) {
    const { path, version, author, assignee, state, note } = req.change;
    const previous = room.events
      .slice()
      .reverse()
      .find((e) => e.path === path);
    if ((previous?.sequence ?? 0) !== req.previous) throw new Error(conflict);
    if ((!previous || previous.version !== version) && state !== 'Requested')
      throw new Error('Request a new review for this version first.');
    if (room.events.length >= boardLimit) throw new Error('Board full. Choose a new folder to continue.');
    if ((await getVersion(path)) !== version)
      throw new Error('Source changed. Refresh the index and review the latest file.');
    const sequence = room.events.length + 1;
    const event: BoardEvent = {
      path,
      version,
      author,
      assignee,
      state,
      note,
      sequence,
      at: Date.now(),
      ...(req.change.line ? { line: req.change.line } : {}),
    };
    if (room.team) event.proof = room.team.seal(event, room.events[room.events.length - 1]?.proof);
    const body = JSON.stringify(event);
    if (Buffer.byteLength(body) > maxBytes) throw new Error('Review is too long. Shorten the note.');
    const temporary = join(room.dir, '.pending-' + randomUUID());
    await checkFolder(room);
    current();
    const fd = await open(temporary, 'wx', 0o660);
    try {
      try {
        await fd.writeFile(body);
        await fd.sync();
      } finally {
        await fd.close();
      }
      await checkFolder(room);
      current();
      room.team?.current();
      // A hard link atomically publishes a complete file without replacing a
      // concurrent writer. Refuse shares lacking create-if-absent semantics.
      await link(temporary, join(room.dir, recordName(sequence))).catch((error: NodeJS.ErrnoException) => {
        throw new Error(
          error.code === 'EEXIST' ? conflict : 'This folder must support hard links and allow new records.',
        );
      });
      room.events.push(event);
    } finally {
      await unlink(temporary).catch(() => {});
    }
  }
}
