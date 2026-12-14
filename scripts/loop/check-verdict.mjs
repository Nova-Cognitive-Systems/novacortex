import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadTicket, makeResult, runCli } from './lib.mjs';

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
  const verdicts = loadVerdicts(args.verdicts);
  let ticketId = args.ticket;
  if (!ticketId) {
    const found = verdicts.find((item) => item && !item.__invalid && item.ticket);
    ticketId = found?.ticket;
  }
  if (!ticketId) {
    return {
      ...makeResult('verdict', 'fail', 'verdicts not available', started),
      approved: false,
    };
  }
  const schema = JSON.parse(readFileSync(SCHEMA_PATH, 'utf8'));
  const ticket = loadTicket(args.repo || process.cwd(), ticketId, args.brief);
  const stages = requiredStages(ticket.front);
  const problems = [];
  const byStage = new Map();
  for (const verdict of verdicts) {
    if (verdict.__invalid) {
      problems.push(`invalid JSON ${verdict.__invalid}`);
      continue;
    }
    const schemaErrors = validate(verdict, schema, '');
    for (const error of schemaErrors) {
      if (error.includes('evidence') && error.includes('empty')) problems.push(`${error} (finding without evidence)`);
      else problems.push(error);
    }
    if (verdict.headSha && verdict.headSha !== sha) problems.push(`verdict stage ${verdict.stage} is for another sha`);
    if (args.pr != null && verdict.pr != null && String(verdict.pr) !== String(args.pr)) {
      problems.push(`verdict pr ${verdict.pr} does not match`);
    }
    if (verdict.ticket && verdict.ticket !== ticketId) problems.push(`verdict ticket ${verdict.ticket} does not match`);
    if (verdict.stage) {
      if (byStage.has(verdict.stage)) problems.push(`duplicate stage ${verdict.stage}`);
      else byStage.set(verdict.stage, verdict);
    }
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
  if (unique.length) {
    return {
      ...makeResult('verdict', 'fail', unique.join('; '), started),
      approved: false,
    };
  }
  return {
    ...makeResult('verdict', 'pass', `approved for ${sha} (${stages.join(', ')})`, started),
    approved: true,
  };
}

runCli(import.meta.url, runVerdict);
