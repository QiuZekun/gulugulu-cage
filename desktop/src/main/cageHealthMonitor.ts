import type {
  CageId,
  CageNetworkHealthState,
  CageSingleHealthCheckResult,
  PreflightResult
} from '../shared/types';

export const DEFAULT_CAGE_HEALTH_INTERVAL_MS = 30_000;
export const MIN_CAGE_HEALTH_INTERVAL_MS = 200;
export const MAX_CAGE_HEALTH_INTERVAL_MS = 600_000;

export interface HealthMonitorCageTarget {
  cageId: CageId;
  expectedCountry: string;
}

export interface CageHealthMonitorOptions {
  initialIntervalMs?: number;
  failureThreshold?: number;
  probeTimeoutMs?: number;
  fastRecheckDelayMs?: number;
  isPaused: () => boolean;
  getEligibleCages: () => HealthMonitorCageTarget[];
  getTargetForCage: (
    cageId: CageId
  ) => { target: HealthMonitorCageTarget | null; skippedReason?: string; currentState: CageNetworkHealthState };
  probeCage: (target: HealthMonitorCageTarget, timeoutMs: number) => Promise<PreflightResult>;
  onCageHealthy: (cageId: CageId, preflight: PreflightResult) => void;
  onCageTripped: (
    cageId: CageId,
    trippedState: 'proxy_dropped' | 'region_drift',
    preflight: PreflightResult,
    consecutiveFailures: number
  ) => Promise<void>;
}

/**
 * Step 4.2 Background Upstream Proxy & Region-Lock Health Monitor:
 *
 * Periodically probes all activated, awake, non-manually-cut cages strictly via their own
 * bound upstream proxy (`cage.preflight_probe` with zero direct fallback):
 * - Updates real-time latency (`latencyMs`) and `lastHealthyAt` silently when healthy;
 * - Immediately trips `region_drift` on single-packet exit country drift (`actualCountry !== expectedCountry`);
 * - Trips `proxy_dropped` when connectivity fails across `failureThreshold` (default 2, using an immediate
 *   fast confirmation re-check so real drops lock within <250ms while tolerating single-packet hiccups).
 */
export class CageHealthMonitor {
  private readonly options: CageHealthMonitorOptions;
  private intervalMs: number;
  private readonly failureThreshold: number;
  private readonly probeTimeoutMs: number;
  private readonly fastRecheckDelayMs: number;

  private timer: NodeJS.Timeout | null = null;
  private disposed = false;
  private readonly consecutiveFailuresByCage = new Map<CageId, number>();
  private readonly inFlightByCage = new Map<CageId, Promise<CageSingleHealthCheckResult>>();

  constructor(options: CageHealthMonitorOptions) {
    this.options = options;
    this.intervalMs = CageHealthMonitor.clampIntervalMs(
      options.initialIntervalMs ?? DEFAULT_CAGE_HEALTH_INTERVAL_MS
    );
    this.failureThreshold = Math.max(1, Math.min(5, options.failureThreshold ?? 2));
    this.probeTimeoutMs = Math.max(1000, Math.min(15000, options.probeTimeoutMs ?? 4000));
    this.fastRecheckDelayMs = Math.max(25, Math.min(2000, options.fastRecheckDelayMs ?? 120));
  }

  public static clampIntervalMs(rawMs: number): number {
    if (!Number.isFinite(rawMs)) {
      return DEFAULT_CAGE_HEALTH_INTERVAL_MS;
    }
    return Math.round(
      Math.min(MAX_CAGE_HEALTH_INTERVAL_MS, Math.max(MIN_CAGE_HEALTH_INTERVAL_MS, rawMs))
    );
  }

  public getIntervalMs(): number {
    return this.intervalMs;
  }

  public isPaused(): boolean {
    return this.disposed || this.options.isPaused();
  }

  public start(): void {
    if (this.disposed) {
      return;
    }
    this.restartTimer();
  }

  public setIntervalMs(nextIntervalMs: number): number {
    this.intervalMs = CageHealthMonitor.clampIntervalMs(nextIntervalMs);
    if (!this.disposed) {
      this.restartTimer();
    }
    return this.intervalMs;
  }

  public resetFailures(cageId: CageId): void {
    this.consecutiveFailuresByCage.delete(cageId);
  }

  public dispose(): void {
    this.disposed = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.consecutiveFailuresByCage.clear();
  }

  private restartTimer(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.timer = setInterval(() => {
      if (this.disposed || this.options.isPaused()) {
        return;
      }
      void this.checkAllEligibleCages().catch(() => {});
    }, this.intervalMs);
    this.timer.unref();
  }

  public async checkAllEligibleCages(): Promise<CageSingleHealthCheckResult[]> {
    if (this.disposed || this.options.isPaused()) {
      return [];
    }
    const targets = this.options.getEligibleCages();
    if (targets.length === 0) {
      return [];
    }
    return Promise.all(targets.map((t) => this.checkSingleCage(t.cageId)));
  }

