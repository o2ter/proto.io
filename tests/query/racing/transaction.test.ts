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
import { database, masterUser, Proto as serverProto } from '../server';
import { test, expect, jest } from '@jest/globals';
import Decimal from 'decimal.js';
import { ProtoClient } from '../../../src/client/proto';
import { PostgresStorageClient } from '../../../src/adapters/storage/postgres/client/base';

const Proto = new ProtoClient({
  endpoint: 'http://localhost:8080/proto',
  masterUser,
});

test('test transaction', async () => {

  const object = await Proto.Query('Test').insert({});

  const result1 = await Proto.run('updateWithTransaction', {
    className: 'Test',
    values: {
      _id: object.id!,
      number: 42.5
    },
    error: 'test error',
  });

  expect(result1).toStrictEqual({ success: false, error: 'test error' });
  expect((await Proto.Query('Test').get(object.id!))?.get('number')).toBeNull();

  const result2 = await Proto.run('updateWithTransaction', {
    className: 'Test',
    values: {
      _id: object.id!,
      number: 42.5
    },
  });

  expect(result2).toStrictEqual({ success: true, error: null });
  expect((await Proto.Query('Test').get(object.id!))?.get('number')).toStrictEqual(42.5);

})

test('test nested transaction', async () => {

  const object = await Proto.Query('Test').insert({});

  await Proto.run('updateWithNestedTransaction', {
    className: 'Test',
    values: {
      _id: object.id!,
      number: 0
    },
    values2: {
      _id: object.id!,
      number: 42.5
    },
    error: 'test error',
  });

  expect((await Proto.Query('Test').get(object.id!))?.get('number')).toStrictEqual(0);

  await Proto.run('updateWithNestedTransaction', {
    className: 'Test',
    values: {
      _id: object.id!,
      number: 1
    },
    values2: {
      _id: object.id!,
      number: 42.5
    },
  });

  expect((await Proto.Query('Test').get(object.id!))?.get('number')).toStrictEqual(42.5);

})

