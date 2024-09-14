export class RateLimiter {
  private tokens: number;
  private lastRefilled: number;

  constructor(
    private maxTokens: number,
    private refillRate: number,
    private refillInterval: number = 1000
  ) {
    this.tokens = maxTokens;
    this.lastRefilled = Date.now();
  }

  async waitForToken(): Promise<void> {
    this.refillTokens();
    if (this.tokens > 0) {
      this.tokens--;
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      const checkInterval = setInterval(() => {
        this.refillTokens();
        if (this.tokens > 0) {
          this.tokens--;
          clearInterval(checkInterval);
          resolve();
        }
      }, this.refillInterval);
    });
  }

  private refillTokens(): void {
    const now = Date.now();
    const timePassed = now - this.lastRefilled;
    const refillAmount = Math.floor(timePassed / this.refillInterval) * this.refillRate;
    this.tokens = Math.min(this.maxTokens, this.tokens + refillAmount);
    this.lastRefilled = now;
  }
}
