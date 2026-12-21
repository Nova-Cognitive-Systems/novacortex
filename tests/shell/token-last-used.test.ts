import { describe, expect, it } from 'vitest';
import { TokenService } from '../../packages/shell/src/services/token-service.js';

const TOUCH = 'UPDATE tokens SET lastUsedAt';
const NO_CONFIG = { url: '', user: '', pass: '', namespace: '', database: '' };

/** Answers every query at once, except the lastUsedAt writes: those wait until the test lets them go. */
class SlowTouchDb {
  inFlight = 0;
  mostInFlight = 0;
  readonly written: Array<{ hash: string; now: string }> = [];
  private readonly waiting: Array<() => void> = [];

  async query<T = unknown>(sql: string, params: Record<string, unknown> = {}): Promise<T> {
    if (sql.startsWith('CREATE tokens')) return [[{ id: 'tokens:synthetic' }]] as T;
    if (!sql.startsWith(TOUCH)) return [[]] as T;
    this.inFlight += 1;
    this.mostInFlight = Math.max(this.mostInFlight, this.inFlight);
    await new Promise<void>((resolve) => this.waiting.push(resolve));
    this.inFlight -= 1;
    this.written.push({ hash: String(params['hash']), now: String(params['now']) });
    return [[]] as T;
  }

  /** Lets the writes that wait right now finish. Returns how many there were. */
  release(): number {
    const ready = this.waiting.splice(0);
    for (const go of ready) go();
    return ready.length;
  }
}

const tick = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

async function drain(db: SlowTouchDb): Promise<void> {
  for (let idle = 0; idle < 3; ) {
    idle = db.release() > 0 ? 0 : idle + 1;
    await tick();
  }
}

async function serviceWithToken(db: SlowTouchDb): Promise<{ service: TokenService; token: string }> {
  const service = new TokenService(db);
  await service.connect(NO_CONFIG);
  const { token } = await service.create({ template: 'admin-readonly', name: 'synthetic reader' });
  return { service, token };
}

describe('lastUsedAt writes of the token service', () => {
  it('keeps one write per token in flight and stores the newest time', async () => {
    const db = new SlowTouchDb();
    const { service, token } = await serviceWithToken(db);

    let newest: Date | undefined;
    for (let use = 0; use < 10; use += 1) {
      const record = await service.validate(token);
      expect(record).not.toBeNull();
      newest = record!.lastUsedAt;
    }
    await tick();
    expect(db.inFlight).toBe(1);

    await drain(db);
    expect(db.mostInFlight).toBe(1);
    expect(db.inFlight).toBe(0);
    expect(db.written.length).toBeGreaterThanOrEqual(1);
    expect(db.written.length).toBeLessThanOrEqual(2);
    expect(db.written[db.written.length - 1]!.now).toBe(newest!.toISOString());
  });

  it('writes for different tokens side by side', async () => {
    const db = new SlowTouchDb();
    const { service, token } = await serviceWithToken(db);
    const other = await service.create({ template: 'knowledge-ingest', name: 'synthetic writer' });

    await service.validate(token);
    await service.validate(other.token);
    await tick();
    expect(db.inFlight).toBe(2);

    await drain(db);
    expect(new Set(db.written.map((write) => write.hash)).size).toBe(2);
  });

  it('waits in close() until the writes in flight are done', async () => {
    const db = new SlowTouchDb();
    const { service, token } = await serviceWithToken(db);
    await service.validate(token);
    await tick();
    expect(db.inFlight).toBe(1);

    let closed = false;
    const closing = service.close().then(() => {
      closed = true;
    });
    await tick();
    expect(closed).toBe(false);

    await drain(db);
    await closing;
    expect(closed).toBe(true);
    expect(db.inFlight).toBe(0);
  });
});
