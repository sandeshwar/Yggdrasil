import { Client, type Connection } from './client.js';
import type { BoardRequest, BoardSnapshot } from '../../shared/board.js';
import type { HubRequest } from '../../shared/hub.js';

type Connect = () => Promise<Connection | undefined>;

// Credentials live in the main process, independently scoped to a catalog
// search or a single review board. Explicit confirmation precedes network IO.
export class TeamConnections {
  private catalog?: Client;
  private board?: Client;
  private search?: AbortController;
  private epoch = 0;
  close() {
    ++this.epoch;
    this.catalog?.close();
    this.catalog = undefined;
    this.board?.close();
    this.board = undefined;
    this.search?.abort();
  }
  async request(req: HubRequest, choose: Connect) {
    const epoch = this.epoch;
    this.search?.abort();
    const latest = (this.search = new AbortController());
    if (req.kind === 'disconnect') {
      this.catalog?.close();
      this.catalog = undefined;
      return null;
    }
    if (req.kind === 'connect') {
      const config = await choose();
      if (!config || epoch !== this.epoch || latest.signal.aborted) return null;
      const candidate = new Client(config);
      const result = await candidate.search('', '', latest.signal);
      if (latest.signal.aborted || epoch !== this.epoch) return null;
      this.catalog?.close();
      this.catalog = candidate;
      return result;
    }
    if (req.kind !== 'search' || !this.catalog) throw new Error('Connect to team search first.');
    const result = await this.catalog.search(req.term, req.project, latest.signal);
    if (latest.signal.aborted || epoch !== this.epoch) return null;
    return result;
  }
  async review(
    req: BoardRequest,
    choose: Connect,
    current: () => void,
    version: (path: string) => Promise<string>,
    local: () => Promise<BoardSnapshot>,
    leaveFolder: () => void,
  ): Promise<BoardSnapshot> {
    if (req.kind === 'leave') {
      this.board?.close();
      this.board = undefined;
      return local();
    }
    if (req.kind === 'service') {
      if (this.board) throw new Error('Disconnect first.');
      const config = await choose();
      current();
      if (!config) return { events: [] };
      const candidate = new Client(config);
      const next = await candidate.board();
      current();
      if (this.board) throw new Error('Board already connected.');
      leaveFolder();
      this.board = candidate;
      return next;
    }
    const client = this.board;
    if (!client) return local();
    if (req.kind !== 'read' && req.kind !== 'publish') throw new Error('Disconnect first.');
    if (req.kind === 'publish' && (await version(req.change.path)) !== req.change.version)
      throw new Error('Source changed. Refresh the index before sharing this review.');
    current();
    const next = await client.board(req.kind === 'publish' ? req : undefined);
    current();
    if (this.board !== client) throw new Error('The board changed.');
    return next;
  }
}
