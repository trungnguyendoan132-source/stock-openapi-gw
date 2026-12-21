/**
 * Giãn nhịp gọi API theo khóa (user/endpoint): DNSE giới hạn tần suất theo tài khoản,
 * nên mọi cuộc gọi phải cách cuộc trước gapMs — tới cùng lúc thì xếp hàng, không bao giờ song song.
 */
export class TrGate {
  private readonly gapMs: number;
  private readonly tails = new Map<string, Promise<void>>();

  constructor(gapMs: number) {
    this.gapMs = gapMs;
  }

  async run<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.tails.get(key) ?? Promise.resolve();
    let release!: () => void;
    const mine = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = prev.then(() => mine);
    this.tails.set(key, tail);
    await prev;
    try {
      return await fn();
    } finally {
      setTimeout(() => {
        release();
        if (this.tails.get(key) === tail) this.tails.delete(key);
      }, this.gapMs);
    }
  }
}
