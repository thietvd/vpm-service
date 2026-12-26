import os from 'node:os';
import path from 'node:path';
import { Module } from '@nestjs/common';
import { ENV, type Env } from '../config/env.js';
import { EML_STORE, EncryptedEmlStore, type EmlStore } from './eml-store.js';
import { FileBlobStore } from './file-blob.js';
import { S3BlobStore } from './s3-blob.js';

function createEmlStore(env: Env): EmlStore {
  const blobs =
    env.s3 !== undefined
      ? new S3BlobStore(env.s3)
      : new FileBlobStore(env.emlDir ?? path.join(os.tmpdir(), 'vpm-eml'));
  return new EncryptedEmlStore(blobs, { keys: env.dataKeys, currentKeyId: env.dataKeyCurrent });
}

@Module({
  providers: [{ provide: EML_STORE, useFactory: createEmlStore, inject: [ENV] }],
  exports: [EML_STORE],
})
export class StorageModule {}
