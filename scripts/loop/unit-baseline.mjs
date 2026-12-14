export function evaluateUnitBaseline(headRun, baseRun) {
  const headFailed = new Set(headRun.failedFiles ?? []);
  const headPassed = new Set(headRun.passedFiles ?? []);
  const headTouched = new Set(headRun.touchedFiles ?? [...headFailed, ...headPassed]);
  const baseFailed = new Set(baseRun.failedFiles ?? []);
  const basePassed = new Set(baseRun.passedFiles ?? []);
  const baseTouched = new Set(baseRun.touchedFiles ?? [...baseFailed, ...basePassed]);
  const headNotRun = headRun.notRunFiles ?? [];
  const notRunPhrase =
    headNotRun.length > 0
      ? `; na (live stack not available): ${headNotRun.slice(0, 12).join(', ')}${headNotRun.length > 12 ? '…' : ''}`
      : '';

  const regressions = [...basePassed].filter((f) => headFailed.has(f));
  if (regressions.length > 0) {
    return {
      status: 'fail',
      evidence: `tests passed on base but fail on head: ${regressions.join(', ')}`,
    };
  }

  const newFailures = [...headFailed].filter((f) => !baseFailed.has(f));
  if (newFailures.length > 0) {
    return {
      status: 'fail',
      evidence: `new failing test files vs base: ${newFailures.join(', ')}`,
    };
  }

  const notRunOnHead = [...baseTouched].filter((f) => !headTouched.has(f));
  if (notRunOnHead.length > 0) {
    return {
      status: 'fail',
      evidence: `tests that ran on base did not run on head: ${notRunOnHead.join(', ')}`,
    };
  }

  if (headFailed.size > 0) {
    return {
      status: 'pass',
      evidence: `baseline failures unchanged (${headFailed.size} file(s))${notRunPhrase}`,
    };
  }

  return { status: 'pass', evidence: `all tests passed${notRunPhrase}` };
}