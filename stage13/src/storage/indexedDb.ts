/** Stage 13: a REAL IndexedDB-backed implementation of Stage11's StorageAdapter interface
 * (get/set/keys/delete) -- Stage11/12 only ever shipped MemoryStorageAdapter (in-memory,
 * explicitly described as "IndexedDB-ready later"). This is that later. Modeled on the existing
 * web/dist app's proven store.js pattern (one object store, read-modify-write transactions so
 * concurrent tabs never clobber each other), generalized to arbitrary string keys.
 */
import type { StorageAdapter } from '../../../stage11/src/storageInterface.js';

const DB_NAME = 'nativelex-v2';
const STORE_NAME = 'kv';

export class IndexedDbStorageAdapter implements StorageAdapter {
  private connection: IDBDatabase | null = null;

  private async open(): Promise<IDBDatabase> {
    if (this.connection) return this.connection;
    this.connection = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, 1);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains(STORE_NAME)) request.result.createObjectStore(STORE_NAME);
      };
      request.onerror = () => reject(request.error);
      request.onblocked = () => reject(new Error('Close other NativeLex tabs and try again.'));
      request.onsuccess = () => resolve(request.result);
    });
    this.connection.onversionchange = () => {
      this.connection?.close();
      this.connection = null;
    };
    return this.connection;
  }

  async get<T>(key: string): Promise<T | undefined> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(key);
      tx.oncomplete = () => resolve(req.result as T | undefined);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('Storage read interrupted.'));
    });
  }

  async set<T>(key: string, value: T): Promise<void> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('Save interrupted.'));
    });
  }

  async keys(prefix?: string): Promise<string[]> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).getAllKeys();
      tx.oncomplete = () => {
        const all = (req.result as IDBValidKey[]).map(String);
        resolve(prefix ? all.filter((k) => k.startsWith(prefix)) : all);
      };
      tx.onerror = () => reject(tx.error);
    });
  }

  async delete(key: string): Promise<void> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }
}