  public async checkNow(cageId?: CageId): Promise<CageSingleHealthCheckResult[]> {
    if (this.disposed) {
      return [];
    }
    if (cageId) {
      return [await this.checkSingleCage(cageId)];
    }
    const targets = this.options.getEligibleCages();
    return Promise.all(targets.map((t) => this.checkSingleCage(t.cageId)));
  }

  private async checkSingleCage(cageId: CageId): Promise<CageSingleHealthCheckResult> {
    const existing = this.inFlightByCage.get(cageId);
    if (existing) {
      return existing;
    }

    const job = this.performSingleCageCheck(cageId);
    this.inFlightByCage.set(cageId, job);
    try {
      return await job;
    } finally {
      if (this.inFlightByCage.get(cageId) === job) {
        this.inFlightByCage.delete(cageId);
      }
    }
  }

  private async performSingleCageCheck(cageId: CageId): Promise<CageSingleHealthCheckResult> {
    if (this.options.isPaused()) {
      const lookup = this.options.getTargetForCage(cageId);
      return {
        cageId,
        checked: false,
        skippedReason: 'power_suspended_or_revalidating',
        healthState: lookup.currentState,
        consecutiveFailures: this.consecutiveFailuresByCage.get(cageId) ?? 0,
        preflight: null
      };
    }

    const lookup = this.options.getTargetForCage(cageId);
    if (!lookup.target) {
      return {
        cageId,
        checked: false,
        skippedReason: lookup.skippedReason ?? 'not_eligible',
        healthState: lookup.currentState,
        consecutiveFailures: this.consecutiveFailuresByCage.get(cageId) ?? 0,
        preflight: null
      };
    }

    const target = lookup.target;
    let lastProbe = await this.options.probeCage(target, this.probeTimeoutMs);

    while (!this.disposed && !this.options.isPaused()) {
      // Re-verify cage is still eligible after async RPC completed
      const postLookup = this.options.getTargetForCage(cageId);
      if (!postLookup.target) {
        return {
          cageId,
          checked: false,
          skippedReason: postLookup.skippedReason ?? 'state_changed_during_probe',
          healthState: postLookup.currentState,
          consecutiveFailures: this.consecutiveFailuresByCage.get(cageId) ?? 0,
          preflight: lastProbe
        };
      }

      const expectedCountry = postLookup.target.expectedCountry;
      const isCountryMismatch =
        lastProbe.code === 'COUNTRY_MISMATCH' ||
        (Boolean(lastProbe.actualCountry) && lastProbe.actualCountry !== expectedCountry);

      if (isCountryMismatch) {
        const normalizedDrift: PreflightResult = {
          ...lastProbe,
          ok: false,
          blocked: true,
          code: 'COUNTRY_MISMATCH'
        };
        const count = (this.consecutiveFailuresByCage.get(cageId) ?? 0) + 1;
        this.consecutiveFailuresByCage.set(cageId, count);
        await this.options.onCageTripped(cageId, 'region_drift', normalizedDrift, count);
        return {
          cageId,
          checked: true,
          healthState: 'region_drift',
          consecutiveFailures: count,
          preflight: normalizedDrift
        };
      }

      if (lastProbe.ok && !lastProbe.blocked && lastProbe.actualCountry === expectedCountry) {
        this.consecutiveFailuresByCage.set(cageId, 0);
        this.options.onCageHealthy(cageId, lastProbe);
        return {
          cageId,
          checked: true,
          healthState: 'healthy',
          consecutiveFailures: 0,
          preflight: lastProbe
        };
      }

      // Connectivity / auth / probe failure: increment consecutive failure counter
      const failures = (this.consecutiveFailuresByCage.get(cageId) ?? 0) + 1;
      this.consecutiveFailuresByCage.set(cageId, failures);

      if (failures >= this.failureThreshold || lastProbe.code === 'PROXY_AUTH_FAILED') {
        await this.options.onCageTripped(cageId, 'proxy_dropped', lastProbe, failures);
        return {
          cageId,
          checked: true,
          healthState: 'proxy_dropped',
          consecutiveFailures: failures,
          preflight: lastProbe
        };
      }

      // Fast immediate confirmation re-check (default 120ms) so actual upstream drops trip in < 250ms
      await new Promise((resolve) => setTimeout(resolve, this.fastRecheckDelayMs));
      if (this.disposed || this.options.isPaused()) {
        break;
      }
      const confirmTimeout = Math.min(this.probeTimeoutMs, 2500);
      lastProbe = await this.options.probeCage(target, confirmTimeout);
    }

    const finalLookup = this.options.getTargetForCage(cageId);
    return {
      cageId,
      checked: true,
      healthState: finalLookup.currentState,
      consecutiveFailures: this.consecutiveFailuresByCage.get(cageId) ?? 0,
      preflight: lastProbe
    };
  }
}
