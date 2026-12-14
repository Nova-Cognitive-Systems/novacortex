import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadTicket, makeResult, resolveBase, runCli, ticketFromBranch } from './lib.mjs';

const SCHEMA_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), 'verdict.schema.json');

function validate(value, schema, at) {
  const errors = [];
  if (!schema) return errors;
  if (schema.enum && !schema.enum.includes(value)) {
    errors.push(`${at} must be one of ${schema.enum.join(', ')}`);
    return errors;
  }
  if (schema.type === 'object') {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      errors.push(`${at} must be an object`);
      return errors;
    }
    for (const key of schema.required ?? []) {
      if (!Object.prototype.hasOwnProperty.call(value, key)) errors.push(`${at}.${key} is required`);
    }
    if (schema.additionalProperties === false) {
      const allowed = new Set(Object.keys(schema.properties ?? {}));
      for (const key of Object.keys(value)) {
        if (!allowed.has(key)) errors.push(`${at}.${key} is not allowed`);
      }
    }
    for (const [key, prop] of Object.entries(schema.properties ?? {})) {
      if (Object.prototype.hasOwnProperty.call(value, key)) {
        errors.push(...validate(value[key], prop, `${at}.${key}`));
      }
    }
    return errors;
  }
  if (schema.type === 'array') {
    if (!Array.isArray(value)) {
      errors.push(`${at} must be an array`);
      return errors;
    }
    value.forEach((item, index) => errors.push(...validate(item, schema.items, `${at}[${index}]`)));
    return errors;
  }
  if (schema.type === 'string') {
    if (typeof value !== 'string') errors.push(`${at} must be a string`);
    else {
      if (schema.minLength && value.length < schema.minLength) errors.push(`${at} evidence is empty`.includes('evidence') && at.endsWith('evidence') ? `${at} evidence is empty` : `${at} is empty`);
      if (schema.minLength && value.length < schema.minLength && !errors.some((item) => item.includes(at))) {
        errors.push(`${at} is empty`);
      }
      if (schema.pattern && !new RegExp(schema.pattern).test(value)) errors.push(`${at} does not match`);
    }
    return errors;
  }
  if (schema.type === 'integer' || schema.type === 'number') {
    if (typeof value !== 'number' || Number.isNaN(value)) errors.push(`${at} must be a number`);
    else if (schema.type === 'integer' && !Number.isInteger(value)) errors.push(`${at} must be an integer`);
    else if (schema.minimum != null && value < schema.minimum) errors.push(`${at} is below minimum`);
    return errors;
  }
  if (schema.type === 'boolean') {
    if (typeof value !== 'boolean') errors.push(`${at} must be a boolean`);
    return errors;
  }
  return errors;
}

function requiredStages(front) {
  if (Array.isArray(front.reviewStages) && front.reviewStages.length) return front.reviewStages;
  const stages = ['fast'];
  const size = String(front.size ?? '');
  const security = front.securityRelevant === true;
  if (size === 'M' || size === 'L' || security) stages.push('deep');
  if (size === 'L' || security) stages.push('second');
  return stages;
}

function loadVerdicts(dir) {
  if (!dir || !existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => name.endsWith('.json'))
    .sort()
    .map((name) => {
      try {
        return JSON.parse(readFileSync(path.join(dir, name), 'utf8'));
      } catch {
        return { __invalid: name };
      }
    });
}

