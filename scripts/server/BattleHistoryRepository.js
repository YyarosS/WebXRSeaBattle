import { BattleHistoryRecord } from './MatchSummary.js';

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
  }

  _readCache() {
    try {
      if (typeof localStorage !== 'undefined') {
        const raw = localStorage.getItem(this.cacheKey);
        if (!raw) return [];
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed)
          ? parsed.filter((r) => r && typeof r === 'object').map((r) => new BattleHistoryRecord(r))
          : [];
      }
    } catch { /* ignore storage errors */ }
    return [...this._memoryFallback];
  }

  _writeCache(records) {
    this._memoryFallback = [...records];
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(this.cacheKey, JSON.stringify(records, null, 2));
      }
    } catch { /* ignore storage errors */ }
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
      URL.revokeObjectURL(url);
    }
  }

  async importJsonFile(file) {
    const text = typeof file === 'string' ? file : await file.text();
    const parsed = JSON.parse(text);
    if (!Array.isArray(parsed) || !parsed.every((r) => r && typeof r === 'object' && !Array.isArray(r))) {
      throw new Error('Некорректный формат файла истории боёв');
    }
    const records = parsed.map((r) => new BattleHistoryRecord(r));
    this._writeCache(records);
    return records;
  }
}
