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

import { RedisPubSub, RedisPubSubSubscriber } from '../../src/adapters/pubsub/redis';
import { test, expect } from '@jest/globals';

class FakeRedisSubscriber implements RedisPubSubSubscriber {

  private readonly _listeners = new Set<(channel: string, message: string) => void>();
  private readonly _channels = new Set<string>();

  on(_event: 'message', callback: (channel: string, message: string) => void) {
    this._listeners.add(callback);
  }

  subscribe(channel: string) {
    this._channels.add(channel);
  }

  unsubscribe(channel: string) {
    this._channels.delete(channel);
  }

  emit(channel: string, message: string) {
    if (!this._channels.has(channel)) return;
    for (const listener of this._listeners) listener(channel, message);
  }
}

test('Redis pub/sub delivers a published message back to local subscribers', async () => {
  const subscriber = new FakeRedisSubscriber();
  const pubsub = new RedisPubSub({
    duplicate: () => subscriber,
    publish: async (channel, message) => {
      subscriber.emit(channel, message);
      return 1;
    },
  });

  const received: unknown[] = [];
  const remove = pubsub.subscribe('events', payload => received.push(payload));

  await pubsub.publish('events', { message: 'hello' });

  expect(received).toStrictEqual([{ message: 'hello' }]);

  remove();
  await pubsub.shutdown();
});
