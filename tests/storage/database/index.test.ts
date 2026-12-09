//
//  index.test.ts
//
//  The MIT License
//  Copyright (c) 2021 - 2026 O2ter Limited. All rights reserved.
//
//  Permission is hereby granted, free of charge, to any person obtaining a copy
//  of this software and associated documentation files (the "Software"), to deal
//  in the Software without restriction, including without limitation the rights
//  to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
//  copies of the Software, and to permit persons to whom the Software is
//  furnished to do so, subject to the following conditions:
//
//  The above copyright notice and this permission notice shall be included in
//  all copies or substantial portions of the Software.
//
//  THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
//  IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
//  FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
//  AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
//  LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
//  OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
//  THE SOFTWARE.
//

import _ from 'lodash';
import fs from 'fs';
import axios from 'axios';
import { deflateSync } from 'zlib';
import { masterUser, Proto as service } from './server';
import { test, expect, jest } from '@jest/globals';
import { ProtoClient } from '../../../src/client/proto';
import DatabaseFileStorage from '../../../src/adapters/file/database';
import { generateString, streamToBuffer } from '../utils';

const Proto = new ProtoClient({
  endpoint: 'http://localhost:8080/proto',
  masterUser,
});

test('test files', async () => {
  const file = Proto.File('test.txt', 'hello, world', 'text/plain');
  await file.save({ uploadToken: await Proto.run('generateUploadToken') as string });

  const data = await streamToBuffer(file.fileData());
  expect(data.toString('utf8')).toStrictEqual('hello, world');
});
test('test files 2', async () => {
  const file = Proto.File('test.txt', fs.createReadStream(__filename), 'text/plain');
  await file.save({ uploadToken: await Proto.run('generateUploadToken') as string });

  const data = await streamToBuffer(file.fileData());
  expect(data.toString('utf8')).toStrictEqual(fs.readFileSync(__filename, { encoding: 'utf8' }));
});
test('test files 3', async () => {
  const content = generateString(128 * 1024);
  const file = Proto.File('test.txt', content, 'text/plain');
  await file.save({ uploadToken: await Proto.run('generateUploadToken') as string });

  const data = await streamToBuffer(file.fileData());
  expect(data.toString('utf8')).toStrictEqual(content);
});

test('duplicates a saved file without streaming its data', async () => {
  const content = generateString(40 * 1024);
  const file = Proto.File('test.txt', content, 'text/plain');
  file.set('duplicateTestUnique', 'unique-value');
  await file.save({ master: true });
  const read = jest.spyOn(service.fileStorage, 'fileData');
  try {
    const copy = await file.duplicate({ master: true });
    expect(read).not.toHaveBeenCalled();
    expect(copy.id).toBeDefined();
    expect(copy.id).not.toBe(file.id);
    expect(copy.token).not.toBe(file.token);
    expect(copy.filename).toBe(file.filename);
    expect(copy.type).toBe(file.type);
    expect(copy.size).toBe(file.size);
    const storedCopy = await Proto.Query('File').equalTo('_id', copy.id).first({ master: true });
    expect([null, undefined]).toContain(storedCopy?.get('duplicateTestUnique'));
    await service.fileStorage.destroy(service, file.token!);
    expect((await streamToBuffer(copy.fileData({ master: true }))).toString()).toBe(content);
  } finally {
    read.mockRestore();
  }
});

test('duplicate requires a saved file and a client upload token', async () => {
  const unsaved = Proto.File('test.txt', 'hello', 'text/plain');
  await expect(unsaved.duplicate()).rejects.toThrow('unsaved file');
  await unsaved.save({ master: true });
  await expect(unsaved.duplicate()).rejects.toThrow('Upload token is required');
  const copy = await unsaved.duplicate({ uploadToken: await Proto.run('generateUploadToken') as string });
  expect((await streamToBuffer(copy.fileData({ master: true }))).toString()).toBe('hello');
});

test('cleans up copied data when the upload token has already been used', async () => {
  const token = await Proto.run('generateUploadToken') as string;
  const file = Proto.File('test.txt', 'hello', 'text/plain');
  await file.save({ uploadToken: token });
  const count = await service.Query('_FileChunk').count({ master: true });
  await expect(file.duplicate({ uploadToken: token })).rejects.toThrow('Invalid upload token');
  expect(await service.Query('_FileChunk').count({ master: true })).toBe(count);
});

