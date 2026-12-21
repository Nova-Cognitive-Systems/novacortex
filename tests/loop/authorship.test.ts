import { afterEach, describe, expect, it } from 'vitest';
import { BOT_EMAIL, BOT_NAME, type GitRepo, evidenceText, makeRepo, runScript } from './fixture-repo.js';

const repos: GitRepo[] = [];

afterEach(() => {
  while (repos.length) repos.pop()?.cleanup();
});

function repo(): GitRepo {
  const created = makeRepo();
  repos.push(created);
  return created;
}

function authorship(dir: string) {
  return runScript('scripts/loop/check-authorship.mjs', ['--repo', dir, '--base', 'main']);
}

describe('authorship', () => {
  it('is red when a commit uses a foreign email', () => {
    const fixture = repo();
    fixture.branch();
    fixture.write('notes.txt', 'synthetic\n');
    fixture.commit('note', {
      GIT_AUTHOR_NAME: 'Other Person',
      GIT_AUTHOR_EMAIL: 'other@example.com',
      GIT_COMMITTER_NAME: 'Other Person',
      GIT_COMMITTER_EMAIL: 'other@example.com',
    });

    const result = authorship(fixture.dir);
    expect(result.json, result.stderr).toMatchObject({
      name: 'authorship',
      status: 'fail',
      durationMs: expect.any(Number),
    });
    expect(result.code).toBe(1);
    expect(evidenceText(result.json)).toMatch(/other@example\.com/);
    expect(evidenceText(result.json)).not.toMatch(/ghp_/);
  });

  it('is red when the committer email is foreign', () => {
    const fixture = repo();
    fixture.branch();
    fixture.write('notes.txt', 'synthetic\n');
    fixture.commit('note', {
      GIT_AUTHOR_NAME: BOT_NAME,
      GIT_AUTHOR_EMAIL: BOT_EMAIL,
      GIT_COMMITTER_NAME: 'Other Person',
      GIT_COMMITTER_EMAIL: 'committer@example.com',
    });

    const result = authorship(fixture.dir);
    expect(result.json, result.stderr).toMatchObject({ name: 'authorship', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/committer@example\.com/);
  });

  it('is red when the message contains a Co-authored-by line', () => {
    const fixture = repo();
    fixture.branch();
    fixture.write('notes.txt', 'synthetic\n');
    fixture.commit(`note\n\nCo-authored-by: Other Person <other@example.com>\n`);

    const result = authorship(fixture.dir);
    expect(result.json, result.stderr).toMatchObject({ name: 'authorship', status: 'fail' });
    expect(result.code).toBe(1);
    expect(evidenceText(result.json)).toMatch(/Co-authored-by/i);
  });

  it('passes for a Nova-DevBot commit with no co-author trailer', () => {
    const fixture = repo();
    fixture.branch();
    fixture.write('notes.txt', 'synthetic\n');
    fixture.commit('test(P0.8): note');

    const result = authorship(fixture.dir);
    expect(result.json, result.stderr).toMatchObject({
      name: 'authorship',
      status: 'pass',
      durationMs: expect.any(Number),
    });
    expect(result.code).toBe(0);
  });

  it('round2: a trailer hidden behind control characters is still red', () => {
    const fixture = repo();
    fixture.branch();
    fixture.write('notes.txt', 'synthetic\n');
    const email = BOT_EMAIL;
    const message = `note\n\x1eCo-authored-by: Someone Else <someone@example.com>\x1f${BOT_NAME}\x1f${email}\x1f${BOT_NAME}\x1f${email}\x1fclean\n`;
    fixture.commit(message);
    const result = authorship(fixture.dir);
    expect(result.json, result.stderr).toMatchObject({ name: 'authorship', status: 'fail' });
    expect(result.code).toBe(1);
    expect(evidenceText(result.json)).toMatch(/Co-authored-by/i);
  });

  it('round3: a co-author trailer with a space before the colon is red', () => {
    const fixture = repo();
    fixture.branch();
    fixture.write('notes.txt', 'synthetic\n');
    fixture.commit('note\n\nCo-authored-by : A B <a@example.com>\n');
    const result = authorship(fixture.dir);
    expect(result.json, result.stderr).toMatchObject({ name: 'authorship', status: 'fail' });
    expect(result.code).toBe(1);
    expect(evidenceText(result.json)).toMatch(/Co-authored-by/i);
  });

  it('is red when a co-author line is indented', () => {
    const fixture = repo();
    fixture.branch();
    fixture.write('notes.txt', 'synthetic\n');
    fixture.commit('note\n\n  co-authored-by : A B <a@example.com>\n');
    const result = authorship(fixture.dir);
    expect(result.json, result.stderr).toMatchObject({ name: 'authorship', status: 'fail' });
    expect(result.code).toBe(1);
    expect(evidenceText(result.json)).toMatch(/Co-authored-by/i);
  });

  it('r2: a co-author line after a non-breaking space is red', () => {
    const fixture = repo();
    fixture.branch();
    fixture.write('notes.txt', 'synthetic\n');
    fixture.commit(`note\n\n\u00A0co-authored-by: A B <a@example.com>\n`);
    const result = authorship(fixture.dir);
    expect(result.json, result.stderr).toMatchObject({ name: 'authorship', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/Co-authored-by/i);
  });

  it('r2: a co-author line after punctuation is red', () => {
    const fixture = repo();
    fixture.branch();
    fixture.write('notes.txt', 'synthetic\n');
    fixture.commit('note\n\n;co-authored-by: A B <a@example.com>\n');
    const result = authorship(fixture.dir);
    expect(result.json, result.stderr).toMatchObject({ name: 'authorship', status: 'fail' });
    expect(evidenceText(result.json)).toMatch(/Co-authored-by/i);
  });
});
