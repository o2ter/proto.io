//
//  index.ts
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

import { Awaitable } from '@o2ter/utils-js';
import { _decodeValue, _encodeValue } from '../../../internals/object';
import { TValueWithoutObject } from '../../../internals/types';
import { TPubSub } from '../../../server/pubsub';

export interface RedisPubSubSubscriber {
  on(event: 'message', callback: (channel: string, message: string) => void): unknown;
  subscribe(channel: string): Awaitable<unknown>;
  unsubscribe(channel: string): Awaitable<unknown>;
  quit?(): Awaitable<unknown>;
  disconnect?(): void;
}

export interface RedisPubSubClient {
  duplicate(): RedisPubSubSubscriber;
  publish(channel: string, message: string): Awaitable<unknown>;
}

export class RedisPubSub implements TPubSub {

  private readonly _subscriber: RedisPubSubSubscriber;
  private readonly _subscriptions = new Map<string, Set<(payload: TValueWithoutObject) => void>>();
  private _closed = false;

  constructor(private readonly client: RedisPubSubClient) {
    // Keep pub/sub traffic on its own connection; Redis echoes publications to this subscriber.
    this._subscriber = client.duplicate();
    this._subscriber.on('message', (channel, message) => {
      const callbacks = this._subscriptions.get(channel);
      if (!callbacks) return;
      try {
        const payload = _decodeValue(JSON.parse(message));
        for (const callback of callbacks) callback(payload);
      } catch (error) {
        console.error('Failed to decode Redis pub/sub message', error);
      }
    });
  }

  async publish(channel: string, payload: TValueWithoutObject) {
    if (this._closed) throw Error('RedisPubSub is shut down');
    await this.client.publish(channel, JSON.stringify(_encodeValue(payload)));
  }

  subscribe(channel: string, callback: (payload: TValueWithoutObject) => void) {
    if (this._closed) throw Error('RedisPubSub is shut down');
    let callbacks = this._subscriptions.get(channel);
    if (!callbacks) {
      callbacks = new Set();
      this._subscriptions.set(channel, callbacks);
    }
    callbacks.add(callback);
    if (callbacks.size === 1) {
      this._runSubscriptionCommand(() => this._subscriber.subscribe(channel));
    }

    let subscribed = true;
    return () => {
      if (!subscribed) return;
      subscribed = false;
      const callbacks = this._subscriptions.get(channel);
      callbacks?.delete(callback);
      if (callbacks?.size) return;
      this._subscriptions.delete(channel);
      this._runSubscriptionCommand(() => this._subscriber.unsubscribe(channel));
    };
  }

  async shutdown() {
    if (this._closed) return;
    this._closed = true;
    this._subscriptions.clear();
    if (this._subscriber.quit) {
      await this._subscriber.quit();
    } else {
      this._subscriber.disconnect?.();
    }
  }

  private _runSubscriptionCommand(command: () => Awaitable<unknown>) {
    const result = command();
    if (result && typeof (result as PromiseLike<unknown>).then === 'function') {
      Promise.resolve(result).catch(error => {
        console.error('Redis pub/sub subscription command failed', error);
      });
    }
  }
}

export default RedisPubSub;
