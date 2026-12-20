export as namespace InstantFetch;

export type Eagerness = 'immediate' | 'eager' | 'moderate' | 'conservative';
export type LoadKind = 'prefetch' | 'prerender';

export interface Config {
  hoverDelay: number;
  minHoverDelay: number;
  maxHoverDelay: number;
  adaptiveTimingEnabled: boolean;
  upgradeDelay: number;
  touchDelay: number;
  viewportDelay: number;
  cacheTtl: number;
  maxPrefetch: number;
  maxPrerender: number;
  maxViewportPrefetch: number;
  maxConcurrent: number;
  requestsPerSecond: number;
  intersectionThreshold: number;
  intersectionRootMargin: string;
  saveDataRespect: boolean;
  slowConnectionRespect: boolean;
  minBandwidth: number;
  maxRtt: number;
  prerenderMinBandwidth: number;
  prerenderMaxRtt: number;
  enableSpeculationRules: boolean;
  enablePrerender: boolean;
  enableViewportPrefetch: boolean;
  enableHoverPrefetch: boolean;
  enableTouchPrerender: boolean;
  enableMousedownPrerender: boolean;
  enableLayeredUpgrade: boolean;
  enableMousePrediction: boolean;
  mousePredictionDistance: number;
  mouseVelocityThreshold: number;
  enableBFCache: boolean;
  enableServiceWorker: boolean;
  enableCrossOrigin: boolean;
  allowedOrigins: string[];
  noVarySearch: string;
  ignoredPaths: string[];
  ignoredSelectors: string[];
  onPrefetch: ((url: string, context: string) => void) | null;
  onPrerender: ((url: string, context: string) => void) | null;
  onNavigate: ((url: string, loadedFrom: LoadKind | 'network') => void) | null;
  onError: ((error: Error, url: string) => void) | null;
  debug: boolean;
}

export interface LoadOptions {
  priority?: 'auto' | 'high' | 'low';
  eagerness?: Eagerness;
  /** Skip the network and visibility checks. */
  eager?: boolean;
  context?: string;
}

export interface Connection {
  saveData: boolean;
  effectiveType: string;
  downlink: number;
  rtt: number;
  type: string;
}

export interface Features {
  speculationRules: boolean;
  prefetch: boolean;
  prerender: boolean;
}

export interface State {
  initialized: boolean;
  isPaused: boolean;
  pageState: 'active' | 'hidden';
  prefetchedCount: number;
  prerenderedCount: number;
  queueLength: number;
  inFlightCount: number;
  adaptiveDelay: number;
  hitRate: number;
  bfCacheSupported: boolean;
  features: Features;
}

export interface Stats {
  /** How the current page itself was loaded. */
  loadedFrom: LoadKind | 'cache' | 'network' | 'unknown';
  prefetchHits: number;
  prefetchMisses: number;
  hitRate: number;
  avgLoadTime: number | null;
  navigationCount: number;
  adaptiveDelay: number;
  connection: Connection;
}

export function init(options?: Partial<Config>): void;
export function configure(options: Partial<Config>): void;
export function pause(): void;
export function resume(): void;
export function reset(): void;
export function destroy(): void;
export function prefetch(url: string, options?: LoadOptions): Promise<string>;
export function prerender(url: string, options?: LoadOptions): Promise<string>;
export function enqueue(url: string, type?: LoadKind, options?: LoadOptions): void;
export function flush(): void;
export function getState(): State;
export function getStats(): Stats;
export function getPrefetched(): string[];
export function getPrerendered(): string[];
export const supports: {
  speculationRules(): boolean;
  prefetch(): boolean;
  all(): Features;
};
export const version: string;
