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

import { createClient, RedisClientOptions } from 'redis';
import { _decodeValue, _encodeValue } from '../../../internals/object';
import { TValueWithoutObject } from '../../../internals/types';
import { TPubSub } from '../../../server/pubsub';

export interface RedisPubSubClient {
  readonly isOpen: boolean;
  connect(): Promise<unknown>;
  duplicate(): RedisPubSubClient;
  on(event: 'error', callback: (error: Error) => void): unknown;
  publish(channel: string, message: string): Promise<unknown>;
  subscribe(channel: string, callback: (message: string) => void): Promise<unknown>;
  unsubscribe(channel: string): Promise<unknown>;
  quit(): Promise<unknown>;
}

export interface RedisPubSubOptions extends RedisClientOptions {
  createClient?: (options?: RedisClientOptions) => RedisPubSubClient;
}

export class RedisPubSub implements TPubSub {

  private readonly _publisher: RedisPubSubClient;
  private readonly _subscriber: RedisPubSubClient;
  private readonly _subscriptions = new Map<string, {
    callbacks: Set<(payload: TValueWithoutObject) => void>;
    ready: Promise<void>;
  }>();
  private readonly _ready: Promise<void>;
  private _closed = false;

  constructor(options: RedisPubSubOptions = {}) {
    const makeClient = options.createClient ?? createClient;
    this._publisher = makeClient(options);
    this._subscriber = this._publisher.duplicate();

    this._publisher.on('error', error => console.error('Redis publisher error', error));
    this._subscriber.on('error', error => console.error('Redis subscriber error', error));
    this._ready = Promise.all([
      this._publisher.connect(),
      this._subscriber.connect(),
    ]).then(() => void 0);
    void this._ready.catch(error => console.error('Failed to connect to Redis', error));
  }

  async publish(channel: string, payload: TValueWithoutObject) {
    if (this._closed) throw Error('RedisPubSub is shut down');
    await this._ready;
    const subscription = this._subscriptions.get(channel);
    if (subscription) await subscription.ready;
    await this._publisher.publish(channel, JSON.stringify(_encodeValue(payload)));
  }

  subscribe(channel: string, callback: (payload: TValueWithoutObject) => void) {
    if (this._closed) throw Error('RedisPubSub is shut down');
    let subscription = this._subscriptions.get(channel);
    if (!subscription) {
      const callbacks = new Set<(payload: TValueWithoutObject) => void>();
      const ready = this._ready.then(async () => {
        await this._subscriber.subscribe(channel, message => {
          let payload: TValueWithoutObject;
          try {
            payload = _decodeValue(JSON.parse(message));
          } catch (error) {
            console.error('Failed to decode Redis pub/sub message', error);
            return;
          }
          for (const callback of this._subscriptions.get(channel)?.callbacks ?? []) {
            try {
              callback(payload);
            } catch (error) {
              console.error('Redis pub/sub callback failed', error);
            }
          }
        });
      });
      void ready.catch(error => console.error(`Failed to subscribe to Redis channel "${channel}"`, error));
      subscription = { callbacks, ready };
      this._subscriptions.set(channel, subscription);
    }
    subscription.callbacks.add(callback);

    let subscribed = true;
    return () => {
      if (!subscribed) return;
      subscribed = false;
      const current = this._subscriptions.get(channel);
      current?.callbacks.delete(callback);
      if (current?.callbacks.size) return;
      this._subscriptions.delete(channel);
      void current?.ready
        .then(() => this._subscriber.unsubscribe(channel))
        .catch(error => console.error(`Failed to unsubscribe from Redis channel "${channel}"`, error));
    };
  }

  async shutdown() {
    if (this._closed) return;
    this._closed = true;
    this._subscriptions.clear();
    const readyResult = await Promise.allSettled([this._ready]);
    const results = await Promise.allSettled([
      this._publisher.isOpen ? this._publisher.quit() : Promise.resolve(),
      this._subscriber.isOpen ? this._subscriber.quit() : Promise.resolve(),
    ]);
    const errors = [...readyResult, ...results]
      .filter((result): result is PromiseRejectedResult => result.status === 'rejected')
      .map(result => result.reason);
    if (errors.length) throw new AggregateError(errors, 'Failed to shut down Redis pub/sub clients');
  }
}

export default RedisPubSub;
