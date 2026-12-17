//
//  redis.test.ts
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

import { RedisPubSub, RedisPubSubClient } from '../../src/adapters/pubsub/redis';
import { test, expect } from '@jest/globals';

class FakeRedisClient implements RedisPubSubClient {

  private readonly _subscriptions = new Map<string, (message: string) => void>();
  isOpen = false;

  constructor(private readonly clients: FakeRedisClient[]) {
    clients.push(this);
  }

  connect() {
    this.isOpen = true;
    return Promise.resolve(this);
  }

  duplicate() {
    return new FakeRedisClient(this.clients);
  }

  on(_event: 'error', _callback: (error: Error) => void) {
    return this;
  }

  publish(channel: string, message: string) {
    for (const client of this.clients) client._subscriptions.get(channel)?.(message);
    return Promise.resolve(1);
  }

  subscribe(channel: string, callback: (message: string) => void) {
    this._subscriptions.set(channel, callback);
    return Promise.resolve();
  }

  unsubscribe(channel: string) {
    this._subscriptions.delete(channel);
    return Promise.resolve();
  }

  quit() {
    this.isOpen = false;
    return Promise.resolve('OK');
  }
}

test('Redis pub/sub delivers a published message back to local subscribers', async () => {
  const clients: FakeRedisClient[] = [];
  const pubsub = new RedisPubSub({
    createClient: () => new FakeRedisClient(clients),
  });

  const received: unknown[] = [];
  const remove = pubsub.subscribe('events', payload => received.push(payload));

  await pubsub.publish('events', { message: 'hello' });

  expect(received).toStrictEqual([{ message: 'hello' }]);

  remove();
  await pubsub.shutdown();
});
