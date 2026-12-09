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

import _ from 'lodash';
import { ProtoService } from '../../../server/proto';
import { TSchema } from '../../../internals/schema';
import FileStorageBase, { FileStorageOptions } from '../base';
import { base64ToBuffer, bufferToBase64 } from '@o2ter/utils-js';
import { PVK } from '../../../internals/private';

export class DatabaseFileStorage extends FileStorageBase {

  constructor(options: FileStorageOptions = {}) {
    super(options);
  }

  get schema(): Record<string, TSchema> {
    return {
      '_FileChunk': {
        fields: {
          token: 'string',
          start: 'number',
          end: 'number',
          size: 'number',
          base64: 'string',
        },
        classLevelPermissions: {
          get: [],
          find: [],
          count: [],
          create: [],
          update: [],
          delete: [],
        },
        fieldLevelPermissions: {
          _expired_at: { create: [], update: [] },
        },
        indexes: [
          { keys: { token: 1, start: 1, end: 1 } },
          { keys: { token: 1, end: 1 } },
        ]
      },
    }
  }

  async createChunk<E>(proto: ProtoService<E>, token: string, start: number, end: number, compressed: Buffer) {

    const created = await proto.Query('_FileChunk').insert({
      token,
      start: start,
      end: end,
      size: end - start,
      base64: bufferToBase64(compressed),
    }, { master: true });

    if (!created) throw Error('Unable to save file');

  }

  async* readChunks<E>(proto: ProtoService<E>, token: string, start?: number, end?: number) {
    const query = proto.Query('_FileChunk')
      .sort({ start: 1 })
      .filter({
        token: { $eq: token },
        ...start ? { end: { $gt: start } } : {},
        ...end ? { start: { $lt: end } } : {},
      });
    for await (const chunk of query.find({ master: true })) {
      const startBytes = chunk.get('start');
      const base64 = chunk.get('base64');
      if (!_.isNumber(startBytes) || !_.isString(base64)) throw Error('Corrupted data');
      yield {
        start: startBytes,
        data: () => base64ToBuffer(base64),
      };
    }
  }

  async duplicate<E>(proto: ProtoService<E>, id: string, size: number) {
    const token = proto[PVK].generateId();
    try {
      const chunks = proto.Query('_FileChunk').equalTo('token', id).sort({ start: 1 }).find({ master: true });
      let end = 0;
      for await (const chunk of chunks) {
        const start = chunk.get('start');
        const chunkEnd = chunk.get('end');
        if (start !== end || !_.isNumber(chunkEnd) || chunkEnd <= end || chunkEnd > size ||
          !_.isString(chunk.get('base64'))) throw Error('Corrupted file data');
        await proto.Query('_FileChunk').insert({
          token,
          start,
          end: chunkEnd,
          size: chunk.get('size'),
          base64: chunk.get('base64'),
        }, { master: true });
        end = chunkEnd;
      }
      if (end !== size) throw Error('Corrupted file data');
      return { _id: token, size };
    } catch (error) {
      try {
        await this.destroy(proto, token);
      } catch (cleanupError) {
        throw new AggregateError([error, cleanupError], 'File duplication failed and cleanup failed');
      }
      throw error;
    }
  }

  async destroy<E>(proto: ProtoService<E>, token: string) {
    await proto.Query('_FileChunk').equalTo('token', token).deleteMany({ master: true });
  }
};

export default DatabaseFileStorage;