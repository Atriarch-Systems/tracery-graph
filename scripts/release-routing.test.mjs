import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Evaluator, Lexer, Parser, data } from '@actions/expressions';
import { parse } from 'yaml';

const { jobs } = parse(readFileSync(new URL('../.github/workflows/release.yaml', import.meta.url), 'utf8'));
const expressions = new Map();

// Use the real job expressions, including the hyphenated job names. The runner
// provides cancelled() and applies an implicit success() for plain conditions.
function evaluate(source, context, cancelled = false) {
  const expression = source.trim().replace(/^\$\{\{|\}\}$/g, '')
    .replace(/cancelled\(\)/g, String(cancelled)).trim();
  if (!expressions.has(expression)) {
    const { tokens } = new Lexer(expression).lex();
    expressions.set(expression, new Parser(tokens, ['needs', 'vars', 'github', 'inputs'], []).parse());
  }
  const values = JSON.parse(JSON.stringify(context), data.reviver);
  return new Evaluator(expressions.get(expression), values).evaluate().coerceString();
}

function eligible(job, context, cancelled) {
  const { needs, if: condition } = jobs[job];
  if (!condition.includes('cancelled()') &&
      (cancelled || !needs.every(name => context.needs[name].result === 'success'))) return false;
  return evaluate(condition, context, cancelled) === 'true';
}

function simulate({ event, optIn, shadow, provenance, transport, mode, outcome, tag }) {
  const push = event === 'tag';
  const publish = event !== 'validate';
  const cancelled = outcome === 'cancel';
  const scenario = JSON.stringify({ event, optIn, shadow, provenance, transport, mode, outcome, tag });
  const needs = {};
  const context = {
    vars: { TRACERY_RELIQUARY: String(shadow), TRACERY_RELIQUARY_RELEASE: String(optIn), RELIQUARY_NPM_TAG: tag },
    github: { event_name: push ? 'push' : 'workflow_dispatch', ref: push ? 'refs/tags/v0.1.7' : 'refs/heads/main' },
    inputs: push ? {} : { operation: event, npm_provenance: provenance },
    needs,
  };
  const gate = name => eligible(name, context, cancelled);
  const result = (selected, failure) => !selected ? 'skipped' : outcome === failure ? 'failure' : 'success';
  needs.prepare = { result: 'success', outputs: {
    reliquary: evaluate(jobs.prepare.outputs.reliquary, context), publish: String(publish),
  } };
  needs.validate = { result: result(true, 'bad-validation') };
  needs.containers = { result: result(true, 'containers-failed') };
  const validated = !['cancel', 'bad-validation', 'containers-failed'].includes(outcome);
  const staging = gate('reliquary-plan');
  assert.equal(staging, validated && (publish ? optIn : shadow), scenario);
  const betaStep = jobs.validate.steps.find(step => step.run?.includes('node scripts/release-beta.mjs'));
  assert.equal(evaluate(betaStep.if, context) === 'true', !publish && shadow && tag === 'beta', scenario);
  if (staging) {
    const selected = evaluate(jobs['reliquary-plan'].env.RELIQUARY_NPM_TAG, context);
    assert.equal(selected, publish ? 'latest' : tag, scenario);
  }
  needs['reliquary-plan'] = { result: result(staging, 'plan-failed'), outputs: staging ? {
    mode, transport, eligible: String(outcome !== 'held'), plan_hash: outcome === 'missing-hash' ? '' : 'b'.repeat(64),
  } : {} };

  const matching = provenance ? transport === 'github' && mode !== 'preview' :
    transport === 'npm' && mode === 'automatic';
  const validPlan = matching && !['plan-failed', 'missing-hash', 'held'].includes(outcome);
  const allowed = publish && validated && (!optIn || validPlan);
  assert.equal(gate('preflight'), allowed, scenario);
  needs.preflight = { result: result(allowed, 'preflight-failed') };
  for (const [job, selected] of [['publish-npm', !optIn], ['publish-reliquary', optIn]]) {
    const run = gate(job);
    assert.equal(run, allowed && selected && outcome !== 'preflight-failed', scenario);
    needs[job] = { result: result(run, 'publisher-failed') };
  }
  assert.equal(gate('publish'), allowed && !['preflight-failed', 'publisher-failed'].includes(outcome), scenario);
  // Never release Docker or GitHub if both npm jobs somehow ran.
  needs['publish-npm'].result = needs['publish-reliquary'].result = 'success';
  assert.equal(gate('publish'), false, scenario);
}

test('both publication routes depend on the same repository-level switch before preflight', () => {
  const step = jobs.prepare.steps.find(step => step.id === 'context');
  assert.equal(step.run, 'node scripts/release-context.mjs');
  assert.equal(step.env.TRACERY_PUBLIC_NPM_ENABLED, '${{ vars.TRACERY_PUBLIC_NPM_ENABLED }}');
  assert.equal(jobs.prepare.outputs.publish, '${{ steps.context.outputs.publish }}');
  for (const job of ['publish-npm', 'publish-reliquary', 'publish']) {
    assert.ok(jobs[job].needs.includes('prepare'));
    assert.ok(jobs[job].needs.includes('preflight'));
  }
});

test('release uses exactly one verified npm path and never falls back on failure', () => {
  const bool = [false, true];
  const outcomes = ['ok', 'cancel', 'bad-validation', 'containers-failed', 'plan-failed',
    'missing-hash', 'held', 'preflight-failed', 'publisher-failed'];
  for (const event of ['validate', 'publish', 'tag']) {
    for (const optIn of bool) for (const shadow of bool) for (const tag of ['beta', 'latest']) {
      for (const provenance of event === 'tag' ? [undefined] : bool) {
        for (const transport of ['github', 'npm']) for (const mode of ['preview', 'manual', 'automatic']) {
          for (const outcome of outcomes) simulate({ event, optIn, shadow, provenance, transport, mode, outcome, tag });
        }
      }
    }
  }
});

test('staging and release are isolated and legacy credentials stay out of the Reliquary jobs', () => {
  for (const [name, environment] of [['reliquary-plan', 'tracery-staging'], ['publish-reliquary', 'tracery-public']]) {
    const job = jobs[name];
    assert.equal(job.environment, environment);
    assert.deepEqual(job.permissions, { contents: 'read', 'id-token': 'write' });
    assert.doesNotMatch(JSON.stringify(job), /secrets\.|NPMJS_TOKEN|RELIQUARY_TOKEN|NODE_AUTH_TOKEN/);
    const checkout = job.steps.find(step => step.uses?.startsWith('actions/checkout@'));
    assert.equal(checkout.with['persist-credentials'], false);
  }
  const staging = jobs['reliquary-plan'];
  const publisher = jobs['publish-reliquary'];
  for (const field of ['plan_hash', 'mode', 'eligible', 'transport']) {
    assert.equal(staging.outputs[field], '$' + '{{ steps.preview.outputs.' + field + ' }}');
  }
  assert.equal(publisher.env.RELIQUARY_PLAN_HASH, '$' + '{{ needs.reliquary-plan.outputs.plan_hash }}');
});