test.each(['atomic', 'nested atomic'] as const)('%s waits for the table lock', async (kind) => {

  const lockTable = jest.spyOn(PostgresStorageClient.prototype, 'lockTable');
  let releaseLock!: () => void;
  const released = new Promise<void>(resolve => { releaseLock = resolve; });
  let lockAcquired!: () => void;
  const acquired = new Promise<void>(resolve => { lockAcquired = resolve; });
  const holder = database.withTransaction(async connection => {
    await connection.lockTable('Test', true);
    lockAcquired();
    await released;
  });
  await acquired;

  let entered = false;
  const callback = async () => { entered = true; };
  const operation = kind === 'atomic'
    ? database.atomic(callback, { lockTable: 'Test' })
    : database.withTransaction(connection => connection.atomic(callback, { lockTable: 'Test' }));
  const outcome = Promise.resolve(operation).then(
    () => ({ error: undefined }),
    error => ({ error }),
  );

  try {
    for (let i = 0; i < 100 && lockTable.mock.calls.length < 2; i++) {
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    expect(lockTable).toHaveBeenCalledTimes(2);
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(lockTable).toHaveBeenCalledTimes(2);
    expect(entered).toBe(false);
    await expect(database.withTransaction(connection => connection.lockTable('Test', true)))
      .rejects.toMatchObject({ code: '55P03' });
  } finally {
    releaseLock();
    await holder;
    await outcome;
    lockTable.mockRestore();
  }

  expect((await outcome).error).toBeUndefined();
  expect(entered).toBe(true);
});

test.each([true, false])('1000 concurrent inserts (explicit transaction: %s)', async (transaction) => {
  const insert = (proto: typeof serverProto, number: number) =>
    proto.Query('Test').insert({ number }, { master: true, silent: true });
  const results = await Promise.all(Array.from({ length: 1000 }, (_, number) =>
    transaction ? serverProto.withTransaction(session => insert(session, number)) : insert(serverProto, number)
  ));

  expect(new Set(results.map(object => object.id)).size).toBe(1000);
  expect(await serverProto.Query('Test').count({ master: true })).toBe(1000);
}, 120000);

test.each([true, false])('1000 concurrent upserts (explicit transaction: %s)', async (transaction) => {
  const upsert = (proto: typeof serverProto) => proto.Query('Test')
    .equalTo('string', 'concurrent-upsert')
    .upsertOne({ number: { $inc: 1 } }, { string: 'concurrent-upsert', number: 1 }, { master: true, silent: true });
  const results = await Promise.all(Array.from({ length: 1000 }, () =>
    transaction ? serverProto.withTransaction(upsert) : upsert(serverProto)
  ));

  expect(new Set(results.map(object => object.id)).size).toBe(1);
  expect(results.map(object => object.get('number')).sort((a, b) => a - b))
    .toStrictEqual(Array.from({ length: 1000 }, (_, index) => index + 1));
  expect(await serverProto.Query('Test').count({ master: true })).toBe(1);
  expect((await serverProto.Query('Test').equalTo('string', 'concurrent-upsert').first({ master: true }))?.get('number'))
    .toBe(1000);
}, 120000);

test('test long transaction', async () => {

  const object = await Proto.Query('Test').insert({ number: 0 });

  const results = await Promise.all([
    Proto.run('updateWithLongTransaction', { id: object.id! }),
    Proto.run('updateWithLongTransaction', { id: object.id! }),
    Proto.run('updateWithLongTransaction', { id: object.id! }),
    Proto.run('updateWithLongTransaction', { id: object.id! }),
    Proto.run('updateWithLongTransaction', { id: object.id! }),
  ]) as number[];

  expect(results.sort((a, b) => a - b)).toStrictEqual([2, 4, 6, 8, 10]);
})

test('test long transaction 2', async () => {

  const results = await Promise.all([
    Proto.run('updateWithLongTransaction2'),
    Proto.run('updateWithLongTransaction2'),
    Proto.run('updateWithLongTransaction2'),
    Proto.run('updateWithLongTransaction2'),
    Proto.run('updateWithLongTransaction2'),
  ]) as number[];

  expect(results.sort((a, b) => a - b)).toStrictEqual([0, 1, 2, 3, 4]);
})

test('test long transaction 3', async () => {

  const results = await Promise.all([
    Proto.run('updateWithLongTransaction3'),
    Proto.run('updateWithLongTransaction3'),
    Proto.run('updateWithLongTransaction3'),
    Proto.run('updateWithLongTransaction3'),
    Proto.run('updateWithLongTransaction3'),
  ]) as number[];

  expect(results.sort((a, b) => a - b)).toStrictEqual([1, 2, 3, 4, 5]);
})

test('test transaction session', async () => {

  const object = await Proto.Query('Test').insert({});

  const result1 = await Proto.run('updateWithTransactionSession', {
    className: 'Test',
    values: {
      _id: object.id!,
      number: 42.5
    },
    error: 'test error',
  });

  expect(result1).toStrictEqual({ success: false, error: 'test error' });
  expect((await Proto.Query('Test').get(object.id!))?.get('number')).toBeNull();

  const result2 = await Proto.run('updateWithTransactionSession', {
    className: 'Test',
    values: {
      _id: object.id!,
      number: 42.5
    },
  });

  expect(result2).toStrictEqual({ success: true, error: null });
  expect((await Proto.Query('Test').get(object.id!))?.get('number')).toStrictEqual(42.5);

})

test('test nested transaction session', async () => {

  const object = await Proto.Query('Test').insert({});

  await Proto.run('updateWithNestedTransactionSession', {
    className: 'Test',
    values: {
      _id: object.id!,
      number: 0
    },
    values2: {
      _id: object.id!,
      number: 42.5
    },
    error: 'test error',
  });

  expect((await Proto.Query('Test').get(object.id!))?.get('number')).toStrictEqual(0);

  await Proto.run('updateWithNestedTransactionSession', {
    className: 'Test',
    values: {
      _id: object.id!,
      number: 1
    },
    values2: {
      _id: object.id!,
      number: 42.5
    },
  });

  expect((await Proto.Query('Test').get(object.id!))?.get('number')).toStrictEqual(42.5);

})

test('test long transaction session', async () => {

  const object = await Proto.Query('Test').insert({ number: 0 });

  const results = await Promise.all([
    Proto.run('updateWithLongTransactionSession', { id: object.id! }),
    Proto.run('updateWithLongTransactionSession', { id: object.id! }),
    Proto.run('updateWithLongTransactionSession', { id: object.id! }),
    Proto.run('updateWithLongTransactionSession', { id: object.id! }),
    Proto.run('updateWithLongTransactionSession', { id: object.id! }),
  ]) as number[];

  expect(results.sort((a, b) => a - b)).toStrictEqual([2, 4, 6, 8, 10]);
})

test('test long transaction session 2', async () => {

  const results = await Promise.all([
    Proto.run('updateWithLongTransactionSession2'),
    Proto.run('updateWithLongTransactionSession2'),
    Proto.run('updateWithLongTransactionSession2'),
    Proto.run('updateWithLongTransactionSession2'),
    Proto.run('updateWithLongTransactionSession2'),
  ]) as number[];

  expect(results.sort((a, b) => a - b)).toStrictEqual([0, 1, 2, 3, 4]);
})

test('test long transaction session 3', async () => {

  const results = await Promise.all([
    Proto.run('updateWithLongTransactionSession3'),
    Proto.run('updateWithLongTransactionSession3'),
    Proto.run('updateWithLongTransactionSession3'),
    Proto.run('updateWithLongTransactionSession3'),
    Proto.run('updateWithLongTransactionSession3'),
  ]) as number[];

  expect(results.sort((a, b) => a - b)).toStrictEqual([1, 2, 3, 4, 5]);
})