test('reads variable-sized database chunks with a different configured chunk size', async () => {
  const chunkSize = 16 * 1204;
  const sizes = [1111, 568, 324, ...Array<number>(12).fill(1), chunkSize * 2 + 37, 568, 1111];
  const length = sizes.reduce((sum, size) => sum + size, 0);
  const content = Buffer.from(Array.from({ length }, (_, i) => i * 43 % 251));
  const storage = new DatabaseFileStorage({ chunkSize });
  const offsets: number[] = [];
  let position = 0;
  for (const size of sizes) {
    offsets.push(position);
    await storage.createChunk(service, 'variable-chunks', position, position + size,
      deflateSync(content.subarray(position, position + size)));
    position += size;
  }
  const largeStart = offsets[15];
  for (const [start, end] of [
    [0, 1], [1110, 1112], [offsets[14] + 1, offsets[14] + 30],
    [largeStart + sizes[15] - 1, largeStart + sizes[15] + 1],
    [length - 1, length], [0, length],
  ]) {
    const chunks: Buffer[] = [];
    for await (const chunk of storage.fileData(service, 'variable-chunks', start, end)) chunks.push(chunk);
    expect(Buffer.concat(chunks)).toEqual(content.subarray(start, end));
  }
  for (const start of [1110, offsets[14] + 1, largeStart + chunkSize + 1, length - 1, length, length + 1]) {
    const chunks: Buffer[] = [];
    for await (const chunk of storage.fileData(service, 'variable-chunks', start)) chunks.push(chunk);
    expect(Buffer.concat(chunks)).toEqual(content.subarray(start));
  }
});

test('test uploadToken', async () => {
  const file = Proto.File('test.txt', 'hello, world', 'text/plain');
  await expect(() => file.save()).rejects.toThrow('Upload token is required');
});

test('test uploadToken 2', async () => {
  const now = new Date(Date.now() + 60 * 1000 * 1000);
  const file = Proto.File('test.txt', 'hello, world', 'text/plain');
  await file.save({ uploadToken: await Proto.run('generateUploadToken', { _expired_at: now }) as string });

  const data = await streamToBuffer(file.fileData());
  expect(data.toString('utf8')).toStrictEqual('hello, world');
  expect(file.expiredAt).toStrictEqual(now);
});

test('test file with master', async () => {
  const file = Proto.File('test.txt', 'hello, world', 'text/plain');
  await file.save({ master: true });

  const data = await streamToBuffer(file.fileData());
  expect(data.toString('utf8')).toStrictEqual('hello, world');
});

test('test create file internal', async () => {
  const file = await Proto.run('createFileInternal') as any;

  const data = await streamToBuffer(file.fileData());
  expect(data.toString('utf8')).toStrictEqual('hello, world');
});

test('test file public token', async () => {
  const file = Proto.File('test.txt', 'hello, world', 'text/plain');
  await file.save({ master: true });

  const token = await Proto.run('generateFilePublicToken', {
    fileId: file.id,
    expiresIn: '1h',
  }) as string;

  expect(typeof token).toBe('string');

  const res = await axios.get(
    `http://localhost:8080/proto/files/${file.id}/${encodeURIComponent(file.filename!)}`,
    { params: { token }, responseType: 'arraybuffer' },
  );
  expect(res.status).toBe(200);
  expect(Buffer.from(res.data).toString('utf8')).toStrictEqual('hello, world');
});

test('test file public token - wrong file id rejected', async () => {
  const file1 = Proto.File('file1.txt', 'content 1', 'text/plain');
  const file2 = Proto.File('file2.txt', 'content 2', 'text/plain');
  await Promise.all([file1.save({ master: true }), file2.save({ master: true })]);

  const token = await Proto.run('generateFilePublicToken', {
    fileId: file2.id,
    expiresIn: '1h',
  }) as string;

  const res = await axios.get(
    `http://localhost:8080/proto/files/${file1.id}/${encodeURIComponent(file1.filename!)}`,
    { params: { token }, validateStatus: () => true },
  );
  expect(res.status).toBe(404);
});

test('test file public token - expired token rejected', async () => {
  const file = Proto.File('test.txt', 'hello, world', 'text/plain');
  await file.save({ master: true });

  const token = await Proto.run('generateFilePublicToken', {
    fileId: file.id,
    expiresIn: -1,
  }) as string;

  const res = await axios.get(
    `http://localhost:8080/proto/files/${file.id}/${encodeURIComponent(file.filename!)}`,
    { params: { token }, validateStatus: () => true },
  );
  expect(res.status).toBe(404);
});
