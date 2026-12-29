/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import {Audit} from '../../audits/audit.js';

export class NamedExportAudit extends Audit {
  static get meta() {
    return {
      id: 'named-export-audit',
      title: 'Valid Audit',
      failureTitle: 'Valid failing Audit',
      description: 'Valid-sounding description',
      requiredArtifacts: ['HTML'],
    };
  }

  static audit() {}
}
