export interface LdaFloorModelJson {
  aciklama?: string;
  olusturma_tarihi?: string;
  egitim_nokta_sayisi?: number;
  beaconlar: string[];
  siniflar: string[];
  mu: number[][];
  sigma: number[][];
  eksik_deger: number;
  parca_sn: number;
  parca_sayisi: number;
}

export interface ZoneStatus {
  zone: string | null;
  probabilities: Record<string, number>;
  usedChunks: number;
  maxChunks: number;
  isWarmupComplete: boolean;
  latestBeaconMedians: Record<string, number | null>;
}

/**
 * Inverts a square matrix using Gauss-Jordan elimination with partial pivoting.
 * Pure TypeScript implementation (no external math dependencies).
 */
export function invertMatrix(matrix: number[][]): number[][] {
  const n = matrix.length;
  if (n === 0) {
    throw new Error('Matrix must be non-empty');
  }

  const aug: number[][] = new Array(n);
  for (let i = 0; i < n; i++) {
    if (!matrix[i] || matrix[i].length !== n) {
      throw new Error(`Matrix must be square (${n}x${n})`);
    }
    const row = new Array<number>(2 * n).fill(0);
    for (let j = 0; j < n; j++) {
      row[j] = matrix[i][j];
    }
    row[n + i] = 1;
    aug[i] = row;
  }

  for (let col = 0; col < n; col++) {
    let pivotRow = col;
    let maxAbs = Math.abs(aug[col][col]);
    for (let r = col + 1; r < n; r++) {
      const candidateAbs = Math.abs(aug[r][col]);
      if (candidateAbs > maxAbs) {
        maxAbs = candidateAbs;
        pivotRow = r;
      }
    }

    if (maxAbs < 1e-12) {
      throw new Error('Covariance matrix is singular or ill-conditioned');
    }

    if (pivotRow !== col) {
      const tmp = aug[col];
      aug[col] = aug[pivotRow];
      aug[pivotRow] = tmp;
    }

    const pivotVal = aug[col][col];
    const pivotRowRef = aug[col];
    for (let j = col; j < 2 * n; j++) {
      pivotRowRef[j] /= pivotVal;
    }

    for (let r = 0; r < n; r++) {
      if (r === col) {
        continue;
      }
      const factor = aug[r][col];
      if (factor === 0) {
        continue;
      }
      const targetRow = aug[r];
      for (let j = col; j < 2 * n; j++) {
        targetRow[j] -= factor * pivotRowRef[j];
      }
    }
  }

  const inverse: number[][] = new Array(n);
  for (let i = 0; i < n; i++) {
    inverse[i] = aug[i].slice(n);
  }
  return inverse;
}

/**
 * Exact median matching numpy.median (average of two middle values for even counts).
 */
