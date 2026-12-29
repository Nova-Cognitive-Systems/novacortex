/**
 * Gate for the tests that read a pinned model from the temp directory.
 *
 * Those tests download the files when they are missing. With
 * NOVACORTEX_TEST_MODEL_DOWNLOAD=off a request to the model host is refused
 * instead, so a run that was meant to use cached files fails with a clear
 * message and does not start a download of several hundred megabytes. Without
 * the variable nothing changes.
 *
 * tests/model-network.setup.ts installs it for every test file.
 */

export const MODEL_DOWNLOAD_ENV = 'NOVACORTEX_TEST_MODEL_DOWNLOAD';

const MODEL_HOSTS = ['huggingface.co', 'hf.co'];

export function isModelHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return MODEL_HOSTS.some((name) => host === name || host.endsWith(`.${name}`));
}

export function modelDownloadOff(env: NodeJS.ProcessEnv = process.env): boolean {
  return (env[MODEL_DOWNLOAD_ENV] ?? '').trim().toLowerCase() === 'off';
}

function requestUrl(input: unknown): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.href;
  if (typeof input === 'object' && input !== null && 'url' in input) return String((input as { url: unknown }).url);
  return '';
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}

/** A fetch that refuses the model host and passes every other request on. */
export function refuseModelHost(inner: typeof fetch): typeof fetch {
  return (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const url = requestUrl(input);
    if (isModelHost(hostOf(url))) {
      throw new Error(
        `${MODEL_DOWNLOAD_ENV}=off: this test run must not download model files (${url}). ` +
        'Fill the temp directory first with: node scripts/ci/test-models.mjs fetch',
      );
    }
    return inner(input, init);
  }) as typeof fetch;
}
