import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { access, chmod, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

const formatVersion = 1;

function encryptJson(value, key) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  return {
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    data: ciphertext.toString('base64'),
  };
}

function decryptJson(envelope, key) {
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(envelope.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(envelope.tag, 'base64'));
  const plaintext = Buffer.concat([
    decipher.update(Buffer.from(envelope.data, 'base64')),
    decipher.final(),
  ]).toString('utf8');
  return JSON.parse(plaintext);
}

export class EncryptedFileStore {
  constructor(directory = join(homedir(), '.legalos-box-lab')) {
    this.directory = directory;
    this.documentsDirectory = join(directory, 'documents');
    this.keyPath = join(directory, 'local.key');
    this.dataPath = join(directory, 'store.json');
    this.key = null;
  }

  async initialize() {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    await chmod(this.directory, 0o700);
    await mkdir(this.documentsDirectory, { recursive: true, mode: 0o700 });
    await chmod(this.documentsDirectory, 0o700);

    try {
      this.key = await readFile(this.keyPath);
      if (this.key.length !== 32) throw new Error('A chave de criptografia local tem tamanho inválido.');
      await chmod(this.keyPath, 0o600);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      try {
        await access(this.dataPath);
        throw new Error('O arquivo criptografado existe, mas a chave local foi perdida. Não foi criada uma chave nova.');
      } catch (dataError) {
        if (dataError.code !== 'ENOENT') throw dataError;
      }
      this.key = randomBytes(32);
      try {
        await writeFile(this.keyPath, this.key, { flag: 'wx', mode: 0o600 });
      } catch (writeError) {
        if (writeError.code !== 'EEXIST') throw writeError;
        this.key = await readFile(this.keyPath);
        if (this.key.length !== 32) throw new Error('A chave de criptografia local tem tamanho inválido.');
      }
    }

    try {
      const serialized = JSON.parse(await readFile(this.dataPath, 'utf8'));
      if (serialized.formatVersion !== formatVersion) throw new Error('Versão de armazenamento do Box Lab não suportada.');
      const records = serialized.records.map((entry) => {
        const secret = decryptJson(entry.sensitive, this.key);
        return {
          requestId: entry.requestId,
          payloadFingerprint: entry.payloadFingerprint,
          receipt: entry.receipt,
          current: { ...entry.current, ...(secret.result === null ? {} : { result: secret.result }) },
          payload: secret.payload,
        };
      });
      const syncStatesEncrypted = serialized.sensitiveSyncStates;
      const syncStates = syncStatesEncrypted
        ? decryptJson(syncStatesEncrypted, this.key)
        : (serialized.syncStates ?? []);
      const portfolioJobs = serialized.sensitivePortfolioJobs
        ? decryptJson(serialized.sensitivePortfolioJobs, this.key)
        : [];
      return {
        records,
        idempotencyKeys: serialized.idempotencyKeys,
        events: serialized.events,
        syncStates,
        portfolioJobs,
        needsEncryptionMigration: !syncStatesEncrypted && syncStates.length > 0,
      };
    } catch (error) {
      if (error.code === 'ENOENT') return { records: [], idempotencyKeys: [], events: [], syncStates: [], portfolioJobs: [] };
      throw new Error(`Não foi possível abrir o armazenamento local criptografado do Box Lab: ${error.message}`);
    }
  }

  async save({ records, idempotencyKeys, events, syncStates, portfolioJobs = new Map() }) {
    const serialized = {
      formatVersion,
      savedAt: new Date().toISOString(),
      records: [...records.values()].map((record) => {
        const current = { ...record.current };
        const result = current.result ?? null;
        delete current.result;
        return {
          requestId: record.receipt.requestId,
          payloadFingerprint: record.payloadFingerprint,
          receipt: record.receipt,
          current,
          sensitive: encryptJson({ payload: record.payload, result }, this.key),
        };
      }),
      idempotencyKeys: [...idempotencyKeys.entries()],
      events: events.slice(0, 500),
      sensitiveSyncStates: encryptJson([...syncStates.entries()], this.key),
      sensitivePortfolioJobs: encryptJson([...portfolioJobs.entries()], this.key),
    };

    const temporaryPath = `${this.dataPath}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
    try {
      await writeFile(temporaryPath, JSON.stringify(serialized), { flag: 'wx', mode: 0o600 });
      await rename(temporaryPath, this.dataPath);
      await chmod(this.dataPath, 0o600);
    } catch (error) {
      await unlink(temporaryPath).catch(() => {});
      throw error;
    }
  }

  async saveDocument(documentKey, bytes) {
    if (!/^[a-f0-9]{64}$/.test(documentKey)) throw new Error('Chave de documento inválida.');
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    const ciphertext = Buffer.concat([cipher.update(bytes), cipher.final()]);
    const envelope = Buffer.from(JSON.stringify({
      formatVersion: 1,
      iv: iv.toString('base64'),
      tag: cipher.getAuthTag().toString('base64'),
      data: ciphertext.toString('base64'),
    }));
    const path = join(this.documentsDirectory, `${documentKey}.enc`);
    const temporaryPath = `${path}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
    try {
      await writeFile(temporaryPath, envelope, { flag: 'wx', mode: 0o600 });
      await rename(temporaryPath, path);
      await chmod(path, 0o600);
    } catch (error) {
      await unlink(temporaryPath).catch(() => {});
      throw error;
    }
  }

  async readDocument(documentKey) {
    if (!/^[a-f0-9]{64}$/.test(documentKey)) return null;
    try {
      const envelope = JSON.parse(await readFile(join(this.documentsDirectory, `${documentKey}.enc`), 'utf8'));
      if (envelope.formatVersion !== 1) throw new Error('Versão do documento criptografado não suportada.');
      const decipher = createDecipheriv('aes-256-gcm', this.key, Buffer.from(envelope.iv, 'base64'));
      decipher.setAuthTag(Buffer.from(envelope.tag, 'base64'));
      return Buffer.concat([
        decipher.update(Buffer.from(envelope.data, 'base64')),
        decipher.final(),
      ]);
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw new Error(`Não foi possível ler o documento local criptografado: ${error.message}`);
    }
  }
}
