import fs from 'node:fs';
import path from 'node:path';

export interface SqliteStatement {
  run(...params: any[]): any;
  get(...params: any[]): any;
  all(...params: any[]): any[];
}

export interface SqliteDatabase {
  readonly driver: 'native' | 'wasm';
  exec(sql: string): void;
  prepare(sql: string): SqliteStatement;
  close(): void;
}

function normalizeParams(params: any[]): any[] {
  return params.map(p => (p === undefined ? null : p));
}

export function openSqliteDatabase(dbPath: string, forceDriver?: 'native' | 'wasm'): SqliteDatabase {
  if (dbPath !== ':memory:') {
    const dir = path.dirname(path.resolve(dbPath));
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }

  if (forceDriver !== 'wasm') {
    try {
      // Built-in node:sqlite exists on Node.js 22.5+/24, unavailable inside Electron 33 (Node 20)
      const { DatabaseSync } = require('node:sqlite');
      const nativeDb = new DatabaseSync(dbPath);
      return {
        driver: 'native',
        exec: (sql: string) => nativeDb.exec(sql),
        prepare: (sql: string): SqliteStatement => {
          const stmt = nativeDb.prepare(sql);
          return {
            run: (...params: any[]) => stmt.run(...normalizeParams(params)),
            get: (...params: any[]) => stmt.get(...normalizeParams(params)),
            all: (...params: any[]) => stmt.all(...normalizeParams(params))
          };
        },
        close: () => nativeDb.close()
      };
    } catch (err) {
      if (forceDriver === 'native') {
        throw err;
      }
    }
  }

  const { Database: WasmDatabase } = require('node-sqlite3-wasm');
  const wasmDb = new WasmDatabase(dbPath);

  return {
    driver: 'wasm',
    exec: (sql: string) => {
      wasmDb.exec(sql);
    },
    prepare: (sql: string): SqliteStatement => ({
      run: (...params: any[]) => {
        const normalized = normalizeParams(params);
        return wasmDb.run(sql, normalized);
      },
      get: (...params: any[]) => {
        const normalized = normalizeParams(params);
        const row = wasmDb.get(sql, normalized);
        return row === null ? undefined : row;
      },
      all: (...params: any[]) => {
        const normalized = normalizeParams(params);
        return wasmDb.all(sql, normalized);
      }
    }),
    close: () => {
      wasmDb.close();
    }
  };
}
