export interface WorkerLogger {
  info(message: string): void;
  error(message: string): void;
}

export interface StartWorkerOptions {
  readonly logger?: WorkerLogger;
  readonly handleSignals?: boolean;
  readonly keepAlive?: boolean;
  readonly onStop?: () => void | Promise<void>;
}

export interface WorkerLifecycle {
  readonly running: boolean;
  stop(): Promise<void>;
}

const defaultLogger: WorkerLogger = {
  info: (message) => {
    process.stdout.write(`[arkebraid-worker] ${message}\n`);
  },
  error: (message) => {
    process.stderr.write(`[arkebraid-worker] ${message}\n`);
  },
};

/**
 * P1.1 worker lifecycle skeleton.
 *
 * It intentionally performs no polling, lease acquisition, notification
 * delivery or domain work. It only stays alive until SIGINT/SIGTERM and
 * exposes an idempotent stop operation for later lifecycle integration.
 */
export function startWorker(options: StartWorkerOptions = {}): WorkerLifecycle {
  const logger = options.logger ?? defaultLogger;
  const handleSignals = options.handleSignals ?? true;
  const keepAlive = options.keepAlive ?? true;

  let stopPromise: Promise<void> | null = null;
  let keepAliveTimer: NodeJS.Timeout | undefined;
  let signalListener: ((signal: NodeJS.Signals) => void) | undefined;

  const removeSignalListeners = (): void => {
    if (signalListener !== undefined) {
      process.removeListener('SIGINT', signalListener);
      process.removeListener('SIGTERM', signalListener);
      signalListener = undefined;
    }
  };

  const stop = (): Promise<void> => {
    if (stopPromise === null) {
      logger.info('stop requested (lifecycle skeleton)');

      if (keepAliveTimer !== undefined) {
        clearInterval(keepAliveTimer);
        keepAliveTimer = undefined;
      }

      removeSignalListeners();

      stopPromise = Promise.resolve().then(() => options.onStop?.());
    }

    return stopPromise;
  };

  if (handleSignals) {
    signalListener = (signal: NodeJS.Signals): void => {
      logger.info(`received ${signal}; stopping lifecycle skeleton`);
      void stop().catch(() => {
        logger.error('worker shutdown failed');
        process.exitCode = 1;
      });
    };

    process.once('SIGINT', signalListener);
    process.once('SIGTERM', signalListener);
  }

  if (keepAlive) {
    keepAliveTimer = setInterval(() => {}, 60_000);
  }

  logger.info('worker started (lifecycle skeleton)');

  return {
    get running() {
      return stopPromise === null;
    },
    stop,
  };
}