export function runVerdict(args) {
  const started = Date.now();
  const sha = args.sha;
  if (!sha) throw new Error('--sha is required');
  if (!args.verdicts || !existsSync(args.verdicts)) {
    return {
      ...makeResult('verdict', 'fail', 'verdicts not available', started),
      approved: false,
    };
  }
  const repo = args.repo || process.cwd();
  const verdicts = loadVerdicts(args.verdicts);
  const ticketId = args.ticket || ticketFromBranch(repo);
  if (!ticketId) {
    return {
      ...makeResult('verdict', 'fail', 'ticket not available', started),
      approved: false,
    };
  }
  const schema = JSON.parse(readFileSync(SCHEMA_PATH, 'utf8'));
  const base = args.brief ? '' : resolveBase(repo, args.base);
  const ticket = loadTicket(repo, ticketId, args.brief, base);
  const stages = requiredStages(ticket.front);
  const problems = [];
  const ignored = [];
  const grouped = new Map();
  let order = 0;
  for (const verdict of verdicts) {
    if (verdict.__invalid) {
      ignored.push(`ignored unparsable ${verdict.__invalid}`);
      continue;
    }
    if (verdict.ticket && verdict.ticket !== ticketId) {
      problems.push(`verdict ticket ${verdict.ticket} does not match`);
      continue;
    }
    if (verdict.headSha && verdict.headSha !== sha) {
      ignored.push(`ignored ${verdict.stage || 'verdict'} for another sha`);
      continue;
    }
    if (args.pr != null && verdict.pr != null && String(verdict.pr) !== String(args.pr)) {
      problems.push(`verdict pr ${verdict.pr} does not match`);
    }
    const schemaErrors = validate(verdict, schema, '');
    const stage = typeof verdict.stage === 'string' ? verdict.stage : '';
    if (!stage) {
      ignored.push('ignored invalid verdict without a stage');
      continue;
    }
    const list = grouped.get(stage) ?? [];
    list.push({ verdict, errors: schemaErrors, order: order++ });
    grouped.set(stage, list);
  }
  const byStage = new Map();
  for (const [stage, list] of grouped) {
    list.sort((left, right) => {
      const round = Number(left.verdict.round ?? 1) - Number(right.verdict.round ?? 1);
      if (round !== 0) return round;
      return left.order - right.order;
    });
    const newest = list[list.length - 1];
    if (newest.errors.length) {
      if (!stages.includes(stage)) {
        ignored.push(`ignored invalid ${stage} round ${newest.verdict.round ?? 1}`);
        continue;
      }
      for (const error of newest.errors) {
        if (error.includes('evidence') && error.includes('empty')) problems.push(`${error} (finding without evidence)`);
        else problems.push(error);
      }
      continue;
    }
    for (const older of list.slice(0, -1)) {
      if (older.errors.length) ignored.push(`ignored invalid ${stage} round ${older.verdict.round ?? 1}`);
      else ignored.push(`ignored superseded ${stage} round ${older.verdict.round ?? 1}`);
    }
    byStage.set(stage, newest.verdict);
  }
  for (const verdict of byStage.values()) {
    if (Array.isArray(verdict.notes) || (typeof verdict.notes === 'string' && verdict.notes.split('\n').length > 5)) {
      problems.push('notes longer than 5 lines');
    }
    if (verdict.verdict === 'approve') {
      for (const finding of verdict.findings ?? []) {
        if (!finding || typeof finding !== 'object') continue;
        if (finding.severity === 'blocker' || finding.severity === 'major' || finding.blocking === true) {
          problems.push(`approve with an open ${finding.severity || 'blocker'}`);
        }
        if (!finding.evidence || String(finding.evidence).trim() === '') {
          problems.push(`finding ${finding.id || ''} without evidence`);
        }
      }
      const notes = typeof verdict.notes === 'string' ? verdict.notes.trim() : '';
      for (const [name, status] of Object.entries(verdict.checks ?? {})) {
        if (status === 'unverified' || status === 'fail') problems.push(`check ${name} is ${status}`);
        if (status === 'na' && !notes) problems.push(`check ${name} is na without a reason in notes`);
      }
    }
  }
  for (const stage of stages) {
    if (!byStage.has(stage)) problems.push(`missing required stage: ${stage}`);
    else if (byStage.get(stage).verdict !== 'approve') problems.push(`stage ${stage} is not approve`);
  }
  const unique = [...new Set(problems)];
  const extra = ignored.length ? `; ${ignored.join('; ')}` : '';
  if (unique.length) {
    return {
      ...makeResult('verdict', 'fail', `${unique.join('; ')}${extra}`, started),
      approved: false,
    };
  }
  return {
    ...makeResult('verdict', 'pass', `approved for ${sha} (${stages.join(', ')})${extra}`, started),
    approved: true,
  };
}

runCli(import.meta.url, runVerdict);
