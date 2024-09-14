import { config } from '../config/config';

export class RetryError extends Error {
  constructor(
    message: string,
    public attempts: number
  ) {
    super(message);
    this.name = 'RetryError';
  }
}

export async function retry<T>(
  fn: () => Promise<T>,
  maxAttempts: number = config.maxRetryAttempts,
  delay: number = config.retryDelay
): Promise<T> {
  let lastError: Error | null = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (error: unknown) {
      if (error instanceof Error) {
        lastError = error;
        console.warn(`Attempt ${attempt} failed: ${error.message}`);
      } else {
        lastError = new Error('An unknown error occurred');
        console.warn(`Attempt ${attempt} failed: Unknown error`);
      }

      if (attempt < maxAttempts) {
        console.log(`Retrying in ${delay}ms...`);
        await new Promise((resolve) => setTimeout(resolve, delay));
        delay *= 2; // Exponential backoff
      }
    }
  }

  throw new RetryError(`Max retry attempts (${maxAttempts}) reached`, maxAttempts);
}