export function computeMedian(values: number[]): number {
  if (values.length === 0) {
    throw new Error('Cannot compute median of an empty array');
  }
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) {
    return sorted[mid];
  }
  return (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * Floor-agnostic LDA model trained with equal class priors and shared covariance matrix.
 * Loads any floor JSON following the EE team model_kat*.json schema.
 */
export class LdaFloorModel {
  readonly beaconlar: string[];
  readonly siniflar: string[];
  readonly mu: number[][];
  readonly sigma: number[][];
  readonly sigmaInv: number[][];
  readonly eksik_deger: number;
  readonly parca_sn: number;
  readonly parca_sayisi: number;

  private readonly beaconSet: Set<string>;

  constructor(modelJson: LdaFloorModelJson) {
    const beaconCount = modelJson.beaconlar.length;
    const classCount = modelJson.siniflar.length;

    if (beaconCount === 0 || classCount === 0) {
      throw new Error('LDA model must define at least one beacon and one class');
    }
    if (modelJson.mu.length !== classCount) {
      throw new Error('LDA model mu row count does not match siniflar length');
    }
    for (let i = 0; i < classCount; i++) {
      if (modelJson.mu[i].length !== beaconCount) {
        throw new Error(
          `LDA model mu[${i}] length does not match beaconlar length`
        );
      }
    }

    this.beaconlar = [...modelJson.beaconlar];
    this.siniflar = [...modelJson.siniflar];
    this.mu = modelJson.mu.map((row) => row.map(Number));
    this.sigma = modelJson.sigma.map((row) => row.map(Number));
    this.sigmaInv = invertMatrix(this.sigma);
    this.eksik_deger = Number(modelJson.eksik_deger);
    this.parca_sn = Number(modelJson.parca_sn);
    this.parca_sayisi = Math.trunc(Number(modelJson.parca_sayisi));
    this.beaconSet = new Set(this.beaconlar);
  }

  hasBeacon(beaconId: string): boolean {
    return this.beaconSet.has(beaconId);
  }

  /**
   * Computes normalized log-posterior vector for a fingerprint x (ordered by beaconlar):
   *   score_i = -0.5 * (x - mu_i)^T * sigmaInv * (x - mu_i)
   * followed by numerically stable log-softmax.
   */
  logPosterior(x: number[]): number[] {
    const numBeacons = this.beaconlar.length;
    if (x.length !== numBeacons) {
      throw new Error(
        `Fingerprint length (${x.length}) does not match model beacons (${numBeacons})`
      );
    }

    const numClasses = this.siniflar.length;
    const scores = new Array<number>(numClasses);
    let maxScore = -Infinity;

    for (let i = 0; i < numClasses; i++) {
      const muRow = this.mu[i];
      const diff = new Array<number>(numBeacons);
      for (let j = 0; j < numBeacons; j++) {
        diff[j] = x[j] - muRow[j];
      }

      let quad = 0;
      for (let j = 0; j < numBeacons; j++) {
        const invRow = this.sigmaInv[j];
        const dj = diff[j];
        let rowSum = 0;
        for (let k = 0; k < numBeacons; k++) {
          rowSum += invRow[k] * diff[k];
        }
        quad += dj * rowSum;
      }

      const score = -0.5 * quad;
      scores[i] = score;
      if (score > maxScore) {
        maxScore = score;
      }
    }

    let sumExp = 0;
    for (let i = 0; i < numClasses; i++) {
      sumExp += Math.exp(scores[i] - maxScore);
    }
    const logNorm = maxScore + Math.log(sumExp);

    const logProbs = new Array<number>(numClasses);
    for (let i = 0; i < numClasses; i++) {
      logProbs[i] = scores[i] - logNorm;
    }
    return logProbs;
  }

  predictSingle(rssiMap: Record<string, number>): {
    zone: string;
    probabilities: Record<string, number>;
  } {
    const x = this.beaconlar.map((b) =>
      b in rssiMap ? rssiMap[b] : this.eksik_deger
    );
    const lp = this.logPosterior(x);
    let bestIdx = 0;
    const probabilities: Record<string, number> = {};
    for (let i = 0; i < this.siniflar.length; i++) {
      if (lp[i] > lp[bestIdx]) {
        bestIdx = i;
      }
      probabilities[this.siniflar[i]] = Number(Math.exp(lp[i]).toFixed(4));
    }
    return { zone: this.siniflar[bestIdx], probabilities };
  }
}

interface BufferedPacket {
  chunk: number;
  tSec: number;
  beaconId: string;
  rssi: number;
}

/**
 * Live BLE packet stream classifier:
 * - Filters packets to model.beaconlar with rssi < 0
 * - Deduplicates repeated packets per beacon within tekrarMs (default 20 ms)
 * - Partitions packets into parca_sn (5 s) chunks, retaining the last parca_sayisi (6) chunks
 * - Computes per-chunk median RSSI fingerprint and combines chunk log-posteriors via Bayes rule
 */
export class ZoneClassifier {
  readonly model: LdaFloorModel;
  readonly tekrarMs: number;

  private t0: number | null = null;
  private lastPacketTimeSec: number | null = null;
  private packets: BufferedPacket[] = [];
  private lastTimeByBeacon: Map<string, number> = new Map();

  constructor(model: LdaFloorModel, tekrarMs = 20.0) {
    this.model = model;
    this.tekrarMs = tekrarMs;
  }

  addPacket(tSec: number, beaconId: string, rssi: number): void {
    if (
      !this.model.hasBeacon(beaconId) ||
      !Number.isFinite(tSec) ||
      !Number.isFinite(rssi) ||
      rssi >= 0
    ) {
      return;
    }

    const prevTime = this.lastTimeByBeacon.get(beaconId);
    if (prevTime !== undefined && tSec < prevTime) {
      if (this.t0 !== null && tSec < this.t0) {
        this.reset();
      }
      this.lastTimeByBeacon.set(beaconId, tSec);
    } else {
      if (prevTime !== undefined && (tSec - prevTime) * 1000 < this.tekrarMs) {
        return;
      }
      if (this.t0 !== null && tSec < this.t0) {
        this.reset();
      }
      this.lastTimeByBeacon.set(beaconId, tSec);
    }

    if (this.t0 === null) {
      this.t0 = tSec;
    }
    if (this.lastPacketTimeSec === null || tSec > this.lastPacketTimeSec) {
      this.lastPacketTimeSec = tSec;
    }

    const chunk = Math.floor((tSec - this.t0) / this.model.parca_sn);
    this.packets.push({ chunk, tSec, beaconId, rssi });

    const minAllowedChunk = chunk - this.model.parca_sayisi;
    while (
      this.packets.length > 0 &&
      this.packets[0].chunk <= minAllowedChunk
    ) {
      this.packets.shift();
    }
  }

  /**
   * Resets the sliding window when no valid packets have been received for a full
   * window duration (parca_sn * parca_sayisi, e.g. 30s) so stale zones never stick
   * after leaving Floor 4 or losing beacon signals. While active packets arrive,
   * chunk eviction happens solely inside `addPacket()` to match `sinif_belirle.py`
   * without causing 6 -> 5 -> 6 chunk boundary jitter.
   */
  prune(nowSec: number): void {
    if (
      !Number.isFinite(nowSec) ||
      this.t0 === null ||
      this.packets.length === 0
    ) {
      return;
    }

    const windowSec = this.model.parca_sn * this.model.parca_sayisi;
    if (
      this.lastPacketTimeSec !== null &&
      nowSec - this.lastPacketTimeSec >= windowSec
    ) {
      this.reset();
    }
  }

  private getGroupedChunks(): {
    sortedChunkIds: number[];
    chunks: Map<number, Map<string, number[]>>;
  } {
    const chunks = new Map<number, Map<string, number[]>>();
    for (let i = 0; i < this.packets.length; i++) {
      const pkt = this.packets[i];
      let byBeacon = chunks.get(pkt.chunk);
      if (!byBeacon) {
        byBeacon = new Map<string, number[]>();
        chunks.set(pkt.chunk, byBeacon);
      }
      let rssiList = byBeacon.get(pkt.beaconId);
      if (!rssiList) {
        rssiList = [];
        byBeacon.set(pkt.beaconId, rssiList);
      }
      rssiList.push(pkt.rssi);
    }

    const sortedChunkIds = Array.from(chunks.keys()).sort((a, b) => a - b);
    return { sortedChunkIds, chunks };
  }

  getFingerprints(nowSec?: number): number[][] {
    if (nowSec !== undefined) {
      this.prune(nowSec);
    }
    const { sortedChunkIds, chunks } = this.getGroupedChunks();
    const fingerprints: number[][] = new Array(sortedChunkIds.length);

    for (let i = 0; i < sortedChunkIds.length; i++) {
      const byBeacon = chunks.get(sortedChunkIds[i])!;
      const fp = new Array<number>(this.model.beaconlar.length);
      for (let b = 0; b < this.model.beaconlar.length; b++) {
        const beaconId = this.model.beaconlar[b];
        const values = byBeacon.get(beaconId);
        fp[b] =
          values && values.length > 0
            ? computeMedian(values)
            : this.model.eksik_deger;
      }
      fingerprints[i] = fp;
    }

    return fingerprints;
  }

  getStatus(nowSec?: number): ZoneStatus {
    if (nowSec !== undefined) {
      this.prune(nowSec);
    }
    const { sortedChunkIds, chunks } = this.getGroupedChunks();
    const latestBeaconMedians: Record<string, number | null> = {};

    for (let b = 0; b < this.model.beaconlar.length; b++) {
      const beaconId = this.model.beaconlar[b];
      let latestVal: number | null = null;
      for (let c = sortedChunkIds.length - 1; c >= 0; c--) {
        const values = chunks.get(sortedChunkIds[c])?.get(beaconId);
        if (values && values.length > 0) {
          latestVal = computeMedian(values);
          break;
        }
      }
      latestBeaconMedians[beaconId] = latestVal;
    }

    const maxChunks = this.model.parca_sayisi;
    if (sortedChunkIds.length === 0) {
      return {
        zone: null,
        probabilities: {},
        usedChunks: 0,
        maxChunks,
        isWarmupComplete: false,
        latestBeaconMedians,
      };
    }

    const numClasses = this.model.siniflar.length;
    const totalLogPosterior = new Array<number>(numClasses).fill(0);

    for (let i = 0; i < sortedChunkIds.length; i++) {
      const byBeacon = chunks.get(sortedChunkIds[i])!;
      const fp = new Array<number>(this.model.beaconlar.length);
      for (let b = 0; b < this.model.beaconlar.length; b++) {
        const beaconId = this.model.beaconlar[b];
        const values = byBeacon.get(beaconId);
        fp[b] =
          values && values.length > 0
            ? computeMedian(values)
            : this.model.eksik_deger;
      }

      const lp = this.model.logPosterior(fp);
      for (let c = 0; c < numClasses; c++) {
        totalLogPosterior[c] += lp[c];
      }
    }

    let maxLog = -Infinity;
    for (let c = 0; c < numClasses; c++) {
      if (totalLogPosterior[c] > maxLog) {
        maxLog = totalLogPosterior[c];
      }
    }

    const expScores = new Array<number>(numClasses);
    let sumExp = 0;
    for (let c = 0; c < numClasses; c++) {
      const v = Math.exp(totalLogPosterior[c] - maxLog);
      expScores[c] = v;
      sumExp += v;
    }

    let bestIdx = 0;
    let bestProb = -1;
    const probabilities: Record<string, number> = {};
    for (let c = 0; c < numClasses; c++) {
      const p = expScores[c] / sumExp;
      if (p > bestProb) {
        bestProb = p;
        bestIdx = c;
      }
      probabilities[this.model.siniflar[c]] = Number(p.toFixed(4));
    }

    return {
      zone: this.model.siniflar[bestIdx],
      probabilities,
      usedChunks: sortedChunkIds.length,
      maxChunks,
      isWarmupComplete: sortedChunkIds.length >= maxChunks,
      latestBeaconMedians,
    };
  }

  reset(): void {
    this.t0 = null;
    this.lastPacketTimeSec = null;
    this.packets = [];
    this.lastTimeByBeacon.clear();
  }
}
