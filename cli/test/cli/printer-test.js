/**
 * @license
 * Copyright 2016 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'assert/strict';
import fs from 'fs';
import path from 'path';

import * as jestMock from 'jest-mock';

import {readJson} from '../../../core/test/test-utils.js';
import * as Printer from '../../printer.js';

const sampleResults = readJson('../../../core/test/results/sample_v2.json', import.meta);

describe('Printer', () => {
  it('accepts valid output paths', () => {
    const path = '/path/to/output';
    assert.equal(Printer.checkOutputPath(path), path);
  });

  it('rejects invalid output paths', () => {
    const path = /** @type {any} */ (undefined);
    assert.notEqual(Printer.checkOutputPath(path), path);
  });

  it('waits for stdout to finish writing before resolving', async () => {
    let finished = false;
    const write = jestMock.spyOn(process.stdout, 'write').mockImplementation((...args) => {
      const callback = args.at(-1);
      setImmediate(() => {
        finished = true;
        if (typeof callback === 'function') callback();
      });
      return false;
    });

    try {
      await Printer.write('{}', 'json', 'stdout');
      assert.equal(finished, true);
      assert.equal(write.mock.calls[0][0], '{}\n');
    } finally {
      write.mockRestore();
    }
  });

  it('writes file for results', () => {
    const path = './.test-file.json';
    const report = JSON.stringify(sampleResults);
    return Printer.write(report, 'json', path).then(_ => {
      const fileContents = fs.readFileSync(path, 'utf8');
      assert.ok(/lighthouseVersion/gim.test(fileContents));
      fs.unlinkSync(path);
    });
  });

  it('throws for invalid paths', () => {
    const path = '//#@.json';
    const report = JSON.stringify(sampleResults);
    return assert.rejects(Printer.write(report, 'html', path));
  });

  it('returns output modes', () => {
    const modes = Printer.getValidOutputOptions();
    assert.ok(Array.isArray(modes));
    assert.ok(modes.length > 1);
    modes.forEach(mode => {
      assert.strictEqual(typeof mode, 'string');
    });
  });

  it('creates missing directories when writing to file', () => {
    const dirPath = './non/existent/directory/.test-file.json';
    const report = JSON.stringify(sampleResults);
    const dir = path.dirname(dirPath);
    if (fs.existsSync(dir)) {
      fs.rmSync(dir, {recursive: true});
    }
    return Printer.write(report, 'json', dirPath).then(_ => {
      assert.ok(fs.existsSync(dir), `Directory ${dir} should exist now`);
      const fileContents = fs.readFileSync(dirPath, 'utf8');
      assert.ok(/lighthouseVersion/gim.test(fileContents));
      fs.unlinkSync(dirPath);
      fs.rmSync(dir, {recursive: true});
    });
  });
});
