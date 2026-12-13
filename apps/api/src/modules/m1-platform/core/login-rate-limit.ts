import { Inject, Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';
import { ApiError } from '../../../common/errors.js';
import { ENV, type Env } from '../../../config/env.js';

const WINDOW_MS = 60 * 1000;
const SWEEP_INTERVAL_MS = 10 * 1000;
const MAX_TRACKED_IPS = 20_000;

@Injectable()
export class LoginRateLimiter {
  private readonly hitsByIp = new Map<string, number[]>();
  private lastSweepAt = 0;

  constructor(@Inject(ENV) private readonly env: Env) {}

  consume(ip: string): void {
    const limit = this.env.loginRateLimitPerMin;
    if (limit <= 0) {
      return;
    }

    const now = Date.now();
    const windowStart = now - WINDOW_MS;

    if (now - this.lastSweepAt >= SWEEP_INTERVAL_MS) {
      this.lastSweepAt = now;
      for (const [key, timestamps] of this.hitsByIp.entries()) {
        const newest = timestamps[timestamps.length - 1];
        if (newest === undefined || newest <= windowStart) {
          this.hitsByIp.delete(key);
        }
      }
    }

    const existing = this.hitsByIp.get(ip);
    const recent = existing ? existing.filter((ts) => ts > windowStart) : [];

    if (recent.length >= limit) {
      this.hitsByIp.set(ip, recent);
      throw new ApiError(429, 'RATE_LIMITED', 'Too many login requests, please try again later');
    }

    if (existing === undefined && this.hitsByIp.size >= MAX_TRACKED_IPS) {
      const oldestKey = this.hitsByIp.keys().next().value;
      if (oldestKey !== undefined) {
        this.hitsByIp.delete(oldestKey);
      }
    }

    recent.push(now);
    this.hitsByIp.set(ip, recent);
  }
}

@Injectable()
export class LoginRateLimitGuard implements CanActivate {
  constructor(private readonly limiter: LoginRateLimiter) {}

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<Request>();
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    this.limiter.consume(ip);
    return true;
  }
}
