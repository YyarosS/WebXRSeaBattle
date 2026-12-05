import { BattleOutcome } from './enums.js';
import { BattleHistoryRecord } from './MatchSummary.js';

const MAX_IMPORT_BYTES = 2 * 1024 * 1024;
const MAX_HISTORY_RECORDS = 1000;
const VALID_OUTCOMES = new Set(Object.values(BattleOutcome));

export class IBattleHistoryRepository {
  async appendRecord(_rec) { throw new Error('Not implemented'); }
  async loadAll() { throw new Error('Not implemented'); }
  async exportJsonFile() { throw new Error('Not implemented'); }
  async importJsonFile(_file) { throw new Error('Not implemented'); }
}

/**
 * Локальное хранилище истории боёв без БД:
 * сериализация в JSON-файл (File System API / Blob) с резервным кэшем в localStorage.
 */
export class LocalFileHistoryRepository extends IBattleHistoryRepository {
  constructor(fileName = 'battle_history.json', cacheKey = 'seabattle_history') {
    super();
    this.fileName = fileName;
    this.cacheKey = cacheKey;
    this._memoryFallback = [];
    this._storageFailed = false;
  }

  _readCache() {
    if (this._storageFailed) {
      return [...this._memoryFallback];
    }
    try {
      if (typeof localStorage !== 'undefined') {
        const raw = localStorage.getItem(this.cacheKey);
        if (!raw) return [];
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed)
          ? parsed
            .filter((r) => r && typeof r === 'object' && !Array.isArray(r))
            .map((r) => new BattleHistoryRecord(r))
          : [];
      }
    } catch { /* ignore storage errors */ }
    return [...this._memoryFallback];
  }

  _writeCache(records) {
    const capped = records.slice(0, MAX_HISTORY_RECORDS);
    this._memoryFallback = [...capped];
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(this.cacheKey, JSON.stringify(capped, null, 2));
        this._storageFailed = false;
      }
    } catch {
      this._storageFailed = true;
    }
  }

  async appendRecord(rec) {
    const records = await this.loadAll();
    records.unshift(rec instanceof BattleHistoryRecord ? rec : new BattleHistoryRecord(rec));
    this._writeCache(records);
  }

  async loadAll() {
    return this._readCache();
  }

  async exportJsonFile() {
    const records = await this.loadAll();
    const json = JSON.stringify(records, null, 2);

    if (typeof window !== 'undefined' && typeof window.showSaveFilePicker === 'function') {
      try {
        const handle = await window.showSaveFilePicker({
          suggestedName: this.fileName,
          types: [{ description: 'JSON', accept: { 'application/json': ['.json'] } }],
        });
        const stream = await handle.createWritable();
        await stream.write(json);
        await stream.close();
        return;
      } catch (err) {
        if (err && err.name === 'AbortError') return;
      }
    }

    if (typeof document !== 'undefined' && typeof Blob !== 'undefined') {
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = this.fileName;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
  }

  async importJsonFile(file) {
    if (file && typeof file !== 'string' && Number.isFinite(file.size) && file.size > MAX_IMPORT_BYTES) {
      throw new Error('Файл истории слишком велик (максимум 2 МБ)');
    }
    const text = typeof file === 'string' ? file : await file.text();
    if (text.length > MAX_IMPORT_BYTES) {
      throw new Error('Файл истории слишком велик (максимум 2 МБ)');
    }
    const parsed = JSON.parse(text);
    if (
      !Array.isArray(parsed) ||
      parsed.length > MAX_HISTORY_RECORDS ||
      !parsed.every((r) => r && typeof r === 'object' && !Array.isArray(r) && VALID_OUTCOMES.has(r.result))
    ) {
      throw new Error('Некорректный формат файла истории боёв');
    }
    const records = parsed.map((r) => new BattleHistoryRecord(r));
    this._writeCache(records);
    return records;
  }
}
