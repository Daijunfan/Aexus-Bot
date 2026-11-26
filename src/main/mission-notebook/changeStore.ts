import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { atomicWrite } from './storage';

type Entry = { id: string };
export type ChangeIndexEntry = {
  id: string;
  hash: string;
  at?: number;
  method?: string;
  client?: string;
  pageIds?: string[];
  undoneAt?: number;
};
type Index = { format: 'mininotion.history/v2'; entries: ChangeIndexEntry[] };
const hashOf = (body: string) => createHash('sha256').update(body).digest('hex');
/** Segmented undo history: updating one edit does not rewrite every prior patch.
 * The old changes.json remains an untouched compatibility backup. */
export class ChangeStore<T extends Entry> {
  private index: string;
  private objects: string;
  private refs = new Map<string, string>();
  private cache = new Map<string, T>();
  private saves = 0;
  constructor(
    private directory: string,
    private validate?: (entries: T[]) => void,
    private validateEntry?: (entry: T) => void,
    private describe?: (entry: T) => Omit<ChangeIndexEntry, 'id' | 'hash'>,
  ) {
    this.index = path.join(directory, 'changes-index.json');
    this.objects = path.join(directory, 'cache', 'changes');
  }
  loadIndex(): ChangeIndexEntry[] {
    if (!fs.existsSync(this.index)) {
      const legacy = path.join(this.directory, 'changes.json');
      const entries = fs.existsSync(legacy) ? JSON.parse(fs.readFileSync(legacy, 'utf8')) : [];
      if (!Array.isArray(entries)) throw new Error('操作历史格式无效');
      this.validate?.(entries);
      if (entries.length) return this.save(entries);
      this.refs.clear();
      return [];
    }
    const value = JSON.parse(fs.readFileSync(this.index, 'utf8')) as Index;
    if (value.format !== 'mininotion.history/v2' || !Array.isArray(value.entries)) throw new Error('操作历史索引无效');
    const nextRefs = new Map<string, string>();
    for (const ref of value.entries) {
      if (!ref || typeof ref.id !== 'string' || !ref.id || nextRefs.has(ref.id)) {
        throw new Error('操作历史索引无效');
      }
      if (!/^[a-f0-9]{64}$/.test(ref.hash)) throw new Error('操作历史对象标识无效');
      nextRefs.set(ref.id, ref.hash);
    }
    this.refs = nextRefs;
    return value.entries;
  }
  getEntry(ref: ChangeIndexEntry): T {
    const cached = this.cache.get(ref.hash);
    if (cached && cached.id === ref.id) return cached;
    if (!/^[a-f0-9]{64}$/.test(ref.hash)) throw new Error('操作历史对象标识无效');
    const body = fs.readFileSync(path.join(this.objects, ref.hash + '.json'), 'utf8');
    if (hashOf(body) !== ref.hash) throw new Error('操作历史校验失败');
    const entry = JSON.parse(body) as T;
    if (entry.id !== ref.id) throw new Error('操作历史身份不一致');
    this.validateEntry?.(entry);
    this.cache.set(ref.hash, entry);
    return entry;
  }
  load(): T[] {
    return this.loadIndex().map((ref) => this.getEntry(ref));
  }
  save(entries: T[], changed?: Set<string>): ChangeIndexEntry[] {
    return this.saveLazy(
      entries.map((entry) => ({ ref: { id: entry.id, hash: this.refs.get(entry.id) || '' }, entry })),
      changed,
    );
  }
  saveLazy(items: Array<{ ref: ChangeIndexEntry; entry?: T }>, changed?: Set<string>): ChangeIndexEntry[] {
    fs.mkdirSync(this.objects, { recursive: true });
    const refs = new Map<string, string>();
    const nextEntries = items.map(({ ref, entry }) => {
      if (changed && !changed.has(ref.id) && this.refs.has(ref.id)) {
        const hash = this.refs.get(ref.id)!;
        refs.set(ref.id, hash);
        return { ...ref, hash };
      }
      const target = entry ?? this.getEntry(ref);
      const body = JSON.stringify(target);
      const hash = hashOf(body);
      const file = path.join(this.objects, hash + '.json');
      if (!fs.existsSync(file)) atomicWrite(file, body, false);
      else if (hashOf(fs.readFileSync(file, 'utf8')) !== hash) throw new Error('操作历史对象损坏');
      this.cache.set(hash, target);
      refs.set(target.id, hash);
      return {
        id: target.id,
        hash,
        ...(this.describe ? this.describe(target) : {}),
      };
    });
    if (fs.existsSync(this.index)) {
      try {
        fs.copyFileSync(this.index, this.index + '.previous');
      } catch {
        atomicWrite(this.index + '.previous', fs.readFileSync(this.index, 'utf8'), false);
      }
    }
    atomicWrite(this.index, { format: 'mininotion.history/v2', entries: nextEntries }, 'background');
    this.refs = refs;
    if (this.cache.size > 300) {
      const keep = new Set(refs.values());
      for (const hash of this.cache.keys()) {
        if (!keep.has(hash)) this.cache.delete(hash);
      }
    }
    if (++this.saves % 64 === 0) {
      setImmediate(() => {
        try {
          this.collect();
        } catch {
          /* retry housekeeping later */
        }
      });
    }
    return nextEntries;
  }
  private collect() {
    const keep = new Set<string>();
    for (const file of [this.index, this.index + '.previous']) {
      if (!fs.existsSync(file)) continue;
      const value = JSON.parse(fs.readFileSync(file, 'utf8')) as Index;
      for (const entry of value.entries) keep.add(entry.hash);
    }
    for (const name of fs.readdirSync(this.objects))
      if (/^[a-f0-9]{64}\.json$/.test(name) && !keep.has(name.slice(0,-5))) fs.unlinkSync(path.join(this.objects,name));
  }
}
