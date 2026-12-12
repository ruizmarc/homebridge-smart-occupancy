import type { Logging } from 'homebridge';

export type ContextLogger = Pick<Logging, 'debug' | 'info' | 'warn' | 'error'>;

export interface LogContext {
  platform?: string;
  sensor?: string;
  switchType?: string;
  switchName?: string;
}

function formatContext(context: LogContext): string {
  const labels: string[] = [];

  if (context.platform) {
    labels.push(`platform="${context.platform}"`);
  }
  if (context.sensor) {
    labels.push(`sensor="${context.sensor}"`);
  }
  if (context.switchType) {
    labels.push(`switchType="${context.switchType}"`);
  }
  if (context.switchName) {
    labels.push(`switch="${context.switchName}"`);
  }

  return `[${labels.join(' ')}]`;
}

type LogArguments = Parameters<Logging['info']>;

function writeLog(logger: Logging, level: keyof ContextLogger, prefix: string, [message, ...parameters]: LogArguments): void {
  logger[level](`${prefix} ${message}`, ...parameters);
}

/** Adds consistent platform, sensor, or switch context to every log message. */
export function createContextLogger(logger: Logging, context: LogContext): ContextLogger {
  const prefix = formatContext(context);
  return {
    debug: (...args) => writeLog(logger, 'debug', prefix, args),
    info: (...args) => writeLog(logger, 'info', prefix, args),
    warn: (...args) => writeLog(logger, 'warn', prefix, args),
    error: (...args) => writeLog(logger, 'error', prefix, args),
  };
}


