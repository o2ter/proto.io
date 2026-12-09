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
import path from 'path';
import fs from 'fs/promises';
import { ProtoService } from '../../../server/proto';
import { FileStorageOptions } from '../base';
import { FileChunkStorageBase } from '../base/chunk';

export class FileSystemStorage extends FileChunkStorageBase<string> {

  volumn: string;

  constructor(volumn: string, options: FileStorageOptions = {}) {
      super(options);
    this.volumn = volumn;
  }

  async createChunk<E>(proto: ProtoService<E>, token: string, start: number, end: number, compressed: Buffer) {
    const directory = path.resolve(this.volumn, token);
    try {
      await fs.mkdir(directory, { recursive: true });
    } catch { }
    await fs.writeFile(path.join(directory, `${start}.chunk`), compressed);
  }

  async* listChunks<E>(proto: ProtoService<E>, token: string, start?: number, end?: number) {
    const directory = path.resolve(this.volumn, token);
    const files = _.filter(await fs.readdir(directory), x => !!x.match(/^\d+\.chunk$/));
    const chunks = files.map(file => ({
      start: parseInt(file.slice(0, -6)),
      file: path.resolve(directory, file),
      name: file,
    })).sort((a, b) => a.start - b.start);
    const canonical = chunks.every(chunk => chunk.name === `${chunk.start}.chunk`);
    const bounded = canonical && end !== undefined && Number.isSafeInteger(end) && end > 0 &&
      (start === undefined || Number.isSafeInteger(start) && start >= 0 && start < end);
    let low = 0;
    if (bounded) {
      let high = chunks.length;
      while (low < high) {
        const middle = Math.floor((low + high) / 2);
        if (chunks[middle].start < (start ?? 0)) low = middle + 1;
        else high = middle;
      }
      if (low > 0) low--;
    }
    for (let i = low; i < chunks.length; i++) {
      const chunk = chunks[i];
      if (bounded && chunk.start >= end) break;
      yield { start: chunk.start, file: chunk.file };
    }
  }

  async readChunk<E>(proto: ProtoService<E>, file: string) {
    return fs.readFile(file);
  }

  protected async copyChunk<E>(proto: ProtoService<E>, file: string, token: string, start: number) {
    const directory = path.resolve(this.volumn, token);
    await fs.mkdir(directory, { recursive: true });
    await fs.copyFile(file, path.join(directory, `${start}.chunk`));
  }

  async destroy<E>(proto: ProtoService<E>, token: string) {
    const directory = path.resolve(this.volumn, token);
    await fs.rm(directory, { recursive: true, force: true });
  }
};

export default FileSystemStorage;