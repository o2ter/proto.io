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
import { masterUser, Proto as service } from './server';
import { test, expect, jest } from '@jest/globals';
import { ProtoClient } from '../../../src/client/proto';
import { streamToBuffer, generateString } from '../utils';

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

test('duplicates filesystem data independently without reading fileData', async () => {
  const content = generateString(40 * 1024);
  const file = Proto.File('test.txt', content, 'text/plain');
  await file.save({ master: true });
  const read = jest.spyOn(service.fileStorage, 'fileData');
  try {
    const copy = await file.duplicate({ master: true });
    expect(read).not.toHaveBeenCalled();
    expect(copy.id).not.toBe(file.id);
    expect(copy.token).not.toBe(file.token);
    await service.fileStorage.destroy(service, file.token!);
    expect((await streamToBuffer(copy.fileData({ master: true }))).toString()).toBe(content);
  } finally {
    read.mockRestore();
  }
});

test('duplicates an empty file', async () => {
  const file = Proto.File('empty.txt', '', 'text/plain');
  await file.save({ master: true });
  const copy = await file.duplicate({ master: true });
  expect(copy.size).toBe(0);
  expect((await streamToBuffer(copy.fileData({ master: true }))).length).toBe(0);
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

test('test file public token head skips body', async () => {
  const file = Proto.File('test.txt', 'hello, world', 'text/plain');
  await file.save({ master: true });

  const token = await Proto.run('generateFilePublicToken', {
    fileId: file.id,
    expiresIn: '1h',
  }) as string;

  const res = await axios.head(
    `http://localhost:8080/proto/files/${file.id}/${encodeURIComponent(file.filename!)}`,
    { params: { token } },
  );

  expect(res.status).toBe(200);
  expect(res.headers['content-length']).toBe(String(Buffer.byteLength('hello, world')));
  expect(res.data).toBe('');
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
