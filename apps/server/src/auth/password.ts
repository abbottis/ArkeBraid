import { randomBytes } from 'node:crypto';
import argon2 from 'argon2';
import { passwordSchema } from '@arkebraid/contracts';

export const PASSWORD_POLICY = {
  memoryCost: 65_536,
  timeCost: 3,
  parallelism: 1,
  maxConcurrent: 2,
} as const;

const MAX_QUEUED_OPERATIONS = 8;

export class PasswordOperationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PasswordOperationError';
  }
}

export class PasswordCapacityError extends Error {
  readonly code = 'PASSWORD_CAPACITY_EXCEEDED';

  constructor() {
    super('password operation capacity exceeded');
    this.name = 'PasswordCapacityError';
  }
}

let activeOperations = 0;
const waitingOperations: Array<() => void> = [];
let dummyHash: string | undefined;

function acquirePasswordSlot(): Promise<void> {
  if (
    waitingOperations.length === 0 &&
    activeOperations < PASSWORD_POLICY.maxConcurrent
  ) {
    activeOperations += 1;
    return Promise.resolve();
  }
  if (waitingOperations.length >= MAX_QUEUED_OPERATIONS) {
    throw new PasswordCapacityError();
  }
  return new Promise<void>((resolve) => {
    waitingOperations.push(() => {
      activeOperations += 1;
      resolve();
    });
  });
}

function releasePasswordSlot(): void {
  const next = waitingOperations.shift();
  activeOperations -= 1;
  if (next !== undefined) {
    // Transfer the slot directly to the next waiter. The decrement and
    // increment happen synchronously, so no free slot is observable between
    // them and the concurrency limit cannot be exceeded.
    next();
  }
}

async function withPasswordSlot<T>(operation: () => Promise<T>): Promise<T> {
  await acquirePasswordSlot();
  try {
    return await operation();
  } finally {
    releasePasswordSlot();
  }
}

function validatePassword(password: string): void {
  if (typeof password !== 'string') {
    throw new PasswordOperationError('password must be a string');
  }
  const result = passwordSchema.safeParse(password);
  if (!result.success) {
    throw new PasswordOperationError(
      'password does not meet the password policy',
    );
  }
}

export async function hashPassword(password: string): Promise<string> {
  validatePassword(password);
  return withPasswordSlot(() =>
    argon2.hash(password, {
      type: argon2.argon2id,
      memoryCost: PASSWORD_POLICY.memoryCost,
      timeCost: PASSWORD_POLICY.timeCost,
      parallelism: PASSWORD_POLICY.parallelism,
    }),
  );
}

export async function preparePasswordVerifier(): Promise<void> {
  if (dummyHash !== undefined) {
    return;
  }
  const randomPassword = randomBytes(32).toString('base64url');
  dummyHash = await hashPassword(randomPassword);
}

export async function verifyPassword(
  hash: string | undefined,
  password: string,
): Promise<boolean> {
  validatePassword(password);
  const effectiveHash = hash ?? dummyHash;
  if (effectiveHash === undefined) {
    return false;
  }
  try {
    return await withPasswordSlot(() => argon2.verify(effectiveHash, password));
  } catch (error) {
    if (error instanceof PasswordCapacityError) {
      throw error;
    }
    return false;
  }
}
